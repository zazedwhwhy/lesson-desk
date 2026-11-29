import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {strFromU8, unzipSync} from 'fflate';
import {expect, it, vi} from 'vitest';
import {newClassSession, type PreparedVersion} from '../src/core/class-book';
import {demoProject} from '../src/core/demo';
import {studentWorksheetEntries} from '../src/core/class-worksheet';
import {classWorksheetDeck, classWorksheetHtml, exportClassWorksheetPpt} from '../src/desktop/notebook-output';
import {classQuestionSnapshot, questionFigures} from '../src/core/class-history';
import {notebookDeck} from '../src/core/notebook';
import {pickLeastPracticed} from '../src/core/class-question-pick';
import {duplicateQuestionSimilarity} from '../src/core/class-question-similarity';

vi.mock('electron',()=>({BrowserWindow:vi.fn()}));

function fixture() {
    const session=newClassSession(demoProject(),'class-3','2026-10-12','秋','教师内部三班 48%');
    const row=session.rows[0];
    const version:PreparedVersion={
        id:'v1',createdAt:'2026-10-19',kind:'variant',question:'（1）说明原因。\n（2）写出计算过程。',
        answer:'教师答案',change:'改变实验条件',material:'<已核对的条件>',evidenceKind:'rule',evidence:'守恒',condition:'已核对的条件',
        questionImageIndices:[1],reviewed:true,
    };
    row.versions=[version,{...version,id:'v2',question:'后来重出的题面'}];
    row.variantId='v2';
    row.images=['data:image/png;base64,eA==','data:image/png;base64,eQ=='];
    row.typical='教师私下观察';
    return {session,row,version};
}

it('keeps the printed version and its required diagram after another variant is adopted',()=>{
    const {session,row,version}=fixture();
    const items=[{rowId:row.id,versionId:version.id,topic:'物质守恒'}];
    const entries=studentWorksheetEntries(session,items,3);
    expect(entries[0].studentText).toBe(version.question);
    expect(entries[0].images).toEqual([row.images[1]]);
    expect(questionFigures(classQuestionSnapshot(row,session.id,version))).toEqual([{index:1,src:row.images[1]}]);
    const ppt=classWorksheetDeck(entries);
    const html=classWorksheetHtml(entries);
    expect(html).toContain('<h1>复测题单 03</h1>');
    expect(ppt.every(slide => slide.section === '复测题单 03')).toBe(true);
    expect(ppt.flatMap(slide => slide.blocks).filter(block => block.label === '作答区')).toHaveLength(1);
    expect(html).toContain('&lt;已核对的条件&gt;');
    for (const surface of [JSON.stringify(ppt),html]) {
        for(const privateText of [session.title,row.typical,version.answer,'后来重出的题面']) expect(surface).not.toContain(privateText);
        expect(surface).toContain(row.images[1]);
        expect(surface).not.toContain(row.images[0]);
    }
    row.versions[0].reviewed=false;
    expect(()=>studentWorksheetEntries(session,items)).toThrow('核对');
});

it('provides just one answer area for a long multi-part question spanning several projected slides',()=>{
    const {session,row,version}=fixture();
    version.question=Array.from({length:5},(_,i)=>'（'+(i+1)+'）'+('请说明实验条件。'.repeat(85))).join('\n');
    const entries=studentWorksheetEntries(session,[{rowId:row.id,versionId:'v1',topic:'实验'}]);
    const slides=notebookDeck(entries,{ids:entries.map(e=>e.id),audience:'student',modules:['question']});
    expect(slides.length).toBeGreaterThan(1);
    const html=classWorksheetHtml(entries);
    expect(html.match(/作答区/g)).toHaveLength(1);
    expect(html).toContain('min-height:560px');
    expect(html.indexOf('（5）')).toBeLessThan(html.indexOf('作答区'));
});

it('writes the same identifier and original question number to the editable PowerPoint', async () => {
    const { session, row, version } = fixture();
    version.questionImageIndices = [];
    const entries = studentWorksheetEntries(session, [{rowId:row.id,versionId:version.id,topic:'物质守恒'}], 3);
    const directory = await mkdtemp(path.join(tmpdir(), 'lesson-worksheet-'));
    const file = path.join(directory, '复测题单 03.pptx');
    try {
        await exportClassWorksheetPpt(entries, file);
        const slides = Object.entries(unzipSync(new Uint8Array(await readFile(file))))
            .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
            .map(([, bytes]) => strFromU8(bytes)).join('');
        expect(slides).toContain('<a:t>复测题单 03</a:t>');
        expect(slides).toContain('<a:t>第 ' + row.number + ' 题</a:t>');
        expect(slides).toContain('作答区');
        expect(slides).not.toContain('教师答案');
        expect(slides).not.toContain(session.title);
    } finally {
        await rm(directory, {recursive:true, force:true});
    }
});

it('prioritizes less-practiced questions while normalizing typography for duplicate hints',()=>{
    const rows=[{id:'A',practiceCount:2},{id:'B',practiceCount:0},{id:'C',practiceCount:1}];
    expect(pickLeastPracticed(rows,2,()=>0).map(row=>row.id)).toEqual(['B','C']);
    expect(duplicateQuestionSimilarity('A. 水温为２０度。','A. 水温为20度。')).toBe(1);
    expect(duplicateQuestionSimilarity('解释温度变化','作者为何迟疑')).toBeNull();
});
