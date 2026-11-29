import { z } from 'zod';
import type { PreparedVersion } from '../core/class-book';
import { checkLessonEvidence, lessonBlocks, validLessonRegion } from '../core/class-lesson';
import { topicChoices } from '../core/class-topics';
import { chemistrySystem } from '../core/chemistry-prompts';
import { chineseSystem } from '../core/chinese-prompts';
import { friendlyError, GenerationContentError, isContentError } from '../core/errors';
import { EvidenceValidationError } from '../core/evidence';
import { ServiceStopError } from '../core/generation-model';
import type { Project, Settings } from '../core/model';
import { apiSystem } from '../core/request-instructions';
import { callAI } from './ai';
import type { Store } from './store';

const text = z.string().trim().min(1);
const requestSchema = z.object({
    paperId: text.optional(),
    subject: z.enum(['english', 'chinese', 'chemistry']),
    kind: z.enum(['lesson', 'variant', 'topic']),
    row: z.object({
        sourceId: text, number: text, stem: text, material: z.string(), answer: z.string(),
        images: z.array(z.string().regex(/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/u)).max(12),
        topic: z.string(), typical: z.string(),
    }),
});
const evidenceFields = {
    evidencePhrases: z.array(text).max(3).optional(),
    evidenceKind: z.enum(['quote', 'rule', 'image']), evidence: z.string(), evidenceBlock: z.string(),
    condition: z.string().optional(), warning: z.string(), imageIndex: z.number().int().nonnegative().nullable(),
    region: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).nullable(),
};
const lessonSchema = z.object({ question: text, ...evidenceFields });
const variantSchema = z.object({ questionImageIndices: z.array(z.number().int().nonnegative()).optional(), question: text, material: z.string(), answer: text, change: text, ...evidenceFields });

const systems = { english: apiSystem, chinese: chineseSystem, chemistry: chemistrySystem };
const evidenceInstruction = '\n一份内容配一处依据。直接引用填写 evidenceKind=quote、evidenceBlock（原题用输入编号；变式材料逐个非空行编号 M1 等，题干逐个非空行编号 S1 等）和可逐字定位的 evidence。若引文中有决定选项的转折词、限定语等，在 evidencePhrases 中逐字摘出一到三个需要加强调的短语，其他情况可留空。规律填写 evidenceKind=rule、evidence（规律与推导）、condition（逐字可定位的已知条件）、evidenceBlock。题图填写 evidenceKind=image、零起算 imageIndex、相对原图左上角的坐标 region（x/y/width/height，0–1）和可见的依据。题图无法辨认、没有可靠依据或依据冲突时在 warning 写具体原因并留空相应字段，禁止补造。无警告时 warning 为空。无图表坐标时 imageIndex、region 为 null。';
const instructions = {
    lesson: '班级错题本课堂追问。给老师一句能直接问学生、指向本题理解关节的追问。已提供教师观察时只用于选择追问角度，禁止复述原样错答、提及班级或透露学生表现。没有观察不得猜测全班错因。追问和依据都不能含教师备注、考试数据。',
    variant: '班级错题本同考点变式。只编一道相近难度、保持题型、含完整作答条件的新题。只用变式自己的材料和条件独立求解，明确换了什么条件及保留什么考点。question 放题干与选项，material 放变式共用材料或逐字保留必要的原卷共用材料，answer 单独给答案。questionImageIndices 填学生解题需要的全部原图编号（从 0 开始，无图填空数组）。保留必要的原图或编为不依赖图片的新情境，禁止假装提供新题图。',
    topic: '班级错题本主要考点。根据题面和共用材料，从 candidates 按原样选最具体的一个考点。没有符合项时返回空字符串，由老师确认。',
};

export type ClassPreparationResult =
    | { status: 'ready'; version: PreparedVersion }
    | { status: 'suggested'; topic: string }
    | { status: 'failed' | 'paused'; message: string };

