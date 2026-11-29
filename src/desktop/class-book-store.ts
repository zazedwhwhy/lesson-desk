import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { classBookSchema, emptyClassBook, worksheetSchema, type ClassBook, type ClassRow } from '../core/class-book';
import { nextClassWorksheetNumber, resolveWorksheetQuestion } from '../core/class-worksheet';

function unique(ids:string[], label:string) {
    if (new Set(ids).size !== ids.length) throw Error(label + '重复，请重新载入。');
}

function snapshot(row:ClassRow) {
    return [row.sourceId, row.number, row.stem, row.material, row.answer, row.images];
}

function completeWorksheetRecords(book: ClassBook) {
    let nextNumber = nextClassWorksheetNumber(book);
    const legacy = book.sessions.flatMap(session => (session.worksheets ?? [])
        .filter(sheet => sheet.shortNumber === undefined)
        .map(sheet => ({ session, sheet })))
        .sort((a, b) => a.sheet.createdAt.localeCompare(b.sheet.createdAt)
            || a.session.id.localeCompare(b.session.id) || a.sheet.id.localeCompare(b.sheet.id));
    const numbers = new Map(legacy.map(({ sheet }) => [sheet, nextNumber++]));
    for (const session of book.sessions) {
        if (!session.worksheets) continue;
        session.worksheets = session.worksheets.map(sheet => {
            if (sheet.shortNumber !== undefined && sheet.items.every(item => item.question)) return sheet;
            return worksheetSchema.parse({
                ...sheet,
                shortNumber: sheet.shortNumber ?? numbers.get(sheet),
                items: sheet.items.map(item => ({ ...item, question: item.question ?? resolveWorksheetQuestion(session, item) })),
            });
        });
    }
    return book;
}

