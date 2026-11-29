import React, {useState} from 'react';
import type {Project} from '../core/model';
import {localDay} from '../core/notebook';
import {newClassSession, schoolTerm, type ClassBook, type TeachingClass} from '../core/class-book';

interface Props {
    book:ClassBook;
    project:Project;
    initialClass?:TeachingClass;
    onSave:(book:ClassBook, id:string)=>Promise<void>;
}

export function ClassSessionForm({book,project,initialClass,onSave}:Props) {
    const [classId,setClassId]=useState(initialClass?.id ?? book.classes.at(-1)?.id ?? '');
    const [name,setName]=useState('');
    const [cohort,setCohort]=useState('');
    const [date,setDate]=useState(localDay());
    const [term,setTerm]=useState(schoolTerm(date));
    const [title,setTitle]=useState(project.title);
    const [error,setError]=useState('');
    const [saving,setSaving]=useState(false);

    async function submit(event:React.FormEvent) {
        event.preventDefault();
        if(saving) return;
        setSaving(true);
        setError('');
        try {
            const c=book.classes.find(item=>item.id===classId) ??
                {id:crypto.randomUUID(),name:name.trim(),cohort:cohort.trim()};
            if(!c.name || !c.cohort) throw Error('请填写班级名称和届别。');
            if(!date || !term.trim() || !title.trim()) throw Error('请填写场次名称、日期和学期。');
            if(!classId && book.classes.some(item=>item.name===c.name && item.cohort===c.cohort)) throw Error('这个教学班已存在，请从教学班列表选择。');
            const existing=book.sessions.find(s=>s.paperId===project.id && s.classId===c.id && s.date===date && s.title===title.trim());
            if(existing) { await onSave(book,existing.id); return; }
            const session=newClassSession(project,c.id,date,term,title);
            const last=book.sessions.filter(s=>s.classId===c.id && s.subject===project.subject).at(-1);
            if(last) { session.wrongThreshold=last.wrongThreshold; session.lossThreshold=last.lossThreshold; }
            await onSave({...book,classes:classId?book.classes:[...book.classes,c],sessions:[...book.sessions,session]},session.id);
        } catch(e) {setError(e instanceof Error?e.message:String(e));}
        finally {setSaving(false);}
    }
    return <form className="class-session-form" onSubmit={submit}>
        <h3>录入考试场次</h3>
        <div className="class-fields">
            <label>教学班<select value={classId} onChange={e=>setClassId(e.target.value)}>
                <option value="">新建教学班</option>{book.classes.map(c=><option key={c.id} value={c.id}>{c.name} · {c.cohort}</option>)}
            </select></label>
            {!classId && <><label>班级名称<input value={name} placeholder="高一（3）班" required onChange={e=>setName(e.target.value)}/></label>
            <label>届别<input value={cohort} placeholder="2026 级" required onChange={e=>setCohort(e.target.value)}/></label></>}
            <label>场次名称<input value={title} required onChange={e=>setTitle(e.target.value)}/></label>
            <label>考试日期<input type="date" value={date} required onChange={e=>{setDate(e.target.value);if(e.target.value)setTerm(schoolTerm(e.target.value));}}/></label>
            <label>学期<input value={term} required onChange={e=>setTerm(e.target.value)}/></label>
        </div>
        <button type="submit" disabled={saving}>进入成绩录入</button>
        {error && <p role="alert">{error}</p>}
    </form>;
}
