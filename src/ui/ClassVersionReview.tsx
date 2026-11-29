import { localDay } from '../core/notebook';
import { useState, type FormEvent } from 'react';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { checkLessonEvidence, lessonBlocks, validLessonRegion, variantFigureIndices } from '../core/class-lesson';
import { friendlyError } from '../core/errors';
import { ClassFigure, ClassText } from './ClassProjection';

type Kind = PreparedVersion['kind'];
const names = { lesson: '课堂追问与依据', variant: '同考点变式' };
const evidenceNames = { quote: '原句', rule: '用到的规律', image: '图表依据' };

export function ClassVersionReview({ row, session, book, busy, saving, onRetry, onAdopt, onSaveTypical, onSaveTags, onTaught }: {
    row: ClassRow; session: ClassSession; book: ClassBook; busy: boolean; saving: boolean;
    onRetry: (kind: Kind) => void; onAdopt: (version: PreparedVersion) => Promise<void>;
    onSaveTags: (tags:string[])=>Promise<void>;
    onSaveTypical: (value: string) => Promise<void>; onTaught: (date:string) => Promise<void>;
}) {
    const [taughtDate,setTaughtDate]=useState(localDay());
    const [tagText,setTagText]=useState((row.tags??[]).join('、'));
    const tags=[...new Set(tagText.split(/[,，、]/u).map(tag=>tag.trim()).filter(Boolean))];
    const [typical, setTypical] = useState(row.typical);
    const [error, setError] = useState('');
    const matchingVersions = book.sessions.filter(other => other.classId !== session.classId && other.paperId === session.paperId).flatMap(other => {
        const source = other.rows.find(item => item.sourceId === row.sourceId && item.number === row.number && item.stem === row.stem && item.material === row.material);
        if (!source || source.stem !== row.stem || source.material !== row.material ||
            source.images.length !== row.images.length || source.images.some((image, index) => image !== row.images[index])) return [];
        const teacherClass = book.classes.find(item => item.id === other.classId);
        return source.versions.filter(version => version.reviewed && !version.warning).map(version => ({
            version, label: [teacherClass?.name, other.title, other.date].filter(Boolean).join(' · '),
        }));
    });
    const reusable = [...new Map(matchingVersions.map(item => [item.version.id, item])).values()];

    function run(action: () => Promise<void>) {
        setError('');
        void action().catch(failure => setError(friendlyError(failure)));
    }

    return <section className="class-lesson-review" aria-label={`核对第 ${row.number} 题备课内容`}>
        <div className="class-lesson-bar">
            <h3>核对第 {row.number} 题</h3>
            {row.focus && !row.taught && <label>实际讲评日期<input type="date" min={session.date} max={localDay()} value={taughtDate} onChange={e=>setTaughtDate(e.target.value)}/></label>}
            {row.focus && <button type="button" disabled={saving || row.taught || !taughtDate || taughtDate<session.date || taughtDate>localDay()} onClick={() => run(()=>onTaught(taughtDate))}>{row.taught ? '已记录讲评' : '课后补记已讲'}</button>}
        </div>
        <p>采用前请核对学生会看到的题面、追问和依据，移除其中的教师备注或个人信息。</p>
        <details className="class-lesson-original"><summary>原题与共用材料</summary>
            {row.material && <p><ClassText text={row.material} subject={session.subject}/></p>}
            <p><ClassText text={row.stem} subject={session.subject}/></p>
            {row.images.map((src, index) => <ClassFigure key={index} src={src} index={index}/>)}
            {row.answer && <div className="class-lesson-copy"><strong>参考答案与已有讲解</strong><p><ClassText text={row.answer} subject={session.subject}/></p></div>}
        </details>
        <details><summary>其他标签{row.tags?.length ? ' · '+row.tags.join('、') : ''}</summary>
            <label>可搜索的标签<input value={tagText} placeholder="多个标签用顿号分隔" onChange={e=>setTagText(e.target.value)}/></label>
            {JSON.stringify(tags)!==JSON.stringify(row.tags??[]) && <button type="button" disabled={saving} onClick={()=>run(()=>onSaveTags(tags))}>保存标签</button>}
        </details>
        <div className="class-lesson-note">
            <label>本班典型错答（教师备注）<textarea value={typical} onChange={event => setTypical(event.target.value)}/></label>
            {typical !== row.typical && <button type="button" disabled={saving} onClick={() => run(() => onSaveTypical(typical))}>保存教师备注</button>}
        </div>
        {error && <p role="alert" className="error-text">{error}</p>}
        {(['lesson', 'variant'] as const).map(kind => <VersionLane key={kind} kind={kind} row={row} subject={session.subject}
            reused={reusable.filter(item => item.version.kind === kind && !row.versions.some(version => version.id === item.version.id))}
            busy={busy} saving={saving} onRetry={() => onRetry(kind)} onAdopt={onAdopt}/>)}
    </section>;
}

