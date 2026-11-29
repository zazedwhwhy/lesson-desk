import React,{useEffect,useRef,useState} from 'react';
import type { Project } from '../core/model';
import { classBookSchema, type ClassBook, type ClassSession } from '../core/class-book';
import { scoreFields, scoreFieldText, classScoreSchema, type ScoreField } from '../core/class-scores';
import { retestTopic } from '../core/class-history';
import { ClassSessionForm } from './ClassSessionForm';
import { ClassScores } from './ClassScores';
import { ClassLesson } from './ClassLesson';
import { ClassHistory } from './ClassHistory';
import { ClassRetest } from './ClassRetest';
import { invoke } from './api';
import './class-notebook.css';

type Page = 'scores'|'lesson'|'retest'|'term';
const sections:ReadonlyArray<[Page,string]>=[['scores','录入成绩'],['lesson','讲评与变式'],['retest','班级复测'],['term','期末回看']];
const navKey=(paperId?:string)=>'lesson-desk.class-session.'+(paperId??'home');

type CorrectionChoice = {id:string; sessionId:string; rowId:string; oldTopic:string; newTopic:string; label:string} &
    ({kind:'exam'}|{kind:'retest';retestId:string;resultId:string});
function correctionText(field: 'topic'|'score'|'taught', json:string) {
    const value = JSON.parse(json);
    if (field === 'taught') return value ? '已讲' : '待讲';
    if (field === 'topic') return value || '待定考点';
    const score = classScoreSchema.parse(value);
    const measurements = (Object.keys(scoreFields) as ScoreField[]).filter(key=>score[key]!==undefined)
        .map(key=>scoreFields[key]+' '+scoreFieldText(score,key));
    const source = {reported:'采用表列值',calculated:'采用换算值'};
    for(const [label,choice] of [['错误率',score.wrongSource],['未满分率',score.notFullSource],['得分率',score.lossSource]] as const)
        if(choice) measurements.push(label+source[choice]);
    return measurements.join('，') || '未录入';
}

