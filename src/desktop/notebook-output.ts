import fs from 'node:fs/promises';
import { BrowserWindow } from 'electron';
import { getAnswerSpacePx } from '../core/class-answer-space';
import { renderFormula, splitMath } from '../core/math-text';
import { notebookDeck, outputSchema, type NotebookEntry } from '../core/notebook';
import { defaultSlideLayout, paginateBlocks } from '../core/slide-layout';
import { exportLessonSlides } from './export';

const entities: Record<string, string> = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
const escape = (text: string) => text.replace(/[&<>"']/g, char => entities[char]);

function formulaHtml(text: string) {
    return splitMath(text).map(part => {
        if (!part.math) return escape(part.text);
        if (part.error) throw Error(part.error);
        const f = renderFormula(part.text, part.display);
        const display = part.display ? 'block' : 'inline-block';
        return '<span style="display:'+display+';vertical-align:middle;width:'+f.width+'em;height:'+f.height+'em;max-width:100%">'+
            f.svg.replace(/<svg /,'<svg style="width:100%;height:100%" ')+'</span>';
    }).join('');
}

async function writeA4(content: string, rules: string, file: string) {
    const html = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;">'+
        '<style>body{font:16px "Microsoft YaHei";color:#222}h1{font-size:22px}p{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.8}img{max-width:100%;max-height:650px}.space{border-bottom:1px solid #aaa}'+rules+'</style>'+content;
    const window = new BrowserWindow({show:false, webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,javascript:false}});
    try {
        await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
        const data = await window.webContents.printToPDF({printBackground:true, pageSize:'A4', margins:{top:.5,bottom:.5,left:.5,right:.5}});
        await fs.writeFile(file, data);
    } finally { window.destroy(); }
}

export function classWorksheetHtml(entries: NotebookEntry[]) {
    return '<h1>'+escape(entries[0].projectTitle)+'</h1>'+entries.map(entry => {
        const text = entry.subject === 'chemistry' ? formulaHtml : escape;
        const space = getAnswerSpacePx('auto', entry.studentText);
        return '<article><h2>'+escape(entry.title)+'</h2>'+
            (entry.material ? '<p>'+text(entry.material)+'</p>' : '')+
            entry.images.map(src => '<img alt="题图" src="'+escape(src)+'">').join('')+
            '<p>'+text(entry.studentText)+'</p><div class="space" style="min-height:'+space+'px">作答区</div></article>';
    }).join('');
}

export function classWorksheetDeck(entries: NotebookEntry[]) {
    return entries.flatMap(entry => {
        const slides = notebookDeck([entry], { ids: [entry.id], audience: 'student', modules: ['material', 'question'] });
        const question = slides.pop()!;
        const rows = Math.max(1, Math.min(4, Math.ceil(getAnswerSpacePx('auto', entry.studentText) / 120)));
        const answerSpace = { label: '作答区', text: Array(rows).fill('＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿＿').join('\n') };
        const pages = paginateBlocks([...question.blocks, answerSpace], defaultSlideLayout, question.kind);
        return [...slides, ...pages.map(blocks => ({ ...question, blocks }))];
    });
}

export async function exportClassWorksheetPpt(entries: NotebookEntry[], file: string) {
    const first = entries[0];
    return exportLessonSlides(classWorksheetDeck(entries), first.projectTitle, first.subject, file);
}

export async function printClassWorksheet(entries: NotebookEntry[], file: string) {
    await writeA4(classWorksheetHtml(entries), 'h2{font-size:18px;break-after:avoid}img,.space{break-inside:avoid}.space{font-size:12px;color:#555}article+article{margin-top:28px}', file);
    return entries.length;
}

export async function exportNotebook(entries: NotebookEntry[], options: unknown, file: string) {
    const o = outputSchema.parse(options);
    const deck = notebookDeck(entries, o);
    if (o.format === 'pptx') return exportLessonSlides(deck, '错题专题复习', 'chinese', file);
    const content = deck.map(slide => '<article><small>'+escape(slide.section)+'</small><h1>'+escape(slide.title)+'</h1>'+
        slide.blocks.map(b=>'<h3>'+escape(b.label)+'</h3><p>'+(b.math?formulaHtml(b.text):escape(b.text))+'</p>').join('')+
        (slide.image?'<img src="'+escape(slide.image)+'">':'')+
        (o.audience==='student' && slide.kind==='question'?'<div class="space">作答区</div>':'')+'</article>').join('');
    await writeA4(content, 'article{page-break-after:always}.space{height:150px}', file);
    return deck.length;
}
