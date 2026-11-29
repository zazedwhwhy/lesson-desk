import { useEffect, useId, useRef, useState } from 'react';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { localDay } from '../core/notebook';
import { recordClassTaught } from '../core/class-lesson';
import { isCollected, scoreLabel, scoreRates } from '../core/class-scores';
import { topicChoices } from '../core/class-topics';
import { friendlyError } from '../core/errors';
import type { ClassPreparationResult } from '../desktop/class-preparation';
import { invoke } from './api';
import { ClassProjection, rateSummary } from './ClassProjection';
import { ClassVersionReview } from './ClassVersionReview';
import './ClassLesson.css';

type Kind = PreparedVersion['kind'];
type Job = { id: string; kind: Kind | 'topic' };
const resultKey = (job: Job) => `${job.id}:${job.kind}`;
const versionNames = { lesson: '讲解', variant: '变式' };

export function ClassLesson({ book, session, onSave }: {
    book: ClassBook; session: ClassSession; onSave: (next: ClassSession) => Promise<void>;
}) {
    const [allRows, setAllRows] = useState(false);
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState<'paper' | 'rate'>('paper');
    const [rowId, setRowId] = useState('');
    const [projection, setProjection] = useState(false);
    const [work, setWork] = useState<{ done: number; total: number }>();
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [unsaved, setUnsaved] = useState<Record<string, PreparedVersion>>({});
    const [suggestions, setSuggestions] = useState<Record<string, string>>(() => {
        const previous=book.sessions.filter(s=>s.id!==session.id && s.paperId===session.paperId);
        return Object.fromEntries(session.rows.filter(row=>!row.topic).flatMap(row=>{
            const known=new Set(previous.flatMap(s=>s.rows.filter(r=>r.sourceId===row.sourceId && r.number===row.number &&
                r.stem===row.stem && r.material===row.material && r.topic).map(r=>r.topic)));
            return known.size===1 ? [[row.id,[...known][0]]] : [];
        }));
    });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const current = useRef(session);
    const saveQueue = useRef(Promise.resolve());
    const generation = useRef(false);
    const choiceList = useId();
    useEffect(() => { current.current = session; }, [session]);

    const relevant = session.rows.filter(row => isCollected(row, session) || row.focus || row.practice || row.taught);
    const search = query.trim().toLocaleLowerCase();
    const rows = (allRows ? session.rows : relevant).filter(row => !search ||
        [row.number,row.topic,...row.tags??[],row.stem].some(text=>text.toLocaleLowerCase().includes(search)));
    if (sort === 'rate') rows.sort((a, b) => (scoreRates(b.score, session).wrong ?? -1) - (scoreRates(a.score, session).wrong ?? -1));
    const focus = session.rows.filter(row => row.focus);
    const notTaught = focus.filter(row => !row.taught);
    const selected = session.rows.find(row => row.id === rowId);
    const candidateTopics = [...new Set([
        ...topicChoices(session.subject),
        ...book.sessions.filter(other => other.subject === session.subject).flatMap(other => other.rows.map(row => row.topic)).filter(Boolean),
    ])];
    const className = book.classes.find(item => item.id === session.classId)?.name;

    function updateRows(edit: (row: ClassRow) => ClassRow) {
        setSaving(true);
        setError('');
        const task = saveQueue.current.then(async () => {
            const before = current.current;
            const next = { ...before, rows: before.rows.map(edit) };
            await onSave(next);
            current.current = next;
        });
        const settled = task.catch(() => undefined).finally(() => {
            if (saveQueue.current === settled) setSaving(false);
        });
        saveQueue.current = settled;
        return task;
    }

    const updateRow = (id: string, edit: (row: ClassRow) => ClassRow) => updateRows(row => row.id === id ? edit(row) : row);
    function saveVersion(id: string, version: PreparedVersion, adopt = false) {
        return updateRow(id, row => {
            const exists = row.versions.some(prior => prior.id === version.id);
            const versions = exists ? row.versions.map(prior => prior.id === version.id ? version : prior) : [...row.versions, version];
            return { ...row, versions, ...(adopt && (version.kind === 'lesson' ? { lessonId: version.id } : { variantId: version.id })) };
        });
    }
    const taught = (id: string, date = localDay()) => updateRow(id, row => recordClassTaught(row, date));

    function run(label: string, fn: () => Promise<unknown>) {
        void fn().catch(failure => setError(label ? `${label}。${friendlyError(failure)}` : friendlyError(failure)));
    }

    async function generate(jobs: Job[]) {
        if (generation.current || !jobs.length) return;
        generation.current = true;
        setWork({ done: 0, total: jobs.length });
        setError('');
        setErrors(before => Object.fromEntries(Object.entries(before).filter(([name]) => !jobs.some(job => resultKey(job) === name))));
        let paused = '';
        try {
            for (let index = 0; index < jobs.length; index++) {
                const job = jobs[index];
                const name = resultKey(job);
                const row = current.current.rows.find(item => item.id === job.id);
                if (!row) continue;
                if (paused) {
                    setErrors(before => ({ ...before, [name]: `等待手动继续。${paused}` }));
                    continue;
                }
                try {
                    const result: ClassPreparationResult = await invoke('class-prepare', {
                        paperId: current.current.paperId, subject: current.current.subject, kind: job.kind,
                        row: {
                            sourceId: row.sourceId, number: row.number, stem: row.stem, material: row.material,
                            answer: row.answer, images: row.images, topic: row.topic, typical: job.kind === 'lesson' ? row.typical : '',
                        },
                    });
                    if (result.status === 'ready') {
                        try { await saveVersion(row.id, result.version); }
                        catch (failure) {
                            setUnsaved(before => ({ ...before, [name]: result.version }));
                            throw failure;
                        }
                    } else if (result.status === 'suggested') {
                        if (result.topic) setSuggestions(before => ({ ...before, [row.id]: result.topic }));
                        else setErrors(before => ({ ...before, [name]: '词表中暂无合适建议，可手动确认。' }));
                    } else {
                        if (result.status === 'paused') paused = result.message;
                        setErrors(before => ({ ...before, [name]: result.message }));
                    }
                } catch (failure) {
                    setErrors(before => ({ ...before, [name]: friendlyError(failure) }));
                } finally {
                    setWork({ done: index + 1, total: jobs.length });
                }
            }
        } finally {
            generation.current = false;
            setWork(undefined);
        }
    }

    function syncTopic(id: string, value: string) {
        return updateRow(id, row => ({ ...row, topic: value.trim() })).then(() => {
            setSuggestions(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== id)));
            setErrors(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== resultKey({ id, kind: 'topic' }))));
        });
    }

    function confirmSuggestions() {
        run('', async () => {
            await updateRows(row => suggestions[row.id] && !row.topic ? { ...row, topic: suggestions[row.id] } : row);
            setSuggestions(before => Object.fromEntries(Object.entries(before).filter(([id, topic]) => topic !== suggestions[id])));
        });
    }

    const unlinked = rows.filter(row => !row.topic && !suggestions[row.id]);
    const allJobs = session.rows.flatMap(row => {
        const kinds: Kind[] = [...row.focus ? ['lesson' as const] : [], ...row.practice ? ['variant' as const] : []];
        return kinds.filter(kind => !row.versions.some(version => version.kind === kind) && !unsaved[resultKey({ id: row.id, kind })])
            .map(kind => ({ id: row.id, kind }));
    });

    return <section className="class-lesson" data-class-busy={work || saving || projection ? 'true' : undefined} data-class-dirty={Object.keys(unsaved).length>0 || undefined}>
        <header className="class-lesson-bar">
            <h3>备课与讲评</h3>
            <label><span>范围</span><select value={allRows ? 'all' : 'collected'} onChange={event => setAllRows(event.target.value === 'all')}>
                <option value="collected">入本与已选</option><option value="all">整卷</option>
            </select></label>
            <label><span>排序</span><select value={sort} onChange={event => setSort(event.target.value === 'paper' ? 'paper' : 'rate')}>
                <option value="paper">原卷顺序</option><option value="rate">{scoreLabel(session)}从高到低</option>
            </select></label>
            <label>查找题目<input type="search" placeholder="题号、考点或标签" value={query} onChange={e=>setQuery(e.target.value)}/></label>
            <button type="button" disabled={!!work || saving || !unlinked.length} onClick={() => void generate(unlinked.map(row => ({ id: row.id, kind: 'topic' })))}>建议考点</button>
            {Object.keys(suggestions).length > 0 && <button type="button" disabled={saving} onClick={confirmSuggestions}>确认全部建议</button>}
        </header>
        <div className="class-lesson-bar">
            <button type="button" disabled={saving || !rows.some(row => !row.focus)} onClick={() => {
                const ids = new Set(rows.map(row => row.id));
                run('', () => updateRows(row => ids.has(row.id) ? { ...row, focus: true } : row));
            }}>全部设为重点讲</button>
            <button type="button" className="primary" disabled={!!work || saving || allJobs.length === 0}
                onClick={() => void generate(allJobs)}>准备所选内容</button>
            <button type="button" disabled={!focus.length || saving} onClick={() => setProjection(true)}>开始课堂投影</button>
            {focus.length > 0 && <small>选了 {focus.length} 道重点题，已讲 {focus.length - notTaught.length} 道{notTaught.length ? `，待讲 ${notTaught.map(row => `第 ${row.number} 题`).join('、')}` : ''}</small>}
        </div>
        {work && <p role="status" className="class-lesson-status">已处理 {work.done} / {work.total} 项</p>}
        {allJobs.length>0 && !work && <div role="group" aria-label="确认生成范围" className="class-lesson-bar class-lesson-preview">
            <strong>{allJobs.filter(job => job.kind === 'lesson').length} 份讲解，{allJobs.filter(job => job.kind === 'variant').length} 道变式</strong>
            {['lesson', 'variant'].map(kind => allJobs.some(job => job.kind === kind) && allJobs.some(job => job.kind !== kind) &&
                <button key={kind} type="button" disabled={saving} onClick={() => void generate(allJobs.filter(job => job.kind === kind))}>只生成{versionNames[kind as Kind]}</button>)}
        </div>}
        {error && <p className="error-text" role="alert">{error}</p>}
        <datalist id={choiceList}>{candidateTopics.map(topic => <option key={topic} value={topic}/>)}</datalist>
        {!rows.length ? <p>{search ? '未找到符合条件的题目。' : '当前没有入本题。打开整卷可选题或补录考点。'}</p> : <div className="class-lesson-table-wrap">
            <table className="class-lesson-table">
                <thead><tr><th>题号</th><th>成绩</th><th>主要考点</th><th>重点讲</th><th>出变式</th><th>备课结果</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.id} data-selected={row.id === rowId ? 'true' : undefined}>
                    <th scope="row"><button type="button" aria-pressed={rowId === row.id} onClick={() => setRowId(row.id)}>第 {row.number} 题</button></th>
                    <td>{rateSummary(row, session).join(' · ') || '未统计'}</td>
                    <td>
                        <TopicEntry key={row.id + ':' + row.topic} row={row} list={choiceList} suggestion={suggestions[row.id]} saving={saving}
                            save={value => run('', () => syncTopic(row.id, value))}/>
                        {errors[resultKey({ id: row.id, kind: 'topic' })] && <div className="class-lesson-result">
                            <small className="error-text">{errors[resultKey({ id: row.id, kind: 'topic' })]}</small>
                            <button type="button" disabled={!!work || saving} onClick={() => void generate([{ id: row.id, kind: 'topic' }])}>重试建议</button>
                        </div>}
                    </td>
                    <td><input aria-label={`第 ${row.number} 题重点讲`} type="checkbox" checked={row.focus} disabled={saving}
                        onChange={event => { const checked = event.target.checked; run('', () => updateRow(row.id, item => ({ ...item, focus: checked }))); }}/></td>
                    <td><input aria-label={`第 ${row.number} 题出变式`} type="checkbox" checked={row.practice} disabled={saving}
                        onChange={event => { const checked = event.target.checked; run('', () => updateRow(row.id, item => ({ ...item, practice: checked }))); }}/></td>
                    <td>
                        {(['lesson', 'variant'] as const).map(kind => {
                            const job = { id: row.id, kind };
                            const name = resultKey(job);
                            const selectedId = kind === 'lesson' ? row.lessonId : row.variantId;
                            const versions = row.versions.filter(version => version.kind === kind);
                            return <div className="class-lesson-result" key={kind}>
                                {versions.length > 0 && <button type="button" onClick={() => setRowId(row.id)}>{versionNames[kind]}{versions.some(version => !version.reviewed) ? '待核对' : selectedId ? '已采用' : '可选'}</button>}
                                {errors[name] && <small className="error-text">{versionNames[kind]} · {errors[name]}</small>}
                                {unsaved[name] ? <button type="button" disabled={saving} onClick={() => run('', async () => {
                                    await saveVersion(row.id, unsaved[name]);
                                    setUnsaved(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== name)));
                                    setErrors(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== name)));
                                })}>保存{versionNames[kind]}版本</button> : errors[name] && <button type="button" disabled={!!work || saving}
                                    onClick={() => void generate([job])}>重试{versionNames[kind]}</button>}
                            </div>;
                        })}
                    </td>
                </tr>)}</tbody>
            </table>
        </div>}
        {selected && <ClassVersionReview key={selected.id} row={selected} session={session} book={book} busy={!!work} saving={saving}
            onSaveTags={tags => updateRow(selected.id, row => ({...row,tags}))}
            onSaveTypical={text => updateRow(selected.id, row => ({ ...row, typical: text }))}
            onRetry={kind => void generate([{ id: selected.id, kind }])}
            onAdopt={version => saveVersion(selected.id, version, true)} onTaught={date => taught(selected.id, date)}/>}
        {projection && <ClassProjection session={session} rows={focus} className={className} close={() => setProjection(false)} saveTaught={taught}/>}
    </section>;
}

function TopicEntry({ row, list, suggestion, saving, save }: {
    row: ClassRow; list: string; suggestion?: string; saving: boolean; save: (value: string) => void;
}) {
    const [input, setInput] = useState(row.topic);
    return <form className="class-lesson-topic" onSubmit={event => { event.preventDefault(); if (!saving && input.trim() !== row.topic) save(input); }}>
        <input aria-label={`第 ${row.number} 题主要考点`} list={list} value={input} placeholder="待定考点"
            onChange={event => setInput(event.target.value)}/>
        {input.trim() !== row.topic && <button type="submit" disabled={saving}>确认</button>}
        {suggestion && !row.topic && <button type="button" disabled={saving} onClick={() => save(suggestion)}>确认 {suggestion}</button>}
    </form>;
}
