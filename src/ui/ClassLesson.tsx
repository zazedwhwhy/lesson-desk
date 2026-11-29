import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { localDay } from '../core/notebook';
import { classLessonResult, classLessonRows, recordClassTaught, type ClassLessonFilter, type ClassLessonOrder } from '../core/class-lesson';
import { scoreLabel } from '../core/class-scores';
import { topicChoices } from '../core/class-topics';
import { friendlyError } from '../core/errors';
import type { ClassPreparationResult } from '../desktop/class-preparation';
import { invoke } from './api';
import { ClassProjection, rateSummary } from './ClassProjection';
import { ClassVersionReview } from './ClassVersionReview';
import './ClassLesson.css';

type Kind = PreparedVersion['kind'];
type Job = { id: string; kind: Kind | 'topic' };
type Reading = { id: string; kind: Kind; latest: boolean };
type ChecklistAnchor = { id: string; before: string[]; index: number; scroll: number; offset: number; result: Kind | undefined };
type SelectionChange = { value: boolean; token: number };
const resultKey = (job: Job) => `${job.id}:${job.kind}`;
const versionNames = { lesson: '讲解', variant: '变式' };
type PreparationContext = Pick<ClassRow, 'topic' | 'typical'>;
function matchesPreparation(row: ClassRow | undefined, input: PreparationContext, kind: Kind) {
    return row?.topic === input.topic && (kind === 'variant' || row.typical === input.typical);
}
const changedPreparation = '生成期间主要考点或本班备注有修改，请按新内容重试。';

