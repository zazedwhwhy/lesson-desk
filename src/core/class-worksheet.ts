import { classQuestionSnapshot, questionFigures, questionSnapshotSchema, type RetestQuestion } from './class-history';
import type { ClassBook, ClassSession, ClassWorksheetRecord } from './class-book';
import { entrySchema } from './notebook';

export function classWorksheetLabel(shortNumber?: number) {
    return shortNumber === undefined ? '复测题单' : '复测题单 ' + String(shortNumber).padStart(2, '0');
}

export function nextClassWorksheetNumber(book: ClassBook) {
    let highest = 0;
    for (const session of book.sessions) {
        for (const sheet of session.worksheets ?? []) highest = Math.max(highest, sheet.shortNumber ?? 0);
    }
    return highest + 1;
}

export function classWorksheetSelectionKey(items: ClassWorksheetRecord['items']) {
    return JSON.stringify(items.map(({ rowId, versionId }) => [rowId, versionId]));
}

export function resolveWorksheetQuestion(session: ClassSession, item: ClassWorksheetRecord['items'][number]) {
    const row = session.rows.find(candidate => candidate.id === item.rowId);
    if (!row) throw Error('题单中的题目不存在。');
    const version = row.versions.find(v => v.id === item.versionId && v.kind === 'variant' && v.reviewed);
    if (item.versionId && !version) throw Error('请先核对题单所用变式。');
    return questionSnapshotSchema.parse(classQuestionSnapshot(row, session.id, version));
}

export function classWorksheetQuestion(session: ClassSession, item: ClassWorksheetRecord['items'][number]) {
    return item.question ?? resolveWorksheetQuestion(session, item);
}

export function classQuestionVersionLabel(question: RetestQuestion) {
    if (question.kind === 'original') return '原题';
    return question.versionNumber ? `变式第 ${question.versionNumber} 版` : '变式';
}

export function classWorksheetQuestionLabel(question: RetestQuestion) {
    const line = question.stem.split(/\r?\n/u).find(text => text.trim())?.trim() ?? '';
    const characters = Array.from(line);
    const short = characters.length > 56 ? characters.slice(0, 56).join('') + '…' : line;
    return [`第 ${question.number} 题`, classQuestionVersionLabel(question), short].filter(Boolean).join(' · ');
}

export function studentWorksheetEntries(session: ClassSession, items: ClassWorksheetRecord['items'], shortNumber?: number) {
    return items.map(item => {
        const question = classWorksheetQuestion(session, item);
        if (!question.stem.trim()) throw Error(`第 ${question.number} 题缺少学生题面，请重新核对。`);
        const images = questionFigures(question).map(figure => figure.src);
        if (images.some(src => !src)) throw Error(`第 ${question.number} 题缺少题图，请重新核对。`);
        return entrySchema.parse({
            id: crypto.randomUUID(), createdAt: new Date().toISOString(), projectId: session.paperId,
            projectTitle: classWorksheetLabel(shortNumber), subject: session.subject, kind: 'question', title: '第 ' + question.number + ' 题',
            text: question.stem, studentText: question.stem, context: '', material: question.material, images,
            studentReady: true, reviewed: true,
        });
    });
}
