import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { lessonBlocks, projectionQuestion } from '../core/class-lesson';
import { scoreIssues, scoreLabel, scoreRates } from '../core/class-scores';
import { friendlyError } from '../core/errors';
import { MathText } from './MathText';

export function rateSummary(row: ClassRow, session: ClassSession) {
    if (scoreIssues(row.score, session).length) return ['成绩待核实'];
    const { wrong, notFull, loss } = scoreRates(row.score, session);
    const display = (name: string, rate: number) => `${name} ${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(rate)}%`;
    return [
        ...(wrong === undefined ? [] : [display(scoreLabel(session), wrong)]),
        ...(notFull === undefined || session.wrongBasis === 'not-full' ? [] : [display('未满分率', notFull)]),
        ...(loss === undefined ? [] : [display('平均失分率', loss)]),
    ];
}

export function ClassText({ text, subject }: { text: string; subject: ClassSession['subject'] }) {
    return subject === 'chemistry' ? <MathText text={text}/> : <>{text}</>;
}

export function ClassFigure({ src, index, region, selected }: {
    src: string; index: number; region?: PreparedVersion['region']; selected?: boolean;
}) {
    return <figure className="class-lesson-figure" data-evidence={selected ? 'true' : undefined}>
        <img src={src} alt={`原题图 ${index + 1}`}/>
        {region && <span aria-label="依据所在区域" role="img" className="class-lesson-region" style={{
            left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%`,
        }}/>}
    </figure>;
}

export function ClassProjection({ session, rows, className, close, saveTaught }: {
    session: ClassSession; rows: ClassRow[]; className?: string; close: () => void; saveTaught: (id: string) => Promise<void>;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [index, setIndex] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const row = rows[Math.min(index, rows.length - 1)];

    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => element?.close();
    }, []);
    async function mark(next: boolean) {
        setError('');
        setSaving(true);
        try {
            await saveTaught(row.id);
            if (next) setIndex(index + 1);
        } catch (failure) { setError(friendlyError(failure)); }
        finally { setSaving(false); }
    }

    function navigate(next: number) {
        if (saving || next < 0 || next >= rows.length) return;
        setError('');
        setIndex(next);
    }

    return <dialog className="class-lesson-dialog" ref={dialog} aria-label="班级课堂投影" onCancel={event => {
        event.preventDefault();
        if (!saving) close();
    }} onKeyDown={event => {
        if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            navigate(index + (event.key === 'ArrowLeft' ? -1 : 1));
        }
    }}>
        {row && <ProjectedQuestion key={row.id} row={row} session={session} className={className}
            tools={<><button type="button" disabled={saving} onClick={close}>结束投影</button>
                <label><span>跳转重点题</span><select value={index} onChange={event => navigate(Number(event.target.value))} disabled={saving}>
                    {rows.map((item, at) => <option key={item.id} value={at}>第 {item.number} 题</option>)}
                </select></label>
                <button type="button" onClick={() => {
                    const operation = document.fullscreenElement ? document.exitFullscreen() : dialog.current?.requestFullscreen();
                    void operation?.catch(failure => setError(friendlyError(failure)));
                }}>切换全屏</button></>}/>}
        {error && <p className="error-text" role="alert">{error}</p>}
        <footer className="class-lesson-bar class-lesson-projection-footer">
            <button type="button" disabled={!index || saving} onClick={() => navigate(index - 1)}>上一题</button>
            <button type="button" disabled={index >= rows.length - 1 || saving} onClick={() => navigate(index + 1)}>下一题</button>
            {row && <><button type="button" disabled={row.taught || saving} onClick={() => void mark(false)}>{row.taught ? '已记录讲评' : '已讲'}</button>
                <button type="button" className="primary" disabled={row.taught || index >= rows.length - 1 || saving}
                    onClick={() => void mark(true)}>已讲，下一题</button></>}
        </footer>
    </dialog>;
}

function ProjectedQuestion({ row, session, className, tools }: {
    row: ClassRow; session: ClassSession; className?: string; tools: ReactNode;
}) {
    const [reveal, setReveal] = useState(false);
    const [data, setData] = useState(false);
    const content = useRef<HTMLDivElement>(null);
    const slide = projectionQuestion(row, reveal);
    const canReveal = !!projectionQuestion(row, true).evidence;
    const evidence = slide.evidence;
    const blocks = lessonBlocks(slide);
    const material = blocks.filter(block => block.id.startsWith('M'));
    const stem = blocks.filter(block => block.id.startsWith('S'));
    const rates = data ? rateSummary(row, session) : [];
    useEffect(() => {
        if (reveal) content.current?.querySelector('[data-evidence="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [reveal]);

    function blockText(block: typeof blocks[number]) {
        const quote = evidence?.block === block.id ? evidence.kind === 'rule' ? evidence.condition : evidence.text : undefined;
        const at = quote ? block.text.indexOf(quote) : -1;
        return <p key={block.id} data-evidence={at >= 0 ? 'true' : undefined}>{at >= 0 && quote
            ? <><ClassText text={block.text.slice(0, at)} subject={session.subject}/><mark><ClassText text={quote} subject={session.subject}/></mark>
                <ClassText text={block.text.slice(at + quote.length)} subject={session.subject}/></>
            : <ClassText text={block.text} subject={session.subject}/>}</p>;
    }

    return <>
        <header className="class-lesson-bar class-lesson-projection-header">
            {tools}
            {canReveal && <button type="button" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>{reveal ? '隐藏依据' : '显示依据'}</button>}
            <button type="button" aria-pressed={data} onClick={() => setData(!data)}>{data ? '隐藏本班数据' : '展示本班数据'}</button>
        </header>
        {data && <aside className="class-lesson-data">
            {[className, session.title, session.date, `第 ${row.number} 题`, rates.join(' · ') || '未统计'].filter(Boolean).join(' · ')}
        </aside>}
        <div ref={content} className="class-lesson-slide" data-material={material.length || slide.images.length ? 'true' : undefined}>
            {(material.length > 0 || slide.images.length > 0) && <section aria-label="共用材料与原题图" className="class-lesson-slide-material">
                {material.map(blockText)}
                {slide.images.map((src, index) => <ClassFigure key={index} src={src} index={index}
                    selected={evidence?.kind === 'image' && evidence.imageIndex === index}
                    region={evidence?.kind === 'image' && evidence.imageIndex === index ? evidence.region : undefined}/>)}
            </section>}
            <section aria-label="原题与追问" className="class-lesson-slide-question">
                <h2>第 {slide.number} 题</h2>
                {stem.map(blockText)}
                {slide.question && <div className="class-lesson-ask"><span>追问</span><p><ClassText text={slide.question} subject={session.subject}/></p></div>}
                {evidence && evidence.kind !== 'quote' && <div className="class-lesson-ask" aria-live="polite">
                    <span>{evidence.kind === 'rule' ? '用到的规律' : '图表依据'}</span>
                    <p><ClassText text={evidence.text} subject={session.subject}/></p>
                </div>}
            </section>
        </div>
    </>;
}