export function ClassLesson({ book, session, onSave, onReadingChange }: {
    book: ClassBook; session: ClassSession; onSave: (next: ClassSession) => Promise<void>;
    onReadingChange?: (reading: boolean) => void;
}) {
    const [filter, setFilter] = useState<ClassLessonFilter>('all');
    const [query, setQuery] = useState('');
    const [sort, setSort] = useState<ClassLessonOrder>('paper');
    const [reading, setReading] = useState<Reading>();
    const [returned, setReturned] = useState('');
    const [projection, setProjection] = useState<{ ids: string[]; initialId?: string }>();
    const [selections, setSelections] = useState<Record<string, SelectionChange>>({});
    const selectionToken = useRef(0);
    const list = useRef<HTMLDivElement>(null);
    const lineRefs = useRef(new Map<string, HTMLTableRowElement>());
    const checklistAnchor = useRef<ChecklistAnchor | undefined>(undefined);
    const materialScroll = useRef(new Map<string, number>());
    const [font, setFont] = useState(24);
    const [toc, setToc] = useState(true);
    const [work, setWork] = useState<{ done: number; total: number }>();
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [unsaved, setUnsaved] = useState<Record<string, PreparationContext & { version: PreparedVersion }>>({});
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

    const displayed = useMemo(() => ({
        ...session,
        rows: session.rows.map(row => ({
            ...row,
            focus: selections[row.id + ':focus']?.value ?? row.focus,
            practice: selections[row.id + ':practice']?.value ?? row.practice,
        })),
    }), [session, selections]);
    const rows = classLessonRows(displayed, filter, sort, query);
    const focus = displayed.rows.filter(row => row.focus);
    const practice = displayed.rows.filter(row => row.practice);
    const notTaught = focus.filter(row => !row.taught);
    const selected = session.rows.find(row => row.id === reading?.id);
    const candidateTopics = [...new Set([
        ...topicChoices(session.subject),
        ...book.sessions.filter(other => other.subject === session.subject).flatMap(other => other.rows.map(row => row.topic)).filter(Boolean),
    ])];
    const className = book.classes.find(item => item.id === session.classId)?.name;
    const isReading = !!selected;
    useLayoutEffect(() => { onReadingChange?.(isReading); }, [isReading, onReadingChange]);

    function openReading(id: string, kind: Kind = 'lesson', latest = false) {
        const node = lineRefs.current.get(id);
        const scroller = list.current;
        if (node && scroller) {
            const before = rows.map(row => row.id);
            checklistAnchor.current = {
                id, before, index: before.indexOf(id), scroll: scroller.scrollTop,
                offset: node.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
                result: latest ? kind : undefined,
            };
        }
        setReading({ id, kind, latest });
    }

    useLayoutEffect(() => {
        const anchor = checklistAnchor.current;
        if (isReading || !anchor || !list.current) return;
        const scroller = list.current;
        // Wait for the surrounding notebook header to return before measuring the list.
        const frame = requestAnimationFrame(() => {
            checklistAnchor.current = undefined;
            const ordered = [anchor.id, ...anchor.before.slice(anchor.index + 1), ...anchor.before.slice(0, anchor.index).reverse()];
            const id = ordered.find(candidate => lineRefs.current.has(candidate))
                ?? rows[Math.min(anchor.index, rows.length - 1)]?.id;
            scroller.scrollTop = anchor.scroll;
            const node = id ? lineRefs.current.get(id) : undefined;
            if (!id || !node) {
                setReturned('');
                scroller.focus({ preventScroll: true });
                return;
            }
            scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
            const button = anchor.result && id === anchor.id ? node.querySelector<HTMLButtonElement>(`[data-result="${anchor.result}"]`) : undefined;
            (button ?? node.querySelector<HTMLButtonElement>('[data-open-lesson]'))?.focus({ preventScroll: true });
            setReturned(id);
        });
        return () => cancelAnimationFrame(frame);
    }, [isReading]);

    function startProjection(initialId?: string) {
        setProjection({ ids: focus.map(row => row.id), initialId });
    }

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
    function selectWork(id: string, key: 'focus' | 'practice', value: boolean) {
        const name = `${id}:${key}`;
        const token = ++selectionToken.current;
        setSelections(before => ({ ...before, [name]: { value, token } }));
        run('', async () => {
            try { await updateRow(id, row => ({ ...row, [key]: value })); }
            finally {
                setSelections(before => {
                    if (before[name]?.token !== token) return before;
                    const next = { ...before };
                    delete next[name];
                    return next;
                });
            }
        });
    }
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
                        await saveQueue.current;
                        const now = current.current.rows.find(candidate => candidate.id === row.id);
                        if (!matchesPreparation(now, row, result.version.kind)) throw Error(changedPreparation);
                        try { await saveVersion(row.id, result.version); }
                        catch (failure) {
                            setUnsaved(before => ({ ...before, [name]: { version: result.version, topic: row.topic, typical: row.typical } }));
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
    const allJobs = displayed.rows.flatMap(row => {
        const kinds: Kind[] = [...row.focus ? ['lesson' as const] : [], ...row.practice ? ['variant' as const] : []];
        return kinds.filter(kind => !row.versions.some(version => version.kind === kind) && !unsaved[resultKey({ id: row.id, kind })])
            .map(kind => ({ id: row.id, kind }));
    });

    function navigateReader(id: string, kind: Kind, latest: boolean) {
        setReading({ id, kind, latest });
    }

    return <section className="class-lesson" data-reading={isReading || undefined}
        data-class-busy={work || saving || projection ? 'true' : undefined} data-class-dirty={Object.keys(unsaved).length>0 || undefined}>
        <div className="class-lesson-checklist" hidden={isReading}>
        <header className="class-lesson-bar class-lesson-controls">
            <h3>备课与讲评</h3>
            <label><span>筛选</span><select value={filter} onChange={event => setFilter(event.target.value as ClassLessonFilter)}>
                <option value="all">整卷</option><option value="collected">入本与已选</option><option value="review">待核对</option>
            </select></label>
            <label><span>排序</span><select value={sort} onChange={event => setSort(event.target.value as ClassLessonOrder)}>
                <option value="paper">原卷顺序</option><option value="rate">{scoreLabel(session)}从高到低</option>
                <option value="loss">平均失分率从高到低</option>
            </select></label>
            <label>查找题目<input type="search" placeholder="题号、考点或标签" value={query} onChange={e=>setQuery(e.target.value)}/></label>
            {unlinked.length > 0 && <button type="button" disabled={!!work || saving} onClick={() => void generate(unlinked.map(row => ({ id: row.id, kind: 'topic' })))}>建议考点</button>}
            {Object.keys(suggestions).length > 0 && <button type="button" disabled={saving} onClick={confirmSuggestions}>确认全部建议</button>}
        </header>
        <div className="class-lesson-bar class-lesson-actions">
            <strong aria-live="polite">{focus.length} 份讲解 · {practice.length} 道变式</strong>
            <button type="button" className="primary" disabled={!!work || saving || allJobs.length === 0}
                onClick={() => void generate(allJobs)}>准备所选内容</button>
            <button type="button" disabled={!focus.length || saving} onClick={() => startProjection()}>开始课堂投屏</button>
            {focus.length > 0 && <small className="class-lesson-progress">选了 {focus.length} 道重点题，已讲 {focus.length - notTaught.length} 道{notTaught.length ? `，${notTaught.map(row => `第 ${row.number} 题`).join('、')}待讲` : ''}</small>}
        </div>
        {work && <p role="status" className="class-lesson-status">已处理 {work.done} / {work.total} 项</p>}
        {error && <p className="error-text" role="alert">{error}</p>}
        <datalist id={choiceList}>{candidateTopics.map(topic => <option key={topic} value={topic}/>)}</datalist>
        <div className="class-lesson-table-wrap" ref={list} data-lesson-list tabIndex={-1}>
            {!rows.length ? <p className="class-lesson-empty">{filter === 'review' && !query.trim() ? '当前没有待核对的题目。' : '未找到符合条件的题目。'}</p> :
            <table className="class-lesson-table" aria-label="整卷清单">
                <thead><tr><th>题号</th><th>主要考点</th><th>本班成绩</th><th>重点讲</th><th>出变式</th><th>备课结果</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.id} ref={element => {
                    if (element) lineRefs.current.set(row.id, element);
                    else lineRefs.current.delete(row.id);
                }} data-lesson-row={row.id} data-selected={row.id === returned || undefined}>
                    <th scope="row"><button type="button" data-open-lesson onClick={() => openReading(row.id)}>第 {row.number} 题</button></th>
                    <td>
                        <TopicEntry key={row.id + ':' + row.topic} row={row} list={choiceList} suggestion={suggestions[row.id]} saving={saving}
                            save={value => run('', () => syncTopic(row.id, value))}/>
                        {errors[resultKey({ id: row.id, kind: 'topic' })] && <div className="class-lesson-result">
                            <small className="error-text">{errors[resultKey({ id: row.id, kind: 'topic' })]}</small>
                            <button type="button" disabled={!!work || saving} onClick={() => void generate([{ id: row.id, kind: 'topic' }])}>重试建议</button>
                        </div>}
                    </td>
                    <td>{rateSummary(row, session).join(' · ') || '未统计'}</td>
                    <td><input aria-label={`第 ${row.number} 题重点讲`} type="checkbox" checked={row.focus}
                        onChange={event => selectWork(row.id, 'focus', event.target.checked)}/></td>
                    <td><input aria-label={`第 ${row.number} 题出变式`} type="checkbox" checked={row.practice}
                        onChange={event => selectWork(row.id, 'practice', event.target.checked)}/></td>
                    <td>
                        {(['lesson', 'variant'] as const).map(kind => {
                            const job = { id: row.id, kind };
                            const name = resultKey(job);
                            const result = classLessonResult(row, kind);
                            return <div className="class-lesson-result" key={kind}>
                                {result && <button type="button" data-result={kind} onClick={() => openReading(row.id, kind, result !== '已采用')}>{versionNames[kind]}{result}</button>}
                                {errors[name] && <small className="error-text">{versionNames[kind]} · {errors[name]}</small>}
                                {unsaved[name] ? <button type="button" disabled={saving} onClick={() => run('', async () => {
                                    await saveQueue.current;
                                    const pending = unsaved[name];
                                    const currentRow = current.current.rows.find(item => item.id === row.id);
                                    if (!matchesPreparation(currentRow, pending, kind)) {
                                        setUnsaved(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== name)));
                                        setErrors(before => ({ ...before, [name]: changedPreparation }));
                                        return;
                                    }
                                    await saveVersion(row.id, pending.version);
                                    setUnsaved(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== name)));
                                    setErrors(before => Object.fromEntries(Object.entries(before).filter(([key]) => key !== name)));
                                })}>保存{versionNames[kind]}版本</button> : errors[name] && <button type="button" disabled={!!work || saving}
                                    onClick={() => void generate([job])}>重试{versionNames[kind]}</button>}
                            </div>;
                        })}
                    </td>
                </tr>)}</tbody>
            </table>}
        </div>
        </div>
        {selected && reading && <ClassVersionReview key={selected.id + ':' + reading.kind} row={selected} session={session} book={book}
            kind={reading.kind} openLatest={reading.latest} busy={!!work} saving={saving} font={font} toc={toc} setFont={setFont} setToc={setToc}
            materialScroll={materialScroll.current} close={() => setReading(undefined)} navigate={navigateReader}
            openProjection={selected.focus && !saving ? () => startProjection(selected.id) : undefined}
            generationError={errors[resultKey({ id: selected.id, kind: reading.kind })]}
            onSaveTags={tags => updateRow(selected.id, row => ({...row,tags}))}
            onSaveTypical={text => updateRow(selected.id, row => ({ ...row, typical: text }))}
            onRetry={kind => void generate([{ id: selected.id, kind }])}
            onSaveVersion={(version, adopt) => saveVersion(selected.id, version, adopt)} onTaught={date => taught(selected.id, date)}/>}
        {projection && <ClassProjection session={session} rows={session.rows.filter(row => projection.ids.includes(row.id))} initialId={projection.initialId}
            className={className} close={() => setProjection(undefined)} saveTaught={taught}/>}
    </section>;
}

function TopicEntry({ row, list, suggestion, saving, save }: {
    row: ClassRow; list: string; suggestion?: string; saving: boolean; save: (value: string) => void;
}) {
    const [input, setInput] = useState(row.topic);
    return <form className="class-lesson-topic" data-class-dirty={input.trim() !== row.topic || undefined}
        onSubmit={event => { event.preventDefault(); if (!saving && input.trim() !== row.topic) save(input); }}>
        <input aria-label={`第 ${row.number} 题主要考点`} list={list} value={input} placeholder="待定考点"
            onChange={event => setInput(event.target.value)}/>
        {input.trim() !== row.topic && <button type="submit" disabled={saving}>确认</button>}
        {suggestion && !row.topic && <button type="button" disabled={saving} onClick={() => save(suggestion)}>确认 {suggestion}</button>}
    </form>;
}
