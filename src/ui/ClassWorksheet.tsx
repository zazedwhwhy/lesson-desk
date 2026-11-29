import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAnswerSpacePx } from '../core/class-answer-space';
import type { ClassSession, ClassWorksheetRecord } from '../core/class-book';
import { classWorksheetLabel, classWorksheetQuestion, classWorksheetQuestionLabel, studentWorksheetEntries } from '../core/class-worksheet';
import { MathText } from './MathText';

type Props = {
  session: ClassSession;
  sheet: ClassWorksheetRecord;
  confirmed: boolean;
  busy: boolean;
  saved: boolean;
  onConfirm: (checked: boolean) => void;
  onExport: (format: 'pdf' | 'pptx') => void;
  onBack: () => void;
  onRecord: () => void;
  history: ReactNode;
};

export function ClassWorksheet({ session, sheet, confirmed, busy, saved, onConfirm, onExport, onBack, onRecord, history }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const viewport = useRef<HTMLElement>(null);
  const questions = useRef(new Map<string, HTMLElement>());
  const [active, setActive] = useState(sheet.items[0].rowId);
  const entries = useMemo(() => studentWorksheetEntries(session, sheet.items, sheet.shortNumber), [session, sheet]);
  const title = classWorksheetLabel(sheet.shortNumber);
  useEffect(() => { heading.current?.focus(); }, []);

  function locate(rowId: string) {
    setActive(rowId);
    const target = questions.current.get(rowId);
    const panel = viewport.current;
    if (target && panel) {
      panel.scrollTo({ top: panel.scrollTop + target.getBoundingClientRect().top - panel.getBoundingClientRect().top });
    }
  }

  return <>
    <header className="class-retest-toolbar">
      <button type="button" onClick={onBack} disabled={busy}>返回本场题单</button>
      <h3 ref={heading} tabIndex={-1}>{title}</h3>
      <div className="class-retest-actions">
        {saved && <button type="button" onClick={onRecord} disabled={busy}>录入结果</button>}
        <button type="button" disabled={!confirmed || busy} onClick={() => onExport('pptx')}>导出 PPT</button>
        <button type="button" className="class-retest-primary" disabled={!confirmed || busy} onClick={() => onExport('pdf')}>导出 PDF</button>
      </div>
    </header>
    <div className="class-worksheet-spread">
      <nav className="class-worksheet-directory" aria-label="题单目录">
        <h4>题单目录</h4>
        <ol>
          {sheet.items.map(item => (
            <li key={item.rowId}>
              <button type="button" aria-current={active === item.rowId ? 'location' : undefined} onClick={() => locate(item.rowId)}>
                {classWorksheetQuestionLabel(classWorksheetQuestion(session, item))}
              </button>
            </li>
          ))}
        </ol>
        {!saved && <label className="class-retest-check">
          <input type="checkbox" checked={confirmed} disabled={busy} onChange={event => onConfirm(event.target.checked)}/>
          已核对学生题面、材料和配图
        </label>}
      </nav>
      <section ref={viewport} className="class-worksheet-student" aria-label="学生讲义" tabIndex={0}>
        <h4>{title}</h4>
        {entries.map((entry, index) => {
          const rowId = sheet.items[index].rowId;
          const body = (text: string) => entry.subject === 'chemistry' ? <MathText text={text}/> : text;
          return <article key={rowId} ref={node => {
            if (node) questions.current.set(rowId, node);
            else questions.current.delete(rowId);
          }}>
            <h5>{entry.title}</h5>
            {entry.material && <p>{body(entry.material)}</p>}
            {entry.images.map((src, index) => <img key={index} src={src} alt={entry.title + '题图 ' + (index + 1)}/>)}
            <p>{body(entry.studentText)}</p>
            <div className="class-worksheet-answer-space" style={{ minHeight: getAnswerSpacePx('auto', entry.studentText) }}>作答区</div>
          </article>;
        })}
      </section>
    </div>
    {history}
  </>;
}