function questionType(project: Project, sourceId: string) {
    if (project.subject === 'english') return { type: project.questions.find(question => question.id === sourceId)?.type };
    if (project.subject === 'chemistry') {
        const question = project.chemistry?.questions.find(item => item.id === sourceId);
        return question && { kind: question.kind, stage: question.stage };
    }
    const group = project.chinese?.groups.find(item => item.questions.some(question => question.id === sourceId));
    return group && { kind: group.kind, format: group.questions.find(question => question.id === sourceId)?.format };
}

export function registerClassPreparation(
    handle: (name: string, handler: (input: unknown) => Promise<ClassPreparationResult>) => void,
    store: Pick<Store, 'load'>,
    credentials: () => Promise<{ s: Settings; key: string }>,
) {
    handle('class-prepare', async input => {
        const { paperId, subject, kind, row } = requestSchema.parse(input);
        let auth: Awaited<ReturnType<typeof credentials>>;
        try { auth = await credentials(); }
        catch (error) { return { status: 'paused', message: friendlyError(error) }; }

        let type: ReturnType<typeof questionType>;
        if (paperId) {
            try {
                const project = await store.load(paperId, false);
                if (project.subject !== subject) throw new GenerationContentError('课件学科与保存的场次不一致，请检查试卷。');
                type = questionType(project, row.sourceId);
            } catch (error) {
                // Past sessions retain their question snapshot after the source project is removed.
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
        }
        const { s, key } = auth;
        const candidates = kind === 'topic' ? topicChoices(subject) : undefined;
        const prompt = instructions[kind] + (kind === 'topic' ? '' : evidenceInstruction) + '\n输入：' + JSON.stringify({
            type, number: row.number, source: lessonBlocks(row), imageCount: row.images.length, candidates,
            referenceAnswer: kind === 'topic' ? undefined : row.answer,
            topic: kind === 'topic' ? undefined : row.topic,
            teacherObservation: kind === 'lesson' && row.typical ? row.typical : undefined,
        });
        const signal = new AbortController().signal;
        try {
            if (kind === 'topic') {
                const { topic } = await callAI(s, key, z.object({ topic: z.string().trim() }), prompt, signal, undefined, systems[subject], row.images, 1024);
                if (topic && !candidates?.includes(topic)) throw new GenerationContentError('建议考点不在本学科词表中，请重新建议或手动确认。');
                return { status: 'suggested', topic };
            }
            const draft = kind === 'variant' ? await callAI(s, key, variantSchema, prompt, signal, undefined, systems[subject], row.images, 8192)
                : {...await callAI(s, key, lessonSchema, prompt, signal, undefined, systems[subject], row.images, 4096), material: undefined, answer: '', change: ''};
            if (kind === 'lesson' && row.typical.trim() && [draft.question, draft.evidence, draft.condition ?? ''].some(value => value.includes(row.typical.trim()))) {
                throw new GenerationContentError('AI 输出含教师备注原文，未加入待核对版本。');
            }
            const compact = (value: string) => value.replace(/\s+/gu, '');
            if (kind === 'variant' && compact(draft.question) === compact(row.stem) && compact(draft.material ?? '') === compact(row.material))
                throw new GenerationContentError('变式题与原题相同，请重出。');

            const region = draft.region ?? undefined;
            const version: PreparedVersion = {
                ...draft, kind, id: crypto.randomUUID(), createdAt: new Date().toISOString(), reviewed: false,
                imageIndex: draft.imageIndex ?? undefined, region: validLessonRegion(region) ? region : undefined,
                evidenceBlock: draft.evidenceBlock.trim() || undefined, warning: draft.warning.trim() || undefined,
            };
            try { return { status: 'ready', version: checkLessonEvidence(row, version) }; }
            catch (error) {
                if (!(error instanceof EvidenceValidationError)) throw error;
                return { status: 'ready', version: { ...version, warning: [version.warning, error.message].filter(Boolean).join(' ') } };
            }
        } catch (error) {
            if (error instanceof ServiceStopError) return { status: 'paused', message: friendlyError(error) };
            if (isContentError(error)) return { status: 'failed', message: friendlyError(error) };
            throw error;
        }
    });
}
