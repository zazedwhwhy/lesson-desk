import { classQuestionSnapshot, questionFigures } from './class-history';
import type { ClassSession, ClassWorksheetRecord } from './class-book';
import { entrySchema } from './notebook';

export function studentWorksheetEntries(session: ClassSession, items: ClassWorksheetRecord['items']) {
    return items.map(item => {
        const row = session.rows.find(candidate => candidate.id === item.rowId);
        if (!row) throw Error('题单中的题目不存在。');
        const version = row.versions.find(v => v.id === item.versionId && v.kind === 'variant' && v.reviewed);
        if (item.versionId && !version) throw Error('请先核对变式。');
        const question = classQuestionSnapshot(row, session.id, version);
        const images = questionFigures(question).map(figure => figure.src);
        return entrySchema.parse({
            id: crypto.randomUUID(), createdAt: new Date().toISOString(), projectId: session.paperId,
            projectTitle: '班级复测题单', subject: session.subject, kind: 'question', title: '第 ' + row.number + ' 题',
            text: question.stem, studentText: question.stem, context: '', material: question.material, images,
            studentReady: true, reviewed: true,
        });
    });
}
