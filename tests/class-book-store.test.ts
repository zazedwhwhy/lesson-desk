import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it} from 'vitest';
import {ClassBookStore} from '../src/desktop/class-book-store';
import {newClassSession} from '../src/core/class-book';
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
    expect((await new ClassBookStore(directory).read()).sessions[0].worksheets).toEqual(session.worksheets);
});