export function ClassNotebook({project,onClose}:{project:Project|null;onClose:()=>void}) {
    const dialog=useRef<HTMLDialogElement>(null);
    const current=useRef<ClassBook|null>(null);
    const [book,setBook]=useState<ClassBook|null>(null);
    const [active,setActive]=useState('');
    const [page,setPage]=useState<Page>(project?'scores':'term');
    const [setup,setSetup]=useState(false);
    const [loadCount,setLoadCount]=useState(0);
    const [reading,setReading]=useState(false);
    const [notice,setNotice]=useState('');
    const [error,setError]=useState('');
    const [className,setClassName]=useState('');
    const [rename,setRename]=useState(false);
    const [choices,setChoices]=useState<CorrectionChoice[]>([]);
    const [checked,setChecked]=useState<string[]>([]);
    const resolveChoices=useRef<((ids:string[]|null)=>void)|null>(null);
    const writing=useRef(false);
    useEffect(()=>{
        const el=dialog.current;
        if(!el) return;
        el.showModal();
        return ()=>{resolveChoices.current?.(null);el.close();};
    },[]);

    async function load() {
        try {
            const fresh=classBookSchema.parse(await invoke('class-book-read'));
            current.current=fresh;setBook(fresh);setError('');
            const id=localStorage.getItem(navKey(project?.id));
            const candidates=project?fresh.sessions.filter(s=>s.paperId===project.id):fresh.sessions;
            const found=candidates.find(s=>s.id===id)??candidates.at(-1);
            setActive(found?.id??'');setSetup(!found && !!project);
            setReading(false);setNotice('');setLoadCount(n=>n+1);
        } catch(e) {setError(e instanceof Error?e.message:String(e));}
    }
    useEffect(()=>{void load();},[project?.id]);
    function canLeave() {
        if(writing.current || dialog.current?.querySelector('[data-class-busy="true"]')) {
            setError('正在准备或保存本班内容，请稍候。');return false;
        }
        if(dialog.current?.querySelector('[data-class-dirty="true"]') && !window.confirm('尚有未保存的编辑，确定离开？')) return false;
        setError('');return true;
    }
    function select(id:string) {
        setActive(id);setSetup(false);setRename(false);setReading(false);setNotice('');
        localStorage.setItem(navKey(project?.id),id);
    }
    async function save(next:ClassBook) {
        if(writing.current) throw Error('正在保存上一项修改，请稍候。');
        if(!current.current || next.revision!==current.current.revision) throw Error('记录已更新，请重新载入后再保存。');
        writing.current=true;
        try {
            const result=classBookSchema.parse(await invoke('class-book-save',next));
            current.current=result;setBook(result);setError('');
            return result;
        } catch(e) {setError(e instanceof Error?e.message:String(e));throw e;}
        finally {writing.current=false;}
    }
    async function saveSession(next:ClassSession) {
        const original=current.current;
        const before=original?.sessions.find(s=>s.id===next.id);
        if(!original || !before) throw Error('找不到当前场次。');
        const corrections:CorrectionChoice[]=[];
        for(const row of next.rows) {
            const old=before.rows.find(r=>r.id===row.id);
            if(!old?.topic || !row.topic || old.topic===row.topic) continue;
            for(const exam of original.sessions.filter(s=>s.paperId===next.paperId && s.classId===next.classId)) {
                const related=exam.rows.find(r=>r.sourceId===row.sourceId && r.number===row.number && r.topic===old.topic);
                if(!related) continue;
                const common={sessionId:exam.id,rowId:related.id,oldTopic:old.topic,newTopic:row.topic};
                if(exam.id!==next.id) corrections.push({...common,kind:'exam',id:'exam:'+exam.id+':'+related.id,
                    label:exam.date+' '+exam.title+' · 第 '+related.number+' 题'});
                for(const retest of original.retests.filter(r=>r.sessionId===exam.id)) {
                    for(const result of retest.results.filter(r=>r.rowId===related.id && retestTopic(r)===old.topic)) {
                        corrections.push({...common,kind:'retest',id:'retest:'+retest.id+':'+result.id,resultId:result.id,retestId:retest.id,
                            label:retest.date+' 复测 · 第 '+result.question.number+' 题'});
                    }
                }
            }
        }
        let retests=original.retests;
        let sessions=original.sessions.map(s=>s.id===next.id?next:s);
        if(corrections.length) {
            setChoices(corrections);setChecked([]);
            const selected=await new Promise<string[]|null>(resolve=>{resolveChoices.current=resolve;});
            resolveChoices.current=null;setChoices([]);
            if(!selected) throw Error('已取消本次考点修改。');
            sessions=sessions.map(s=>({...s,rows:s.rows.map(row=>{
                const edit=corrections.find(c=>c.kind==='exam' && c.sessionId===s.id && c.rowId===row.id && selected.includes(c.id));
                return edit?{...row,topic:edit.newTopic}:row;
            })}));
            retests=retests.map(r=>({...r,results:r.results.map(result=>{
                const correction=corrections.find(c=>c.kind==='retest' && c.retestId===r.id && c.resultId===result.id && selected.includes(c.id));
                return correction?{...result,topicCorrections:[...result.topicCorrections,{from:correction.oldTopic,to:correction.newTopic,at:new Date().toISOString()}]}:result;
            })}));
        }
        const stored=await save({...original,retests,sessions});
        return stored.sessions.find(s=>s.id===next.id)!;
    }
    const session=book?.sessions.find(s=>s.id===active);
    const corrections = book?.corrections.filter(c=>c.sessionId===active && c.before!=='{}' && c.before!=='""' && c.field!=='taught').slice().reverse() ?? [];
    const teachingClass=book?.classes.find(c=>c.id===session?.classId);
    const candidates=book?.sessions.filter(s=>!project||s.paperId===project.id)??[];
    const close=()=>{if(!choices.length && canLeave()) onClose();};
    return <dialog ref={dialog} className={`class-notebook${reading ? ' class-notebook-reading' : ''}`} aria-label="AI 班级错题本" onCancel={event=>{
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        const back = Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>('[data-class-back]') ?? []).find(button => button.checkVisibility());
        if (choices.length) return;
        if (back) back.click();
        else close();
    }}>
        {!reading && <header className="class-header">
            <button className="class-back" onClick={close}>{project ? '返回试卷' : '返回首页'}</button>
            <h2>{session && !setup && page !== 'term' ? `${teachingClass?.name} · ${session.title}` : '班级错题本'}</h2>
        </header>}
        {error && <div role="alert" className="class-error">{error} <button onClick={()=>{if(canLeave())void load();}}>重新载入</button></div>}
        {book && <>
            <div className="class-scope" hidden={reading || (page === 'term' && !setup)}>
                {candidates.length>0 && <label>当前班级与场次<select value={setup?'':active} onChange={e=>{if(canLeave())select(e.target.value);}}>
                    {setup && <option value="" disabled>选择场次</option>}
                    {candidates.map(s=><option key={s.id} value={s.id}>{book.classes.find(c=>c.id===s.classId)?.name} · {s.title} · {s.date} · {s.term}</option>)}
                </select></label>}
                {project && !setup && <button onClick={()=>{if(canLeave())setSetup(true);}}>新建班级或场次</button>}
                {session && !setup && <button onClick={()=>{setRename(!rename);setClassName(teachingClass?.name??'');}}>班级名称</button>}
            </div>
            {rename && !reading && !setup && teachingClass && <form className="class-fields" onSubmit={async e=>{e.preventDefault();try{
                await save({...book,classes:book.classes.map(c=>c.id===teachingClass.id?{...c,name:className.trim()}:c)});setRename(false);
            }catch{ /* save displays the error */ }}}>
                <label>{teachingClass.cohort} · 班级名称<input required value={className} onChange={e=>setClassName(e.target.value)}/></label>
                <button type="submit">保存名称</button></form>}
            {setup && project ? <ClassSessionForm book={book} project={project} initialClass={teachingClass} onSave={async(next,id)=>{
                if(next!==current.current) await save(next);select(id);setPage('scores');
            }}/> : session ? <>
                <nav hidden={reading} className="class-tabs" aria-label="班级错题本栏目">{sections.map(([id,label])=><button key={id} aria-current={page===id?'page':undefined}
                    onClick={()=>{if(id!==page&&canLeave()){setPage(id);setNotice('');}}}>{label}</button>)}</nav>
                {notice && !reading && <p className="class-notice" role="status">{notice}</p>}
                <div className="class-content" key={session.id+page+loadCount}>
                    {page==='scores' && <ClassScores session={session} onSave={saveSession} onComplete={message=>{setNotice(message);setPage('lesson');}}/>}
                    {page==='lesson' && <ClassLesson book={book} session={session} onReadingChange={setReading} onSave={async next=>{await saveSession(next);}}/>}
                    {page==='retest' && <ClassRetest book={book} session={session} onSave={async next=>{await save(next);}}/>}
                    {page==='term' && <ClassHistory book={book} session={session} onReadingChange={setReading} onSave={async next=>{await save(next);}}/>}
                </div>
                {page==='scores' && corrections.length>0 && <details><summary>本场成绩与考点修正记录（{corrections.length}）</summary>
                    <ul>{corrections.map((c,i)=><li key={i}>{new Date(c.date).toLocaleString()} · 第 {session.rows.find(row=>row.id===c.rowId)?.number} 题 · {correctionText(c.field,c.before)} → {correctionText(c.field,c.after)}</li>)}</ul>
                </details>}
            </>:<p>打开一份已整理题目的试卷，在错题本中选择“录入班级成绩”。</p>}
            {choices.length>0 && <section className="class-correction" role="alertdialog" aria-label="确认考点修正">
                <h3>同时修正哪些关联记录？</h3><p>本场考试将采用新考点。可一并修正本班其他场次和复测。</p>
                {choices.map(c=><label key={c.id}><input type="checkbox" checked={checked.includes(c.id)}
                    onChange={e=>setChecked(e.target.checked?[...checked,c.id]:checked.filter(id=>id!==c.id))}/>{c.label} · {c.oldTopic} → {c.newTopic}</label>)}
                <button onClick={()=>resolveChoices.current?.(checked)}>保存考点修正</button><button onClick={()=>resolveChoices.current?.(null)}>取消修正</button>
            </section>}
        </>}
    </dialog>;
}
