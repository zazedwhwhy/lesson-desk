import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {ClassBookStore} from '../src/desktop/class-book-store';
import {newClassSession} from '../src/core/class-book';
import {createClassRetest} from '../src/core/class-history';
import {demoProject} from '../src/core/demo';

let directory:string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(),'lesson-class-')); });
afterEach(async () => { await rm(directory,{recursive:true,force:true}); });
it('keeps one revision when two edits save the same classroom snapshot', async () => {
    const store = new ClassBookStore(directory);
    const empty = await store.read();
    const initial = {...empty, classes:[{id:'c',name:'三班',cohort:'2026'}]};
    const saved = await store.save(initial);
    expect(saved.revision).toBe(1);
    await expect(store.save(initial)).rejects.toThrow('更新');
    expect(await new ClassBookStore(directory).read()).toEqual(saved);
});
it('preserves exam evidence and records explicit teaching and corrections', async () => {
    const store = new ClassBookStore(directory);
    const session = newClassSession(demoProject(),'c','2026-10-12','秋','月考');
    const first = await store.save({...await store.read(), classes:[{id:'c',name:'三班',cohort:'2026'}],sessions:[session]});
    const revised = structuredClone(first);
    revised.sessions[0].rows[0].topic='推理判断';
    revised.sessions[0].rows[0].taught=true;
    const saved = await store.save(revised);
    expect(saved.sessions[0].rows[0].taughtAt).toBeTruthy();
    expect(saved.corrections.map(c=>c.field)).toEqual(expect.arrayContaining(['topic','taught']));
    saved.sessions[0].rows[0].stem='更新后的课件';
    await expect(store.save(saved)).rejects.toThrow('快照');
});
it('leaves an empty book readable if the first save is rejected', async () => {
    const store = new ClassBookStore(directory);
    const first = await store.read();
    await expect(store.save({...first,revision:99})).rejects.toThrow('更新');
    expect(await store.read()).toEqual(first);
});

it('keeps confirmed worksheets across reopen and rejects edits to their historical selections', async () => {
    const store=new ClassBookStore(directory);
    const session=newClassSession(demoProject(),'c','2026-10-12','秋','月考');
    const original={rowId:session.rows[0].id,versionId:'',topic:'作者态度判断'};
    session.worksheets=[{id:'sheet-1',createdAt:new Date().toISOString(),items:[original]}];
    const saved=await store.save({...await store.read(),classes:[{id:'c',name:'三班',cohort:'2026'}],sessions:[session]});
    const edited=structuredClone(saved);
    edited.sessions[0].worksheets![0].items[0].topic='词义推断';
    await expect(store.save(edited)).rejects.toThrow('题单');
    const [worksheet] = (await new ClassBookStore(directory).read()).sessions[0].worksheets!;
    expect(worksheet).toEqual(saved.sessions[0].worksheets![0]);
    expect(worksheet.shortNumber).toBe(1);
    expect(worksheet.items[0].question).toMatchObject({ stem: session.rows[0].stem, versionId: session.rows[0].sourceId });
});

it('opens old SQLite records by their saved variant id and persists the same assigned number on save', async () => {
    const store = new ClassBookStore(directory);
    const session = newClassSession(demoProject(), 'c', '2026-10-12', '秋', '十月小测');
    const row = session.rows[0];
    row.versions = [
        {id:'old', createdAt:'2026-10-15', kind:'variant', question:'图书馆试点', evidence:'', answer:'A', change:'', evidenceKind:'quote', reviewed:true},
        {id:'new', createdAt:'2026-10-20', kind:'variant', question:'公交试点', evidence:'', answer:'B', change:'', evidenceKind:'quote', reviewed:true},
    ];
    row.variantId = 'new';
    session.worksheets = [{ id:'old-sheet', createdAt:'2026-10-19T12:00:00.000Z', items:[{rowId:row.id,versionId:'old',topic:'作者态度判断'}] }];
    const raw = {...await store.read(), classes:[{id:'c',name:'三班',cohort:'2026'}], sessions:[session]};
    const db = new DatabaseSync(path.join(directory, 'class-notebook.sqlite'));
    db.exec('CREATE TABLE class_book (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    db.prepare('INSERT INTO class_book VALUES(1,?)').run(JSON.stringify(raw));
    db.close();

    const opened = await store.read();
    const sheet = opened.sessions[0].worksheets![0];
    expect(sheet.shortNumber).toBe(1);
    expect(sheet.items[0].question).toMatchObject({ stem:'图书馆试点', versionId:'old', versionNumber:1 });
    expect((await store.save(opened)).sessions[0].worksheets![0]).toEqual(sheet);
    expect((await new ClassBookStore(directory).read()).sessions[0].worksheets![0]).toEqual(sheet);
});

it('preserves the selected worksheet reference and original score when saving the actual result', async () => {
    const store = new ClassBookStore(directory);
    const session = newClassSession(demoProject(), 'c', '2026-10-12', '秋', '十月小测');
    const row = session.rows[0];
    row.score.wrongRate = 48;
    session.worksheets = [{id:'paper-sheet',createdAt:'2026-10-19T12:00:00.000Z',items:[{rowId:row.id,versionId:'',topic:'作者态度判断'}]}];
    const saved = await store.save({...await store.read(), classes:[{id:'c',name:'三班',cohort:'2026'}], sessions:[session]});
    const sheet = saved.sessions[0].worksheets![0];
    const retest = createClassRetest(session, {
        id:'retest', worksheetId:sheet.id, date:'2026-10-19', term:session.term, participants:38, note:'',
        results:[{rowId:row.id, topic:'作者态度判断', question:sheet.items[0].question!, score:{wrongCount:8}, taught:true}],
    });
    await expect(store.save({...saved, retests:[{...retest,worksheetId:'missing'}]})).rejects.toThrow('题单不符');
    await store.save({...saved, retests:[retest]});
    const reopened = await new ClassBookStore(directory).read();
    expect(reopened.retests).toEqual([retest]);
    expect(reopened.sessions[0].rows[0].score.wrongRate).toBe(48);
    expect(reopened.sessions[0].worksheets![0]).toEqual(sheet);
});