function validateChanges(old:ClassBook, next:ClassBook) {
    unique(next.classes.map(c=>c.id),'班级编号');
    unique(next.classes.map(c=>JSON.stringify([c.cohort,c.name])),'同届教学班');
    unique(next.sessions.map(s=>s.id),'场次编号');
    unique(next.retests.map(r=>r.id),'复测编号');
    unique(next.sessions.flatMap(s => (s.worksheets ?? []).map(sheet => String(sheet.shortNumber))), '复测题单短编号');
    const sessions = new Map(next.sessions.map(s=>[s.id,s]));
    for (const c of old.classes) {
        if (!next.classes.some(n=>n.id===c.id)) throw Error('已有教学班不能移除。');
    }
    for (const s of next.sessions) {
        if (!next.classes.some(c=>c.id===s.classId)) throw Error('找不到场次所属教学班。');
        unique(s.rows.map(r=>r.id),'场次题目标识');
        unique((s.worksheets ?? []).map(sheet=>sheet.id),'复测题单编号');
        const oldSheets = new Set(old.sessions.find(previous => previous.id === s.id)?.worksheets?.map(sheet => sheet.id));
        for (const sheet of s.worksheets ?? []) {
            unique(sheet.items.map(item=>item.rowId),'复测题单中的题目');
            for (const item of sheet.items) {
                const row=s.rows.find(r=>r.id===item.rowId);
                if (!row || (item.versionId && !row.versions.some(v=>v.id===item.versionId && v.kind==='variant' && v.reviewed))) {
                    throw Error('题单引用的题目或已核对变式不存在。');
                }
                if (!oldSheets.has(sheet.id) && JSON.stringify(item.question) !== JSON.stringify(resolveWorksheetQuestion(s, item))) {
                    throw Error('复测题单的题面与所选版本不一致，请重新核对。');
                }
            }
        }
        for (const row of s.rows) {
            unique(row.versions.map(v=>v.id),'讲解或变式版本');
            for (const [id,kind] of [[row.lessonId,'lesson'],[row.variantId,'variant']]) {
                if (id && !row.versions.some(v=>v.id===id && v.kind===kind && v.reviewed)) throw Error('请先核对并采用该版本。');
            }
        }
    }
    const now = new Date().toISOString();
    next.corrections = [...old.corrections];
    for (const previous of old.sessions) {
        const current = sessions.get(previous.id);
        if (!current || previous.classId!==current.classId || previous.paperId!==current.paperId || previous.subject!==current.subject) {
            throw Error('不能更换既有场次的班级或试卷。');
        }
        const rows = new Map(current.rows.map(r=>[r.id,r]));
        for (const sheet of previous.worksheets ?? []) {
            if (JSON.stringify(sheet)!==JSON.stringify(current.worksheets?.find(s=>s.id===sheet.id))) {
                throw Error('已核对的复测题单和使用版本须保留。');
            }
        }
        for (const before of previous.rows) {
            const after = rows.get(before.id);
            if (!after || JSON.stringify(snapshot(before))!==JSON.stringify(snapshot(after))) throw Error('原题快照必须保留。');
            for (const version of before.versions) {
                const preserved = after.versions.find(v=>v.id===version.id);
                if (!preserved || JSON.stringify({...version,reviewed:preserved.reviewed})!==JSON.stringify(preserved)
                    || (version.reviewed && !preserved.reviewed)) throw Error('请另存新版本，原有讲解与变式内容须保留。');
            }
            after.taughtAt = after.taught ? before.taughtAt ?? after.taughtAt ?? now : undefined;
            after.taughtLessonId = after.taught ? (before.taught ? before.taughtLessonId : after.lessonId) : undefined;
            for (const field of ['topic','taught','score'] as const) {
                const a = JSON.stringify(before[field]), b = JSON.stringify(after[field]);
                if (a!==b) next.corrections.push({date:now,sessionId:current.id,rowId:after.id,field,before:a,after:b});
            }
        }
    }
    for (const r of next.retests) {
        const s = sessions.get(r.sessionId);
        if (!s || s.classId!==r.classId || s.subject!==r.subject || r.date<s.date
            || r.results.some(result=>!s.rows.some(row=>row.id===result.rowId))) throw Error('复测与来源班级、日期或题目不符。');
        if (r.worksheetId) {
            const sheet = s.worksheets?.find(item => item.id === r.worksheetId);
            const seen = new Set(r.results.map(result => result.rowId));
            if (!sheet || seen.size !== r.results.length || seen.size !== sheet.items.length || sheet.items.some(item => !seen.has(item.rowId))) {
                throw Error('实测成绩与所选复测题单不符。');
            }
        }
    }
    const retests = new Map(next.retests.map(r=>[r.id,r]));
    for (const before of old.retests) {
        const after = retests.get(before.id);
        if (!after || before.results.length!==after.results.length) throw Error('已保存的复测不能覆盖或删除。');
        const unchanged = after.results.map((r,i)=>{
            const previous = before.results[i];
            if (JSON.stringify(r.topicCorrections.slice(0,previous.topicCorrections.length))!==JSON.stringify(previous.topicCorrections)) {
                throw Error('考点修正记录须保留。');
            }
            return {...r,topicCorrections:previous.topicCorrections};
        });
        if (JSON.stringify({...after,results:unchanged})!==JSON.stringify(before)) throw Error('已保存的复测快照和实测成绩须保留。');
    }
}

export class ClassBookStore {
    private readonly file:string;
    constructor(private readonly root:string) { this.file=path.join(root,'class-notebook.sqlite'); }

    private current(db:DatabaseSync):ClassBook {
        const result=db.prepare('SELECT payload FROM class_book WHERE id=1').get();
        if (!result || typeof result.payload!=='string') throw Error('班级错题库缺少记录，请检查数据文件。');
        return completeWorksheetRecords(classBookSchema.parse(JSON.parse(result.payload)));
    }

    async read():Promise<ClassBook> {
        try { await fs.access(this.file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return emptyClassBook(); throw error; }
        const db=new DatabaseSync(this.file,{readOnly:true});
        try { return this.current(db); } finally { db.close(); }
    }

    async save(raw:unknown):Promise<ClassBook> {
        const next=completeWorksheetRecords(classBookSchema.parse(raw));
        await fs.mkdir(this.root,{recursive:true});
        const db=new DatabaseSync(this.file);
        try {
            db.exec('PRAGMA busy_timeout=2000');
            db.exec('CREATE TABLE IF NOT EXISTS class_book(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL)');
            db.prepare('INSERT OR IGNORE INTO class_book(id,payload) VALUES(1,?)').run(JSON.stringify(emptyClassBook()));
            db.exec('BEGIN IMMEDIATE');
            const old=this.current(db);
            if (next.revision!==old.revision) throw Error('班级记录已更新，请重新载入后再保存。');
            validateChanges(old,next);
            next.revision=old.revision+1;
            db.prepare('UPDATE class_book SET payload=? WHERE id=1').run(JSON.stringify(next));
            db.exec('COMMIT');
            return next;
        } finally { db.close(); }
    }
}
