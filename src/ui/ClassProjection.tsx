import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ClassRow, ClassSession, PreparedVersion } from '../core/class-book';
import { lessonBlocks, projectionQuestion, type LessonSource } from '../core/class-lesson';
import { scoreIssues, scoreLabel, scoreRates } from '../core/class-scores';
import { friendlyError } from '../core/errors';
import { MathText } from './MathText';

type ReadingEvidence = NonNullable<ReturnType<typeof projectionQuestion>['evidence']>;

export function rateSummary(row: ClassRow, session: ClassSession) {
    if (scoreIssues(row.score, session).length) return ['成绩待核实'];
    const { wrong, notFull, loss } = scoreRates(row.score, session);
    const display = (name: string, rate: number) => name + ' ' + new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(rate) + '%';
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
        <img src={src} alt={'原题图 ' + (index + 1)}/>
        {region && <span aria-label="依据所在区域" role="img" className="class-lesson-region" style={{
            left: region.x * 100 + '%', top: region.y * 100 + '%', width: region.width * 100 + '%', height: region.height * 100 + '%',
        }}/>}
    </figure>;
}

function EvidenceQuote({ quote, phrases, subject }: { quote: string; phrases?: string[]; subject: ClassSession['subject'] }) {
    const spans = [...new Set(phrases)].filter(Boolean).map(text => ({ text, at: quote.indexOf(text) }))
        .filter(item => item.at >= 0).sort((a, b) => a.at - b.at || b.text.length - a.text.length);
    const parts: ReactNode[] = [];
    let cursor = 0;
    for (const { text, at } of spans) {
        if (at < cursor) continue;
        parts.push(<ClassText key={'before-'+at} text={quote.slice(cursor, at)} subject={subject}/>,
            <strong key={at}><ClassText text={text} subject={subject}/></strong>);
        cursor = at + text.length;
    }
    return <mark>{parts}<ClassText text={quote.slice(cursor)} subject={subject}/></mark>;
}

export function ClassReadingBlocks({ source, subject, part, evidence, counterpart }: {
    source: LessonSource; subject: ClassSession['subject']; part: 'M' | 'S'; evidence?: ReadingEvidence; counterpart?: string[];
}) {
    return lessonBlocks(source).filter(block => block.id.startsWith(part)).map(block => {
        const quote = evidence?.block === block.id ? evidence.kind === 'rule' ? evidence.condition : evidence.text : undefined;
        const at = quote ? block.text.indexOf(quote) : -1;
        return <p key={block.id} className="class-lesson-source" data-evidence={at >= 0 || undefined}
            data-changed={counterpart && !counterpart.includes(block.text) || undefined}>
            {at >= 0 && quote
                ? <><ClassText text={block.text.slice(0, at)} subject={subject}/><EvidenceQuote quote={quote} phrases={evidence?.phrases} subject={subject}/>
                    <ClassText text={block.text.slice(at + quote.length)} subject={subject}/></>
                : <ClassText text={block.text} subject={subject}/>}
        </p>;
    });
}

export function ClassReadingFigures({ images, indices, evidence }: { images: string[]; indices?: number[]; evidence?: ReadingEvidence }) {
    return (indices ?? images.map((_, index) => index)).map(index => {
        const selected = evidence?.kind === 'image' && evidence.imageIndex === index;
        const src = images[index];
        return src && <ClassFigure key={index} src={src} index={index} selected={selected} region={selected ? evidence.region : undefined}/>;
    });
}

export function ClassProjection({ session, rows, initialId, className, close, saveTaught }: {
    session: ClassSession; rows: ClassRow[]; initialId?: string; className?: string; close: () => void; saveTaught: (id: string) => Promise<void>;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [index, setIndex] = useState(() => Math.max(0, rows.findIndex(row => row.id === initialId)));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const row = rows[index];

    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => {
            if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(console.error);
            element?.close();
        };
    }, []);

    async function mark(next: boolean) {
        if (!row || row.taught || saving) return;
        setError('');
        setSaving(true);
        try {
            await saveTaught(row.id);
            if (next && index < rows.length - 1) setIndex(index + 1);
        } catch (failure) { setError(friendlyError(failure)); }
        finally { setSaving(false); }
    }

    function navigate(next: number) {
        if (saving || next < 0 || next >= rows.length) return;
        setError('');
        setIndex(next);
    }

    return <dialog className="class-lesson-dialog" ref={dialog} aria-label="班级课堂投屏" onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        if (!saving) close();
    }} onKeyDown={event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            return;
        }
        if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)) return;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            navigate(index + (event.key === 'ArrowLeft' ? -1 : 1));
        }
    }}>
        {row && <ProjectedQuestion key={row.id} row={row} session={session} className={className}
            tools={<><button type="button" disabled={saving} onClick={close}>结束投屏</button>
                <label><span>跳转重点题</span><select value={index} onChange={event => navigate(Number(event.target.value))} disabled={saving}>
                    {rows.map((item, at) => <option key={item.id} value={at}>第 {item.number} 题</option>)}
                </select></label>
                <button type="button" onClick={() => {
                    const operation = document.fullscreenElement ? document.exitFullscreen() : dialog.current?.requestFullscreen();
                    void operation?.catch(failure => setError(friendlyError(failure)));
                }}>切换全屏</button></>}/>}
        {error && <p className="error-text class-lesson-projection-error" role="alert">{error}</p>}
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
    const hasMaterial = !!(slide.material.trim() || slide.images.length);
    const rates = rateSummary(row, session);
    const cohortText = [className, session.title, ...(rates.length > 0 ? ['本题' + rates.join(' · ')] : ['未统计'])].filter(Boolean).join(' · ');
    useEffect(() => {
        if (reveal) content.current?.querySelector('[data-evidence="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [reveal]);

    return <>
        <header className="class-lesson-bar class-lesson-projection-header">
            {tools}
            {canReveal && <button type="button" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>{reveal ? '隐藏依据' : '显示依据'}</button>}
            <button type="button" aria-pressed={data} onClick={() => setData(!data)}>{data ? '隐藏本班数据' : '展示本班数据'}</button>
        </header>
        <div ref={content} className="class-lesson-slide class-lesson-spread" data-material={hasMaterial || undefined} data-spread={hasMaterial || undefined}>
            {hasMaterial && <article aria-label="共用材料与原题图" className="class-lesson-page class-lesson-slide-material" tabIndex={0}>
                <ClassReadingBlocks source={slide} subject={session.subject} part="M" evidence={slide.evidence}/>
                <ClassReadingFigures images={slide.images} evidence={slide.evidence}/>
            </article>}
            <article aria-label="原题与追问" className="class-lesson-page class-lesson-slide-question" tabIndex={0}>
                <h2 className="class-lesson-page-title">第 {slide.number} 题</h2>
                {data && <p className="class-lesson-data">{cohortText}</p>}
                <ClassReadingBlocks source={slide} subject={session.subject} part="S" evidence={slide.evidence}/>
                {slide.question && <div className="class-lesson-ask"><span>追问</span><p><ClassText text={slide.question} subject={session.subject}/></p></div>}
                {slide.evidence && slide.evidence.kind !== 'quote' && <div className="class-lesson-ask" aria-live="polite">
                    <span>{slide.evidence.kind === 'rule' ? '用到的规律' : '图表依据'}</span>
                    <p><ClassText text={slide.evidence.text} subject={session.subject}/></p>
                </div>}
            </article>
        </div>
    </>;
}
