import { z } from 'zod';
import type { Project } from './model';
import { notebookSources } from './notebook-source';
import { classScoreSchema } from './class-scores';
import { classRetestSchema, questionSnapshotSchema } from './class-history';

const subjectSchema = z.enum(['english', 'chinese', 'chemistry']);
const regionSchema = z.object({
    x: z.number().min(0).max(1), y: z.number().min(0).max(1),
    width: z.number().positive().max(1), height: z.number().positive().max(1),
}).refine(r => r.x + r.width <= 1.00001 && r.y + r.height <= 1.00001, '依据区域超出题图');
export const preparedVersionSchema = z.object({
    id: z.string().min(1), createdAt: z.string().min(1), kind: z.enum(['lesson', 'variant']),
    question: z.string(), evidence: z.string(), answer: z.string(), change: z.string(),
    evidencePhrases: z.array(z.string().min(1)).optional(),
    evidenceKind: z.enum(['quote', 'rule', 'image']), imageIndex: z.number().int().nonnegative().optional(),
    region: regionSchema.optional(), questionImageIndices:z.array(z.number().int().nonnegative()).optional(), reviewed: z.boolean(), material:z.string().optional(), evidenceBlock:z.string().optional(), warning:z.string().optional(), condition:z.string().optional(),
});
export type PreparedVersion = z.infer<typeof preparedVersionSchema>;

export const classRowSchema = z.object({
    id: z.string().min(1), number: z.string().min(1), sourceId: z.string().min(1),
    stem: z.string(), material: z.string(), answer: z.string(), images: z.array(z.string()),
    score: classScoreSchema, decision: z.enum(['auto', 'include', 'exclude']),
    topic: z.string(), tags:z.array(z.string().trim().min(1)).optional(), focus: z.boolean(), practice: z.boolean(), taught: z.boolean(),
    taughtAt:z.string().optional(), taughtLessonId:z.string().optional(), typical: z.string(), versions: z.array(preparedVersionSchema), lessonId: z.string(),
    variantId: z.string(), due: z.union([z.literal(''), z.iso.date()]),
});
export type ClassRow = z.infer<typeof classRowSchema>;
export const worksheetSchema = z.object({
    id: z.string().min(1), createdAt: z.iso.datetime(),
    shortNumber: z.number().int().positive().optional(),
    items: z.array(z.object({
        rowId: z.string().min(1), versionId: z.string(), topic: z.string(),
        question: questionSnapshotSchema.optional(),
    })).min(1),
});
export type ClassWorksheetRecord = z.infer<typeof worksheetSchema>;
export const classSessionSchema = z.object({
    id: z.string().min(1), classId: z.string().min(1), paperId: z.string().min(1),
    title: z.string().trim().min(1), subject: subjectSchema, date: z.iso.date(), term: z.string().trim().min(1),
    wrongThreshold: z.number().min(0).max(100), lossThreshold: z.number().min(0).max(100).nullable(),
    participants: z.number().int().positive().optional(), wrongBasis: z.enum(['wrong','not-full']).optional(),
    rows: z.array(classRowSchema), worksheets: z.array(worksheetSchema).optional(),
});
export type ClassSession = z.infer<typeof classSessionSchema>;
export const teachingClassSchema = z.object({id:z.string().min(1), cohort:z.string().trim().min(1), name:z.string().trim().min(1)});
export type TeachingClass = z.infer<typeof teachingClassSchema>;

const correctionSchema = z.object({
    date:z.string(), sessionId:z.string(), rowId:z.string(), field:z.enum(['topic','score','taught']),
    before:z.string(), after:z.string(),
});
export const classBookSchema = z.object({
    format: z.literal(1), revision: z.number().int().nonnegative(),
    classes: z.array(teachingClassSchema), sessions: z.array(classSessionSchema),
    retests: z.array(classRetestSchema), corrections:z.array(correctionSchema),
});
export type ClassBook = z.infer<typeof classBookSchema>;
export type { ClassRetest } from './class-history';

export function emptyClassBook(): ClassBook {
    return {format:1, revision:0, classes:[], sessions:[], retests:[], corrections:[]};
}

export function schoolTerm(date:string) {
    const year = Number(date.slice(0,4));
    const month = Number(date.slice(5,7));
    const start = month >= 8 ? year : year - 1;
    return start + '–' + (start + 1) + '学年' + (month >= 2 && month <= 7 ? '下学期' : '上学期');
}

export function newClassSession(project:Project, classId:string, date:string, term:string, title:string):ClassSession {
    const rows:ClassRow[] = notebookSources(project).map(q => ({
        id:q.id, sourceId:q.id, number:q.title.match(/第\s*(.+?)\s*题\s*$/u)?.[1] ?? q.title,
        stem:q.studentText, material:q.material, answer:q.answer, images:q.images,
        score:classScoreSchema.parse({}), decision:'auto', topic:'', focus:false, practice:false, taught:false,
        typical:'', versions:[], lessonId:'', variantId:'', due:'',
    }));
    if (!rows.length) throw Error('请先在这份试卷中整理至少一道题。');
    return classSessionSchema.parse({
        id:crypto.randomUUID(), classId, paperId:project.id, subject:project.subject,
        title, date, term, wrongThreshold:40, lossThreshold:null, rows,
    });
}