function VersionLane({ kind, row, subject, reused, busy, saving, onRetry, onAdopt }: {
    kind: Kind; row: ClassRow; subject: ClassSession['subject']; reused: { version: PreparedVersion; label: string }[];
    busy: boolean; saving: boolean; onRetry: () => void; onAdopt: (version: PreparedVersion) => Promise<void>;
}) {
    const versions = row.versions.filter(version => version.kind === kind).slice().reverse();
    const activeId = kind === 'lesson' ? row.lessonId : row.variantId;
    const [selectedId, setSelectedId] = useState('');
    const [reuseId, setReuseId] = useState('');
    const [edit, setEdit] = useState<PreparedVersion>();
    const [error, setError] = useState('');
    const selected = versions.find(version => version.id === selectedId) ?? versions[0];
    const comparison = versions.find(version => version.id === activeId && version.id !== selected?.id)
        ?? versions.find(version => version.id !== selected?.id);
    const other = reused.find(item => item.version.id === reuseId);

    async function adopt(version: PreparedVersion, edited = false, questionOnly = false) {
        setError('');
        try {
            if (!version.question.trim()) throw Error(kind === 'lesson' ? '请填写课堂追问。' : '请填写变式题面。');
            if (kind === 'variant' && (!version.answer.trim() || !version.change.trim())) throw Error('请填写变式的答案及考点与条件变化。');
            const reviewed = edited ? { ...version, id: crypto.randomUUID(), createdAt: new Date().toISOString(), warning: undefined } : version;
            const checked = questionOnly ? reviewed : checkLessonEvidence(row, reviewed);
            await onAdopt({ ...checked, reviewed: true });
            setSelectedId(checked.id);
            setReuseId('');
            setEdit(undefined);
        } catch (failure) { setError(friendlyError(failure)); }
    }

    function beginDraft() {
        setError('');
        setEdit(selected ?? {
            id: '', createdAt: '', kind, question: '', evidence: '', evidenceKind: 'quote', answer: '', change: '', reviewed: false,
        });
    }

    return <section className="class-lesson-lane" aria-label={names[kind]}>
        <div className="class-lesson-bar">
            <h4>{names[kind]}</h4>
            {versions.length > 1 && <label><span>查看版本</span><select value={selected?.id} onChange={event => {
                setSelectedId(event.target.value); setEdit(undefined); setError('');
            }}>
                {versions.map((version, index) => <option value={version.id} key={version.id}>
                    版本 {versions.length - index} · {version.id === activeId ? '已采用' : version.reviewed ? '已核对' : '待核对'}
                </option>)}
            </select></label>}
            <button type="button" disabled={busy || saving} onClick={() => { setSelectedId(''); onRetry(); }}>{selected ? '重出' : '生成'}</button>
            <button type="button" disabled={saving || !!edit} onClick={beginDraft}>{selected ? '修改' : '手工录入'}</button>
            {selected && selected.id !== activeId && <button type="button" className="primary" disabled={saving || !!edit || !!selected.warning}
                onClick={() => void adopt(selected)}>核对并采用</button>}
            {selected?.warning && kind === 'lesson' && selected.id !== activeId &&
                <button type="button" disabled={saving || !!edit} onClick={() => void adopt(selected, false, true)}>只采用追问</button>}
        </div>
        {error && <p role="alert" className="error-text">{error}</p>}
        {edit ? <VersionEditor row={row} subject={subject} version={edit} disabled={saving}
            cancel={() => setEdit(undefined)} save={version => void adopt(version, true)}/>
            : selected && <div className="class-lesson-compare" data-comparison={comparison ? 'true' : undefined}>
                <VersionContent version={selected} row={row} subject={subject} label={selected.id === activeId ? '已采用' : selected.reviewed ? '已核对' : '待核对'}/>
                {comparison && <VersionContent version={comparison} row={row} subject={subject} label={comparison.id === activeId ? '对照 · 已采用' : '对照版本'}/>}
            </div>}
        {reused.length > 0 && !edit && <details className="class-lesson-reuse"><summary>查看其他班级已核对版本</summary>
            <div className="class-lesson-bar">
                <label><span>版本来源</span><select value={reuseId} onChange={event => setReuseId(event.target.value)}>
                    <option value="">选择版本</option>
                    {reused.map(item => <option value={item.version.id} key={item.version.id}>{item.label} · {new Date(item.version.createdAt).toLocaleString()}</option>)}
                </select></label>
                <button type="button" disabled={!other || saving} onClick={() => { if (other) void adopt(other.version); }}>采用到本班</button>
            </div>
            {other && <VersionContent version={other.version} row={row} subject={subject}/>}
        </details>}
    </section>;
}

