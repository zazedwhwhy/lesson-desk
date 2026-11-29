import type { ClassRow, ClassSession, PreparedVersion } from './class-book';
import { EvidenceValidationError, resolveEvidence } from './evidence';
import { isCollected, scoreRates } from './class-scores';

export type LessonSource = Pick<ClassRow, 'stem' | 'material' | 'images'>;
export type ClassLessonFilter = 'all' | 'collected' | 'review';
export type ClassLessonOrder = 'paper' | 'rate' | 'loss';

export function classLessonResult(row: ClassRow, kind: PreparedVersion['kind']) {
    const latest = row.versions.filter(version => version.kind === kind).at(-1);
    const activeId = kind === 'lesson' ? row.lessonId : row.variantId;
    if (!latest) return;
    if (!latest.reviewed) return '待核对';
    return activeId ? '已采用' : '可选';
}

export function classLessonRows(session: ClassSession, filter: ClassLessonFilter, order: ClassLessonOrder, query: string) {
    const search = query.trim().toLocaleLowerCase();
    const visible = session.rows.filter(row => {
        if (filter === 'collected' && !(isCollected(row, session) || row.focus || row.practice || row.taught)) return false;
        if (filter === 'review' && classLessonResult(row, 'lesson') !== '待核对' &&
            classLessonResult(row, 'variant') !== '待核对') return false;
        return !search || [row.number, row.topic, ...(row.tags ?? []), row.stem].some(text => text.toLocaleLowerCase().includes(search));
    });
    if (order === 'paper') return visible;
    return visible.map(row => {
        const rates = scoreRates(row.score, session);
        const rate = (order === 'rate' ? rates.wrong : rates.loss) ?? -1;
        return { row, rate };
    }).sort((a, b) => b.rate - a.rate).map(item => item.row);
}

export function validLessonRegion(region: PreparedVersion['region']): region is NonNullable<PreparedVersion['region']> {
    return !!region && Object.values(region).every(value => Number.isFinite(value) && value >= 0 && value <= 1) &&
        region.width > 0 && region.height > 0 && region.x + region.width <= 1.00001 && region.y + region.height <= 1.00001;
}

export function lessonBlocks(source: LessonSource) {
    const blocks = (value: string, prefix: string) => value.split(/\r?\n+/u).map(text => text.trim()).filter(Boolean)
        .map((text, index) => ({ id: prefix + (index + 1), text }));
    return [...blocks(source.material, 'M'), ...blocks(source.stem, 'S')];
}

export function variantFigureIndices(version: PreparedVersion): number[] {
    const indices = version.questionImageIndices ?? [];
    return [...new Set(version.evidenceKind === 'image' && version.imageIndex !== undefined ? [...indices, version.imageIndex] : indices)];
}

export function checkLessonEvidence(source: LessonSource, version: PreparedVersion) {
    if (version.kind === 'variant' && variantFigureIndices(version).some(index => !source.images[index])) {
        throw new EvidenceValidationError('变式引用的题图不存在，请核对题图编号。');
    }
    if (version.evidenceKind === 'image') {
        const index = version.imageIndex;
        if (index === undefined || !source.images[index] || !validLessonRegion(version.region)) {
            throw new EvidenceValidationError('图表区域缺失或超出原图，请核对图号与标注。');
        }
        if (!version.evidence.trim()) throw new EvidenceValidationError('请说明该区域提供了什么依据。');
        return version;
    }
    const quote = (version.evidenceKind === 'rule' ? version.condition ?? '' : version.evidence).trim();
    if (!version.evidence.trim() || !quote) throw new EvidenceValidationError(
        version.evidenceKind === 'rule' ? '请填写用到的规律和可在题面定位的已知条件。' : '请填写可在原文定位的依据。');
    const context = version.kind === 'variant' ? { ...source, stem: version.question, material: version.material ?? '' } : source;
    const blocks = lessonBlocks(context);
    const candidates = version.evidenceBlock ? blocks.filter(block => block.id === version.evidenceBlock) : blocks;
    const matches = candidates.flatMap(block => {
        try { return [resolveEvidence([block], { blockId: block.id, quote })]; }
        catch (error) { if (error instanceof EvidenceValidationError) return []; throw error; }
    });
    if (matches.length !== 1) throw new EvidenceValidationError('依据未能唯一定位，请核对原句和段落编号。');
    const match = matches[0];
    const block = blocks.find(candidate => candidate.id === match.blockId)!;
    if (block.text.indexOf(match.quote) !== block.text.lastIndexOf(match.quote)) {
        throw new EvidenceValidationError('同段多处出现该依据，请选择更完整的原句。');
    }
    const phrases = version.evidencePhrases?.filter(phrase => match.quote.includes(phrase));
    return { ...version, evidenceBlock: match.blockId, evidencePhrases: phrases?.length ? phrases : undefined,
        ...(version.evidenceKind === 'rule' ? { condition: match.quote } : { evidence: match.quote }) };
}

export function reviewPreparedVersion(source: LessonSource, version: PreparedVersion, action: 'draft' | 'adopt' | 'question-only'): PreparedVersion {
    if (!version.question.trim()) throw Error(version.kind === 'lesson' ? '请填写课堂追问。' : '请填写变式题面。');
    if (action === 'question-only' && version.kind === 'lesson') {
        return { ...version, reviewed: true, warning: version.warning || '本版仅采用课堂追问，依据待核对。' };
    }
    if (action === 'adopt' && version.kind === 'variant' && (!version.answer.trim() || !version.change.trim())) {
        throw Error('请填写变式的参考答案及考点与条件变化。');
    }
    try {
        const checked = checkLessonEvidence(source, version);
        return { ...checked, reviewed: action === 'adopt', warning: undefined };
    } catch (error) {
        if (!(error instanceof EvidenceValidationError)) throw error;
        const warning = error.message;
        if (action !== 'draft') throw new EvidenceValidationError(warning);
        return { ...version, reviewed: false, warning, region: validLessonRegion(version.region) ? version.region : undefined };
    }
}

export function activeLesson(row: ClassRow) {
    return row.versions.find(version => version.kind === 'lesson' && version.reviewed && version.id === row.lessonId);
}

export function recordClassTaught(row: ClassRow, recordedAt: string): ClassRow {
    return row.taught ? row : { ...row, taught: true, taughtAt: recordedAt, taughtLessonId: activeLesson(row)?.id ?? '' };
}

export function projectionQuestion(row: ClassRow, showEvidence: boolean) {
    const lesson = activeLesson(row);
    return {
        id: row.id,
        number: row.number,
        stem: row.stem,
        material: row.material,
        images: row.images,
        question: lesson?.question,
        evidence: showEvidence && lesson && !lesson.warning ? {
            kind: lesson.evidenceKind,
            text: lesson.evidence,
            phrases: lesson.evidencePhrases,
            condition: lesson.condition,
            block: lesson.evidenceBlock,
            imageIndex: lesson.imageIndex,
            region: lesson.region,
        } : undefined,
    };
}
