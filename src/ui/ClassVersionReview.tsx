import { useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { localDay } from '../core/notebook';
import { checkLessonEvidence, lessonBlocks, reviewPreparedVersion, validLessonRegion, variantFigureIndices } from '../core/class-lesson';
import { EvidenceValidationError } from '../core/evidence';
import { friendlyError } from '../core/errors';
import { ClassFigure, ClassReadingBlocks, ClassReadingFigures, ClassText, rateSummary } from './ClassProjection';

type Kind = PreparedVersion['kind'];
type ReviewAction = 'adopt' | 'draft' | 'question-only';
const evidenceNames = { quote: '原句', rule: '用到的规律', image: '图表依据' };

type ReviewProps = {
    row: ClassRow; session: ClassSession; book: ClassBook; kind: Kind; openLatest: boolean;
    busy: boolean; saving: boolean; generationError?: string; font: number; toc: boolean;
    materialScroll: Map<string, number>; setFont: (font: number) => void; setToc: (toc: boolean) => void;
    close: () => void; navigate: (id: string, kind: Kind, latest: boolean) => void; openProjection?: () => void;
    onRetry: (kind: Kind) => void; onSaveVersion: (version: PreparedVersion, adopt: boolean) => Promise<void>;
    onSaveTags: (tags: string[]) => Promise<void>; onSaveTypical: (value: string) => Promise<void>; onTaught: (date: string) => Promise<void>;
};

export function ClassVersionReview({
    row, session, book, kind, openLatest, busy, saving, generationError, font, toc, materialScroll, setFont, setToc,
    close, navigate, openProjection, onRetry, onSaveVersion, onSaveTags, onSaveTypical, onTaught,
}: ReviewProps) {
    const { subject } = session;
    const [taughtDate, setTaughtDate] = useState(localDay());
    const [tagText, setTagText] = useState((row.tags ?? []).join('、'));
    const [typical, setTypical] = useState(row.typical);
    const [selection, setSelection] = useState(openLatest ? 'latest' : 'adopted');
    const [reuseId, setReuseId] = useState('');
    const [edit, setEdit] = useState<PreparedVersion>();
    const [showOriginal, setShowOriginal] = useState(false);
    const [revealId, setRevealId] = useState('');
    const [error, setError] = useState('');
    const back = useRef<HTMLButtonElement>(null);
    const directory = useRef<HTMLElement>(null);
    const workspace = useRef<HTMLElement>(null);
    const originalPage = useRef<HTMLElement>(null);
    const rightPage = useRef<HTMLElement>(null);
    const comparisonPage = useRef<HTMLElement>(null);
    const comparisonScroll = useRef(0);
    const tags = [...new Set(tagText.split(/[,，、]/u).map(tag => tag.trim()).filter(Boolean))];
    const tagsDirty = JSON.stringify(tags) !== JSON.stringify(row.tags ?? []);
    const versions = row.versions.filter(version => version.kind === kind);
    const className = book.classes.find(item => item.id === session.classId)?.name;
    const activeId = kind === 'lesson' ? row.lessonId : row.variantId;
    const active = versions.find(version => version.id === activeId && version.reviewed);
    const latest = versions.at(-1);
    const selected = (selection === 'adopted' ? active : versions.find(version => version.id === selection)) ?? latest;
    const currentForComparison = kind === 'variant' && selected && active && active.id !== selected.id ? active : undefined;
    const comparison = showOriginal ? undefined : currentForComparison;
    const hasMaterial = !!(row.material.trim() || row.images.length);
    const originalVisible = kind === 'variant' ? !comparison : hasMaterial;
    const materialId = session.rows.find(candidate => candidate.material === row.material && candidate.images.length === row.images.length &&
        candidate.images.every((image, index) => image === row.images[index]))?.id ?? row.id;
    const materialKey = kind === 'lesson' ? 'material:' + materialId : 'original:' + row.id;
    const selectedNumber = selected ? versions.indexOf(selected) + 1 : 0;
    const currentNumber = comparison ? versions.indexOf(comparison) + 1 : 0;
    const evidence = selected && !selected.warning ? toReadingEvidence(row, selected) : undefined;
    const materialEvidence = kind === 'lesson' && revealId === selected?.id ? evidence : undefined;
    const scores = rateSummary(row, session);
    const reusable = book.sessions.filter(other => other.classId !== session.classId && other.paperId === session.paperId).flatMap(other => {
        const source = other.rows.find(item => item.sourceId === row.sourceId && item.number === row.number &&
            item.stem === row.stem && item.material === row.material && item.images.length === row.images.length &&
            item.images.every((image, index) => image === row.images[index]));
        if (!source) return [];
        const teacherClass = book.classes.find(item => item.id === other.classId);
        return source.versions.filter(version => version.kind === kind && version.reviewed && !version.warning &&
            !versions.some(known => known.id === version.id)).map(version => ({
                version, label: [teacherClass?.name, other.title, other.date].filter(Boolean).join(' · '),
            }));
    });
    const uniqueReusable = [...new Map(reusable.map(item => [item.version.id, item])).values()];
    const reuse = uniqueReusable.find(item => item.version.id === reuseId);

    useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
    useLayoutEffect(() => {
        directory.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }, [toc]);
    useLayoutEffect(() => {
        if (originalPage.current) originalPage.current.scrollTop = materialScroll.get(materialKey) ?? 0;
    }, [materialKey, materialScroll, originalVisible]);
    useLayoutEffect(() => {
        if (comparisonPage.current) comparisonPage.current.scrollTop = comparisonScroll.current;
    }, [comparison?.id]);
    useLayoutEffect(() => {
        if (revealId && revealId === selected?.id) {
            workspace.current?.querySelector('[data-evidence="true"]')?.scrollIntoView({ block: 'nearest' });
        }
    }, [revealId, selected?.id]);

    function leave(action: () => void) {
        if (workspace.current?.querySelector('[data-class-dirty="true"]') && !window.confirm('尚有未保存的编辑，确定离开这道题？')) return;
        if (originalPage.current) materialScroll.set(materialKey, originalPage.current.scrollTop);
        action();
    }

    function resetReview() {
        setEdit(undefined);
        setRevealId('');
        setShowOriginal(false);
        comparisonScroll.current = 0;
        setError('');
    }

    function beginDraft() {
        setError('');
        setRevealId('');
        setEdit(selected ?? {
            id: '', createdAt: '', kind, question: '', evidence: '', evidenceKind: 'quote',
            answer: '', change: '', reviewed: false,
        });
        if (kind === 'variant' && rightPage.current) rightPage.current.scrollTop = 0;
    }

    function run(action: () => Promise<void>) {
        setError('');
        void action().catch(failure => setError(friendlyError(failure)));
    }

    function saveVersion(version: PreparedVersion, action: ReviewAction, edited = false) {
        run(async () => {
            const revision = edited ? { ...version, id: crypto.randomUUID(), createdAt: new Date().toISOString(), warning: undefined } : version;
            const checked = reviewPreparedVersion(row, revision, action);
            await onSaveVersion(checked, action !== 'draft');
            setSelection(checked.id);
            setReuseId('');
            resetReview();
        });
    }

    const reviewControls = <div className="class-lesson-bar class-lesson-version-actions">
        {selected && selected.id !== activeId && !selected.warning &&
            <button type="button" className="primary" disabled={saving} onClick={() => saveVersion(selected, 'adopt')}>
                {kind === 'lesson' ? '采用这份讲解' : comparison ? '采用第 ' + selectedNumber + ' 版' : '采用这道变式'}
            </button>}
        {selected?.warning && kind === 'lesson' && selected.id !== activeId &&
            <button type="button" disabled={saving} onClick={() => saveVersion(selected, 'question-only')}>只采用追问</button>}
        <button type="button" disabled={saving} onClick={beginDraft}>{selected ? '修改' : '手工录入'}</button>
        <button type="button" disabled={busy || saving} onClick={() => {
            setSelection('latest'); resetReview(); onRetry(kind);
        }}>{generationError ? '重试' : selected ? '重出' : '生成'}</button>
    </div>;

    const editForm = edit && <VersionEditor row={row} subject={subject} version={edit} disabled={saving}
        cancel={() => setEdit(undefined)} save={(version, action) => saveVersion(version, action, true)}/>;

    return <section ref={workspace} className="class-lesson-review" aria-label="备课读题"
        style={{ '--class-lesson-size': font + 'px' } as CSSProperties}>
        <header className="class-lesson-bar class-lesson-reader-bar">
            <button type="button" ref={back} data-class-back onClick={() => leave(close)}>返回清单</button>
            <button type="button" aria-label="切换题目目录" aria-expanded={toc} onClick={() => setToc(!toc)}>目录</button>
            <nav className="paper-tabs" aria-label="备课内容">
                <button type="button" aria-current={kind === 'lesson' ? 'page' : undefined} onClick={() => {
                    if (kind !== 'lesson') leave(() => navigate(row.id, 'lesson', false));
                }}>讲解</button>
                <button type="button" aria-current={kind === 'variant' ? 'page' : undefined} onClick={() => {
                    if (kind !== 'variant') leave(() => navigate(row.id, 'variant', true));
                }}>变式</button>
            </nav>
            <label className="class-lesson-font">字号 <input type="range" min="22" max="48" value={font}
                onChange={event => setFont(Number(event.target.value))}/><output>{font}</output></label>
            <div className="class-lesson-bar class-lesson-reader-tools">
                {versions.length > 1 && <label>查看版本<select value={selected?.id} onChange={event => {
                    const id = event.target.value;
                    leave(() => { setSelection(id); resetReview(); });
                }}>
                    {versions.map((version, index) => <option key={version.id} value={version.id}>
                        第 {index + 1} 版 · {version.id === activeId ? '已采用' : version.reviewed ? '已核对' : '待核对'}
                    </option>)}
                </select></label>}
                {currentForComparison && <button type="button" onClick={() => {
                    if (comparisonPage.current) comparisonScroll.current = comparisonPage.current.scrollTop;
                    if (originalPage.current) materialScroll.set(materialKey, originalPage.current.scrollTop);
                    setShowOriginal(!showOriginal);
                }}>
                    {showOriginal ? '返回版本对照' : '查看原题'}
                </button>}
                {openProjection && <button type="button" className="primary" onClick={openProjection}>开始课堂投屏</button>}
            </div>
        </header>
        <div className="class-lesson-reader">
            {toc && <nav ref={directory} className="class-lesson-directory" aria-label="题目目录">
                {session.rows.map(item => <button type="button" key={item.id} aria-current={item.id === row.id ? 'page' : undefined}
                    onClick={() => { if (item.id !== row.id) leave(() => navigate(item.id, kind, kind === 'variant')); }}>
                    第 {item.number} 题
                </button>)}
            </nav>}
            <div className="class-lesson-spread" data-spread={originalVisible || comparison ? 'true' : undefined}>
                {comparison && <article ref={comparisonPage} className="class-lesson-page" tabIndex={0} aria-label="本班当前采用">
                    <h2 className="class-lesson-page-title">{className ?? '本班'}当前采用 · 第 {currentNumber} 版</h2>
                    <VariantContent version={comparison} row={row} subject={subject} counterpart={selected}/>
                </article>}
                {originalVisible && <article ref={originalPage} className="class-lesson-page" tabIndex={0}
                    aria-label={kind === 'lesson' ? '共用材料与原题图' : '原题'}
                    onScroll={event => { materialScroll.set(materialKey, event.currentTarget.scrollTop); }}>
                    <h2 className="class-lesson-page-title">{kind === 'lesson' ? row.material.trim() ? '阅读材料' : '原题图' : '原题 · 第 ' + row.number + ' 题'}</h2>
                    <ClassReadingBlocks source={row} subject={subject} part="M" evidence={materialEvidence}/>
                    <ClassReadingFigures images={row.images} evidence={materialEvidence}/>
                    {kind === 'variant' && <ClassReadingBlocks source={row} subject={subject} part="S"/>}
                </article>}
                {kind === 'lesson' ? <article className="class-lesson-page" tabIndex={0} aria-label="原题与追问">
                    <h2 className="class-lesson-page-title">第 {row.number} 题{row.topic && ' · ' + row.topic}</h2>
                    {scores.length > 0 && <p className="class-lesson-score">本班{scores.join(' · ')}</p>}
                    <ClassReadingBlocks source={row} subject={subject} part="S" evidence={materialEvidence}/>
                    {editForm || <>
                        {selected && <div className="class-lesson-ask"><span>课堂追问</span><p><ClassText text={selected.question} subject={subject}/></p></div>}
                        {evidence && selected && <>
                            <button type="button" aria-pressed={!!materialEvidence} onClick={() => setRevealId(materialEvidence ? '' : selected.id)}>
                                {materialEvidence ? '隐藏依据' : '显示依据'}
                            </button>
                            {materialEvidence && materialEvidence.kind !== 'quote' && <p className="class-lesson-source">
                                <ClassText text={materialEvidence.text} subject={subject}/>
                            </p>}
                        </>}
                        {!selected && <p className="class-lesson-meta">尚未准备课堂讲解</p>}
                        {reviewControls}
                    </>}
                    {row.answer && <details className="class-lesson-fold"><summary>参考答案与已有讲解</summary>
                        <p className="class-lesson-source"><ClassText text={row.answer} subject={subject}/></p>
                    </details>}
                    <details className="class-lesson-fold" data-class-dirty={typical !== row.typical || undefined}>
                        <summary>本班备注</summary>
                        <label>本班典型错答<textarea value={typical} onChange={event => setTypical(event.target.value)}/></label>
                        {typical !== row.typical && <button type="button" disabled={saving} onClick={() => run(() => onSaveTypical(typical))}>保存教师备注</button>}
                    </details>
                    <details className="class-lesson-fold" data-class-dirty={tagsDirty || undefined}>
                        <summary>其他标签{row.tags?.length ? ' · ' + row.tags.join('、') : ''}</summary>
                        <label>可搜索的标签<input value={tagText} placeholder="多个标签用顿号分隔" onChange={event => setTagText(event.target.value)}/></label>
                        {tagsDirty && <button type="button" disabled={saving} onClick={() => run(() => onSaveTags(tags))}>保存标签</button>}
                    </details>
                    {row.focus && <details className="class-lesson-fold"><summary>讲评记录</summary>
                        {!row.taught && <label>实际讲评日期<input type="date" min={session.date} max={localDay()} value={taughtDate}
                            onChange={event => setTaughtDate(event.target.value)}/></label>}
                        <button type="button" disabled={saving || row.taught || !taughtDate || taughtDate < session.date || taughtDate > localDay()}
                            onClick={() => run(() => onTaught(taughtDate))}>{row.taught ? '已记录讲评' : '课后补记已讲'}</button>
                    </details>}
                    {selected?.id && selected.id === activeId && <p className="class-lesson-meta" role="status">本班已采用第 {selectedNumber} 版</p>}
                    {(error || generationError || selected?.warning) && <ReviewErrors error={error} generationError={generationError} warning={selected?.warning}/>}
                    {!edit && reuseControls()}
                </article> : <article ref={rightPage} className="class-lesson-page" tabIndex={0} aria-label="变式">
                    <h2 className="class-lesson-page-title">{selected ? '变式 · 第 ' + selectedNumber + ' 版 · ' +
                        (selected.id === activeId ? '已采用' : selected.reviewed ? '已核对' : '待核对') : '变式'}</h2>
                    {editForm || <>
                        {selected ? <VariantContent key={selected.id} version={selected} row={row} subject={subject} counterpart={comparison}/>
                            : <p className="class-lesson-meta">尚未准备同考点变式</p>}
                        {reviewControls}
                        {selected?.id && selected.id === activeId &&
                            <p className="class-lesson-meta" role="status">{className ?? '本班'}已采用第 {selectedNumber} 版</p>}
                    </>}
                    {(error || generationError || selected?.warning) && <ReviewErrors error={error} generationError={generationError} warning={selected?.warning}/>}
                    {!edit && reuseControls()}
                </article>}
            </div>
        </div>
    </section>;

    function reuseControls() {
        return uniqueReusable.length > 0 && <details className="class-lesson-fold"><summary>查看其他班级已核对版本</summary>
            <label>版本来源<select value={reuseId} onChange={event => setReuseId(event.target.value)}>
                <option value="">选择版本</option>
                {uniqueReusable.map(item => <option value={item.version.id} key={item.version.id}>{item.label} · {new Date(item.version.createdAt).toLocaleString()}</option>)}
            </select></label>
            {reuse && <>
                {kind === 'variant' ? <VariantContent key={reuse.version.id} version={reuse.version} row={row} subject={subject}/> :
                    <p className="class-lesson-source"><ClassText text={reuse.version.question} subject={subject}/></p>}
                <button type="button" disabled={saving} onClick={() => saveVersion(reuse.version, 'adopt')}>采用到本班</button>
            </>}
        </details>;
    }
}

function toReadingEvidence(row: ClassRow, version: PreparedVersion) {
    try {
        const checked = checkLessonEvidence(row, version);
        return { kind: checked.evidenceKind, text: checked.evidence, phrases: checked.evidencePhrases, condition: checked.condition,
            block: checked.evidenceBlock, imageIndex: checked.imageIndex, region: checked.region };
    } catch (error) {
        if (!(error instanceof EvidenceValidationError)) throw error;
        return undefined;
    }
}

function ReviewErrors({ error, generationError, warning }: { error?: string; generationError?: string; warning?: string }) {
    return <div className="class-lesson-review-errors">
        {error && <p className="error-text" role="alert">{error}</p>}
        {generationError && <p className="error-text" role="alert">{generationError}</p>}
        {warning && <p className="error-text">依据待核对。{warning}</p>}
    </div>;
}

function VariantContent({ version, row, subject, counterpart }: {
    version: PreparedVersion; row: ClassRow; subject: ClassSession['subject']; counterpart?: PreparedVersion;
}) {
    const [reveal, setReveal] = useState(false);
    const content = useRef<HTMLDivElement>(null);
    const source = { images: row.images, material: version.material ?? '', stem: version.question };
    const other = counterpart ? lessonBlocks({ images: row.images, material: counterpart.material ?? '', stem: counterpart.question }) : undefined;
    const evidence = !version.warning ? toReadingEvidence(row, version) : undefined;
    useLayoutEffect(() => {
        if (reveal) content.current?.querySelector('[data-evidence="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [reveal]);
    return <div ref={content} className="class-lesson-variant-content">
        {version.change && <p className="class-lesson-variant-change"><ClassText text={version.change} subject={subject}/></p>}
        <ClassReadingBlocks source={source} subject={subject} part="M" evidence={reveal ? evidence : undefined}
            counterpart={other?.filter(block => block.id.startsWith('M')).map(block => block.text)}/>
        <ClassReadingFigures images={row.images} indices={variantFigureIndices(version)} evidence={reveal ? evidence : undefined}/>
        <ClassReadingBlocks source={source} subject={subject} part="S" evidence={reveal ? evidence : undefined}
            counterpart={other?.filter(block => block.id.startsWith('S')).map(block => block.text)}/>
        {version.answer && <div className="class-lesson-ask" data-changed={!!counterpart && version.answer !== counterpart.answer || undefined}>
            <span>参考答案</span><p><ClassText text={version.answer} subject={subject}/></p>
        </div>}
        {version.evidence && <div className="class-lesson-ask" data-changed={!!counterpart && version.evidence !== counterpart.evidence || undefined}>
            <span>{evidenceNames[version.evidenceKind]}</span>
            {evidence ? <button type="button" className="class-lesson-quote" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
                <ClassText text={version.evidence} subject={subject}/>
            </button> : <p><ClassText text={version.evidence} subject={subject}/></p>}
            {version.condition && <p><ClassText text={version.condition} subject={subject}/></p>}
        </div>}
    </div>;
}

function VersionEditor({ row, subject, version, disabled, cancel, save }: {
    row: ClassRow; subject: ClassSession['subject']; version: PreparedVersion; disabled: boolean;
    cancel: () => void; save: (value: PreparedVersion, action: 'draft' | 'adopt') => void;
}) {
    const [draft, setDraft] = useState(version);
    const [coordinates, setCoordinates] = useState(() => {
        const r = version.region;
        return { x: r ? String(r.x * 100) : '', y: r ? String(r.y * 100) : '', width: r ? String(r.width * 100) : '', height: r ? String(r.height * 100) : '' };
    });
    const blocks = lessonBlocks(draft.kind === 'lesson' ? row : { ...row, stem: draft.question, material: draft.material ?? '' });
    const coordinatesComplete = Object.values(coordinates).every(value => value.trim());
    const region = coordinatesComplete ? {
        x: Number(coordinates.x) / 100, y: Number(coordinates.y) / 100,
        width: Number(coordinates.width) / 100, height: Number(coordinates.height) / 100,
    } : undefined;
    const image = draft.imageIndex === undefined ? undefined : row.images[draft.imageIndex];
    const editedVersion = { ...draft, question: draft.question.trim(), material: draft.material?.trim(), evidence: draft.evidence.trim(),
            answer: draft.answer.trim(), change: draft.change.trim(), condition: draft.condition?.trim(),
            ...(draft.evidenceKind === 'image' ? { region, evidenceBlock: undefined, condition: undefined }
                : { imageIndex: undefined, region: undefined, ...(draft.evidenceKind === 'quote' ? { condition: undefined } : {}) }),
    };
    const dirty = JSON.stringify(editedVersion) !== JSON.stringify(version);
    const citationChanged = draft.kind === 'variant' && (draft.material !== version.material || draft.question !== version.question);
    const citationMissing = citationChanged && !!(version.evidence || version.condition) && !toReadingEvidence(row, editedVersion);

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        save(editedVersion, submitter?.getAttribute('value') === 'adopt' ? 'adopt' : 'draft');
    }

    return <form className="class-lesson-edit" onSubmit={submit} data-class-dirty={dirty || undefined}>
        {draft.kind === 'variant' && row.images.length>0 && <fieldset><legend>学生作答需要的原图</legend>
            {row.images.map((_, index) => <label key={index}><input type="checkbox" checked={variantFigureIndices(draft).includes(index)}
                disabled={draft.evidenceKind === 'image' && draft.imageIndex === index}
                onChange={e => setDraft({...draft, questionImageIndices: e.target.checked
                    ? [...variantFigureIndices(draft), index] : variantFigureIndices(draft).filter(i=>i!==index)})}/>图 {index+1}</label>)}
        </fieldset>}
        {draft.kind === 'variant' && <label>新共用材料<textarea value={draft.material ?? ''} onChange={event => setDraft({ ...draft, material: event.target.value })}/></label>}
        <label>{draft.kind === 'lesson' ? '课堂追问' : '新题题面及选项'}<textarea required value={draft.question}
            onChange={event => setDraft({ ...draft, question: event.target.value })}/></label>
        {draft.kind === 'variant' && <><label>新题答案<textarea value={draft.answer} onChange={event => setDraft({ ...draft, answer: event.target.value })}/></label>
            <label>考点与条件变化<textarea value={draft.change} onChange={event => setDraft({ ...draft, change: event.target.value })}/></label></>}
        {citationMissing && <p className="error-text" role="status">改动后的题面找不到原先的引文。请核对引文并重新选择依据段落。</p>}
        <label>依据类型<select value={draft.evidenceKind} onChange={event => setDraft({ ...draft, evidenceKind: event.target.value as PreparedVersion['evidenceKind'] })}>
            {Object.entries(evidenceNames).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select></label>
        <label>{evidenceNames[draft.evidenceKind]}<textarea value={draft.evidence} onChange={event => setDraft({ ...draft, evidence: event.target.value })}/></label>
        {draft.evidenceKind === 'rule' && <label>题面中的已知条件<textarea value={draft.condition ?? ''}
            onChange={event => setDraft({ ...draft, condition: event.target.value })}/></label>}
        {draft.evidenceKind === 'image' ? <>
            <label>原题图<select value={draft.imageIndex ?? ''} onChange={event => setDraft({ ...draft, imageIndex: event.target.value === '' ? undefined : Number(event.target.value) })}>
                <option value="">选择原题图</option>{row.images.map((_, index) => <option key={index} value={index}>第 {index + 1} 张</option>)}
            </select></label>
            <div className="class-lesson-bar">{([
                ['x', '距左边'], ['y', '距上边'], ['width', '宽度'], ['height', '高度'],
            ] as const).map(([field, label]) => <label key={field}>{label}（%）<input type="number" min={0} max={100} step="any" value={coordinates[field]}
                onChange={event => setCoordinates({ ...coordinates, [field]: event.target.value })}/></label>)}</div>
            {image && <ClassFigure src={image} index={draft.imageIndex!} region={validLessonRegion(region) ? region : undefined}/>}
        </> : <>
            <label>依据段落<select value={draft.evidenceBlock ?? ''} onChange={event => setDraft({ ...draft, evidenceBlock: event.target.value || undefined })}>
                <option value="">自动定位唯一原句</option>{blocks.map(block => <option key={block.id} value={block.id}>
                    {block.id.startsWith('M') ? '材料' : '题面'}第 {block.id.slice(1)} 段 · {block.text.slice(0, 48)}
                </option>)}
            </select></label>
            {draft.evidenceBlock && <p className="class-lesson-copy"><ClassText text={blocks.find(block => block.id === draft.evidenceBlock)?.text ?? ''} subject={subject}/></p>}
        </>}
        <div className="class-lesson-bar">
            <button type="submit" value="draft" formNoValidate disabled={disabled}>保存草稿</button>
            <button className="primary" type="submit" value="adopt" disabled={disabled}>保存并采用</button>
            <button type="button" disabled={disabled} onClick={cancel}>取消修改</button>
        </div>
    </form>;
}