function VersionContent({ version, row, subject, label }: {
    version: PreparedVersion; row: ClassRow; subject: ClassSession['subject']; label?: string;
}) {
    const index = version.imageIndex;
    const image = index === undefined ? undefined : row.images[index];
    const fields: [string, string | undefined][] = [
        ['共用材料', version.material], [version.kind === 'lesson' ? '追问' : '新题', version.question], ['答案', version.answer],
        [evidenceNames[version.evidenceKind], version.evidence],
        ['已知条件', version.condition], ['考点与条件变化', version.change],
    ];
    const location = version.evidenceBlock?.match(/^([MS])(\d+)$/u);
    return <div className="class-lesson-version">
        {label && <small>{label} · {new Date(version.createdAt).toLocaleString()}</small>}
        {version.warning && <p className="error-text">依据待核对。{version.warning}</p>}
        <dl>{fields.filter(([, text]) => !!text).map(([name, text]) => <div key={name}>
            <dt>{name}</dt><dd><ClassText text={text!} subject={subject}/></dd>
        </div>)}</dl>
        {version.kind === 'variant' && variantFigureIndices(version).filter(i => version.evidenceKind !== 'image' || i !== index).map(i => <ClassFigure key={i} src={row.images[i]} index={i}/>)}
        {location && <small>{location[1] === 'M' ? '材料' : '题面'}第 {location[2]} 段</small>}
        {version.evidenceKind === 'image' && index !== undefined && image && <ClassFigure src={image} index={index}
            region={version.warning ? undefined : version.region}/>}
    </div>;
}

function VersionEditor({ row, subject, version, disabled, cancel, save }: {
    row: ClassRow; subject: ClassSession['subject']; version: PreparedVersion; disabled: boolean;
    cancel: () => void; save: (value: PreparedVersion) => void;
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

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        save({ ...draft, question: draft.question.trim(), material: draft.material?.trim(), evidence: draft.evidence.trim(),
            answer: draft.answer.trim(), change: draft.change.trim(), condition: draft.condition?.trim(),
            ...(draft.evidenceKind === 'image' ? { region, evidenceBlock: undefined, condition: undefined }
                : { imageIndex: undefined, region: undefined, ...(draft.evidenceKind === 'quote' ? { condition: undefined } : {}) }),
        });
    }

    return <form className="class-lesson-edit" onSubmit={submit} data-class-dirty={JSON.stringify(draft)!==JSON.stringify(version) || undefined}>
        {draft.kind === 'variant' && row.images.length>0 && <fieldset><legend>学生作答需要的原图</legend>
            {row.images.map((_, index) => <label key={index}><input type="checkbox" checked={variantFigureIndices(draft).includes(index)}
                disabled={draft.evidenceKind === 'image' && draft.imageIndex === index}
                onChange={e => setDraft({...draft, questionImageIndices: e.target.checked
                    ? [...variantFigureIndices(draft), index] : variantFigureIndices(draft).filter(i=>i!==index)})}/>图 {index+1}</label>)}
        </fieldset>}
        {draft.kind === 'variant' && <label>新共用材料<textarea value={draft.material ?? ''} onChange={event => setDraft({ ...draft, material: event.target.value })}/></label>}
        <label>{draft.kind === 'lesson' ? '课堂追问' : '新题题面及选项'}<textarea required value={draft.question}
            onChange={event => setDraft({ ...draft, question: event.target.value })}/></label>
        {draft.kind === 'variant' && <><label>新题答案<textarea required value={draft.answer} onChange={event => setDraft({ ...draft, answer: event.target.value })}/></label>
            <label>考点与条件变化<textarea required value={draft.change} onChange={event => setDraft({ ...draft, change: event.target.value })}/></label></>}
        <label>依据类型<select value={draft.evidenceKind} onChange={event => setDraft({ ...draft, evidenceKind: event.target.value as PreparedVersion['evidenceKind'] })}>
            {Object.entries(evidenceNames).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select></label>
        <label>{evidenceNames[draft.evidenceKind]}<textarea required value={draft.evidence} onChange={event => setDraft({ ...draft, evidence: event.target.value })}/></label>
        {draft.evidenceKind === 'rule' && <label>题面中的已知条件<textarea required value={draft.condition ?? ''}
            onChange={event => setDraft({ ...draft, condition: event.target.value })}/></label>}
        {draft.evidenceKind === 'image' ? <>
            <label>原题图<select required value={draft.imageIndex ?? ''} onChange={event => setDraft({ ...draft, imageIndex: event.target.value === '' ? undefined : Number(event.target.value) })}>
                <option value="">选择原题图</option>{row.images.map((_, index) => <option key={index} value={index}>第 {index + 1} 张</option>)}
            </select></label>
            <div className="class-lesson-bar">{([
                ['x', '距左边'], ['y', '距上边'], ['width', '宽度'], ['height', '高度'],
            ] as const).map(([field, label]) => <label key={field}>{label}（%）<input type="number" min={0} max={100} step="any" required value={coordinates[field]}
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
            <button className="primary" type="submit" disabled={disabled}>保存为新版本并采用</button>
            <button type="button" disabled={disabled} onClick={cancel}>取消修改</button>
        </div>
    </form>;
}
