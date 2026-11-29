import {useState} from 'react';
import type {ClassBook, ClassSession} from '../core/class-book';
import {pickLeastPracticed} from '../core/class-question-pick';
import {duplicateQuestionSimilarity} from '../core/class-question-similarity';
import {classQuestionSnapshot,questionFigures} from '../core/class-history';
import {invoke} from './api';

export function ClassWorksheet({session,book,selected,onSelect,onSave}:{session:ClassSession;book:ClassBook;selected:string[];onSelect:(ids:string[])=>void;onSave:(next:ClassBook)=>Promise<void>}) {
    const [topic,setTopic]=useState('');
    const [count,setCount]=useState('3');
    const [checkedKey,setCheckedKey]=useState('');
    const [busy,setBusy]=useState(false);
    const [message,setMessage]=useState('');
    const [matches,setMatches]=useState<string[]>();
    const rows=session.rows.filter(r=>selected.includes(r.id));
    const chosen=rows.map(row=>classQuestionSnapshot(row,session.id,row.versions.find(v=>v.id===row.variantId && v.kind==='variant' && v.reviewed)));
    const items=rows.map(row=>({rowId:row.id,versionId:row.variantId,topic:row.topic}));
    const selectionKey=JSON.stringify(items);
    const checked=checkedKey===selectionKey;
    const topics=[...new Set(session.rows.map(r=>r.topic).filter(Boolean))];
    function pick(){
        const prior=book.sessions.filter(s=>s.classId===session.classId && s.paperId===session.paperId);
        const candidates=session.rows.filter(r=>r.topic===topic).map(row=>{
            let practiceCount=0;
            let inExam=false;
            for(const exam of prior) {
                const original=exam.rows.find(r=>r.sourceId===row.sourceId && r.number===row.number);
                if(!original) continue;
                for(const retest of book.retests.filter(r=>r.sessionId===exam.id))
                    practiceCount+=retest.results.filter(result=>result.rowId===original.id).length;
                if(exam.worksheets?.some(sheet=>sheet.items.some(item=>item.rowId===original.id))) inExam=true;
            }
            return {id:row.id,practiceCount,inExam};
        });
        const n=Number(count);
        if(!Number.isInteger(n)||n<1) {setMessage('请填写正整数题量。');return;}
        onSelect(pickLeastPracticed(candidates,n).map(r=>r.id));setCheckedKey('');setMessage('');
    }
    function compare() {
        const found=new Set<string>();
        for (const row of rows) {
            for(const exam of book.sessions.filter(s=>s.classId===session.classId && s.subject===session.subject && s.paperId!==session.paperId)) {
                for(const candidate of exam.rows) {
                    if(duplicateQuestionSimilarity(row.stem,candidate.stem)!==null)
                        found.add(exam.title+' · 第 '+candidate.number+' 题：'+candidate.stem);
                }
            }
        }
        setMatches([...found]);
    }
    async function output(format:'pdf'|'pptx'){
        setBusy(true);setMessage('');
        try {
            let sheet=session.worksheets?.find(s=>JSON.stringify(s.items)===selectionKey);
            if (!sheet) {
                sheet={id:crypto.randomUUID(),createdAt:new Date().toISOString(),items};
                const updated={...session,worksheets:[...(session.worksheets??[]),sheet]};
                await onSave({...book,sessions:book.sessions.map(s=>s.id===updated.id?updated:s)});
            }
            const result=await invoke('class-worksheet',session.id,sheet.id,format);
            if(result) setMessage('已导出 '+format.toUpperCase()+' 学生题单。');
        } catch(e) {setMessage(e instanceof Error?e.message:String(e));}
        finally {setBusy(false);}
    }
    return <details className="class-worksheet" data-class-busy={busy || undefined}><summary>选题与学生讲义</summary>
        <div className="class-fields">
            <label>考点<select value={topic} onChange={e=>setTopic(e.target.value)}><option value="">选择主要考点</option>{topics.map(t=><option key={t}>{t}</option>)}</select></label>
            <label>题量<input type="number" min={1} value={count} onChange={e=>setCount(e.target.value)}/></label>
            <button type="button" disabled={!topic} onClick={pick}>优先选本班练得少的题</button>
            <button type="button" disabled={!rows.length} onClick={compare}>查找其他试卷的相似题</button>
        </div>
        {matches && (matches.length ? <ul>{matches.map(m=><li key={m}>{m}</li>)}</ul> : <p>其他试卷中未找到相似题。</p>)}
        {chosen.map(q=><details key={q.number+q.versionId}><summary>第 {q.number} 题 · {q.kind==='variant'?'已采用变式':'原题'}</summary>
            <p className="notebook-text">{q.material}</p><p className="notebook-text">{q.stem}</p>
            {questionFigures(q).map(({src,index})=><img key={index} className="nb-image" alt={'题图 '+(index+1)} src={src}/>)}</details>)}
        {chosen.length>0 && <div className="class-fields">
            <label className="class-history-check"><input type="checkbox" checked={checked} onChange={e=>setCheckedKey(e.target.checked?selectionKey:'')}/>已核对所选学生题面、材料和配图</label>
            <button type="button" disabled={!checked||busy} onClick={()=>void output('pdf')}>导出学生 PDF</button>
            <button type="button" disabled={!checked||busy} onClick={()=>void output('pptx')}>导出学生 PPT</button>
        </div>}
        {message && <p role="status">{message}</p>}
    </details>;
}
