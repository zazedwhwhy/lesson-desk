import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react';
import { ZodError } from 'zod';
import { schoolTerm, type ClassBook, type ClassRow, type ClassSession, type ClassWorksheetRecord } from '../core/class-book';
import {
  classMetricLabels, classQuestionSnapshot, classRetestMetrics, classTopicTaughtBeforeRetest,
  completeRetestSchedules, createClassRetest, questionFigures, retestTopic,
  type ClassMetric, type ClassRetest as RetestRecord, type RetestQuestion, type RetestScore,
} from '../core/class-history';
import { lessonBlocks } from '../core/class-lesson';
import { pickLeastPracticed } from '../core/class-question-pick';
import { duplicateQuestionSimilarity } from '../core/class-question-similarity';
import { scoreRates } from '../core/class-scores';
import {
  classWorksheetLabel, classWorksheetQuestion, classWorksheetQuestionLabel, classWorksheetSelectionKey,
  nextClassWorksheetNumber, resolveWorksheetQuestion, studentWorksheetEntries,
} from '../core/class-worksheet';
import { localDay } from '../core/notebook';
import { invoke } from './api';
import { ClassWorksheet } from './ClassWorksheet';
import { MathText } from './MathText';
import './class-retest.css';

type Props = {
  book: ClassBook;
  session: ClassSession;
  onSave: (next: ClassBook) => Promise<unknown>;
  onOpenSource?: (rowId: string) => void;
};

type View = { kind: 'list' } | { kind: 'preview'; sheet: ClassWorksheetRecord } | { kind: 'entry'; sheet?: ClassWorksheetRecord };
type Feedback = { error: boolean; text: string };

const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const formatRate = (rate: number) => percent.format(rate) + '%';

function errorText(error: unknown) {
  return error instanceof ZodError ? error.issues[0].message : error instanceof Error ? error.message : String(error);
}

function MetricList({ metrics }: { metrics: ClassMetric[] }) {
  return <span className="class-retest-metrics">{metrics.map(metric => <span key={metric.kind}>
    {classMetricLabels[metric.kind]} {formatRate(metric.rate)}
    {metric.count !== undefined && metric.participants !== undefined && '（' + metric.count + '/' + metric.participants + '）'}
    {metric.count === undefined && metric.participants !== undefined && '（' + metric.participants + ' 人参与）'}
  </span>)}</span>;
}

function QuestionDetail({ question }: { question: RetestQuestion }) {
  const quotation = question.evidenceKind === 'quote' ? question.evidence : question.evidenceKind === 'rule' ? question.condition : undefined;
  const evidenceBlock = question.warning ? undefined : question.evidenceBlock;
  return <div className="class-retest-question">
    {lessonBlocks(question).map(block => {
      const at = quotation && evidenceBlock === block.id ? block.text.indexOf(quotation) : -1;
      return <p key={block.id}>{at >= 0 && quotation ? <>
        <MathText text={block.text.slice(0, at)}/><mark><MathText text={quotation}/></mark>
        <MathText text={block.text.slice(at + quotation.length)}/>
      </> : <MathText text={block.text}/>}</p>;
    })}
    {questionFigures(question).map(({ src, index }) => {
      const region = question.evidenceKind === 'image' && index === question.imageIndex && !question.warning ? question.region : undefined;
      return <div className="class-retest-figure" key={index}>
        <img src={src} alt={'第 ' + question.number + ' 题题图 ' + (index + 1)}/>
        {region && <span className="class-retest-marker" aria-label="依据区域" role="img" style={{
          left: region.x * 100 + '%', top: region.y * 100 + '%', width: region.width * 100 + '%', height: region.height * 100 + '%',
        }}/>}
      </div>;
    })}
    {question.answer && <p>答案　<MathText text={question.answer}/></p>}
    {question.evidence && <p>{question.evidenceKind === 'rule' ? '用到的规律' : '依据'}　<MathText text={question.evidence}/></p>}
    {question.condition && <p>已知条件　<MathText text={question.condition}/></p>}
    {question.warning && <p>依据待核对　{question.warning}</p>}
    {!question.stem && !question.images.length && <p>题面待核实</p>}
  </div>;
}

function RetestRecords({ records }: { records: RetestRecord[] }) {
  return records.length ? records.map(retest => <details className="class-retest-record" key={retest.id}>
    <summary>{retest.date} · {retest.results.length} 题</summary>
    {retest.note && <p>教师备注　{retest.note}</p>}
    {retest.results.map(result => <details key={result.id}>
      <summary>{classWorksheetQuestionLabel(result.question)} · {retestTopic(result)} · <MetricList metrics={classRetestMetrics(result, retest)}/></summary>
      <QuestionDetail question={result.question}/>
    </details>)}
  </details>) : <p>尚未复测</p>;
}

function WorksheetHistory({ session, sheet, records, onOpenSource }: {
  session: ClassSession; sheet: ClassWorksheetRecord; records: RetestRecord[]; onOpenSource?: Props['onOpenSource'];
}) {
  return <details className="class-retest-history">
    <summary>历史记录（{records.length}）</summary>
    <RetestRecords records={records}/>
    <details className="class-retest-original">
      <summary>原卷成绩 · {session.title}</summary>
      {sheet.items.map(({ rowId }) => {
        const row = session.rows.find(row => row.id === rowId);
        if (!row) return null;
        const rates = scoreRates(row.score, session);
        const basis = session.wrongBasis ?? 'wrong';
        const ratesShown = [
          rates.wrong === undefined ? '' : classMetricLabels[basis] + ' ' + formatRate(rates.wrong),
          basis !== 'not-full' && rates.notFull !== undefined ? '未满分率 ' + formatRate(rates.notFull) : '',
          rates.loss === undefined ? '' : '平均失分率 ' + formatRate(rates.loss),
        ].filter(Boolean);
        return <details key={rowId}>
          <summary>第 {row.number} 题 · {ratesShown.join(' · ') || '未录入成绩'}</summary>
          <QuestionDetail question={classQuestionSnapshot(row, session.id)}/>
          {onOpenSource && <button type="button" onClick={() => onOpenSource(row.id)}>打开原卷题目</button>}
        </details>;
      })}
    </details>
  </details>;
}

function numeric(value: string, label: string, max = Infinity, integer = false, min = 0) {
  const cleaned = value.trim();
  if (!cleaned) return undefined;
  const numeral = cleaned.normalize('NFKC').trim();
  const plain = max === 100 && !integer ? numeral.replace(/%$/, '').trim() : numeral;
  const number = Number(plain);
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(plain) || !Number.isFinite(number) || (integer && !Number.isSafeInteger(number)) || number < min || number > max) {
    throw new RangeError(label + '格式或范围有误。');
  }
  return number;
}

function countRate(wrong: string, total: string, countLabel: string) {
  try {
    const count = numeric(wrong, countLabel, Infinity, true);
    if (count === undefined) return undefined;
    const denominator = numeric(total, '参与人数', Infinity, true, 1);
    if (denominator === undefined) return { text: '请填写参与人数', invalid: true };
    if (count > denominator) return { text: countLabel + '不能超过参与人数', invalid: true };
    return { text: formatRate(100 * count / denominator) + '（' + count + '/' + denominator + '）', invalid: false };
  } catch (error) {
    return { text: errorText(error), invalid: true };
  }
}

type DraftRow = {
  rowId: string; question: RetestQuestion; topic: string;
  wrongMode: 'count' | 'rate'; wrong: string; loss: string; participants: string;
  usesOwnParticipants: boolean; scheduledDue: string; completeSchedule: boolean;
};

function initialResults(session: ClassSession, items: ClassWorksheetRecord['items']): DraftRow[] {
  return items.map(item => {
    const due = session.rows.find(row => row.id === item.rowId)?.due ?? '';
    return {
      rowId: item.rowId, question: classWorksheetQuestion(session, item), topic: item.topic, wrongMode: 'count',
      wrong: '', loss: '', participants: '', usesOwnParticipants: false, scheduledDue: due, completeSchedule: Boolean(due),
    };
  });
}

type ActualQuestionChoice = { id: string; question: RetestQuestion; topic: string };
type ReplacementDraft = { choice: string; topic: string; confirmed: boolean; stem: string; material: string; answer: string };

function ReplacementEditor({ current, choices, onApply, onClose }: {
  current: DraftRow; choices: ActualQuestionChoice[];
  onApply: (question: RetestQuestion, topic: string) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState<ReplacementDraft>({ choice: 'keep', topic: current.topic, confirmed: false, stem: '', material: '', answer: '' });
  const choice = choices.find(option => option.id === draft.choice);
  const candidate = draft.choice === 'keep' ? current.question : choice?.question;
  const valid = draft.confirmed && draft.topic.trim() && (candidate || (draft.choice === 'manual' && draft.stem.trim()));
  function update(values: Partial<ReplacementDraft>) {
    setDraft(current => ({ ...current, ...values, confirmed: values.confirmed ?? false }));
  }
  function apply() {
    if (!valid) return;
    const question: RetestQuestion = candidate ?? {
      versionId: crypto.randomUUID(), kind: 'variant', number: current.question.number,
      sourceSessionId: current.question.sourceSessionId, stem: draft.stem.trim(), material: draft.material.trim(),
      answer: draft.answer.trim(), images: [], evidence: '', evidenceKind: '',
    };
    onApply(question, draft.topic.trim());
  }

  return <section className="class-retest-replacement" aria-label={'第 ' + current.question.number + ' 题更换实际用题'}>
    <div className="class-retest-fields">
      <label>实际用题<select value={draft.choice} onChange={event => {
        const id = event.target.value;
        const option = choices.find(item => item.id === id);
        update({ choice: id, topic: id === 'keep' ? current.topic : option?.topic ?? '' });
      }}>
        <option value="keep">保留当前实际用题</option>
        {choices.filter(option => option.question.versionId !== current.question.versionId).map(({ id, question }) =>
          <option value={id} key={id}>{classWorksheetQuestionLabel(question)}</option>)}
        <option value="manual">手工录入替换题</option>
      </select></label>
      <label>主要考点<input value={draft.topic} onChange={event => update({ topic: event.target.value })}/></label>
    </div>
    {candidate && <QuestionDetail question={candidate}/>}
    {draft.choice === 'manual' && <div className="class-retest-replacement-fields">
      <label>替换题题面<textarea value={draft.stem} onChange={event => update({ stem: event.target.value })}/></label>
      <label>共用材料<textarea value={draft.material} onChange={event => update({ material: event.target.value })}/></label>
      <label>答案<textarea value={draft.answer} onChange={event => update({ answer: event.target.value })}/></label>
    </div>}
    <div className="class-retest-actions">
      <label className="class-retest-check"><input type="checkbox" checked={draft.confirmed} onChange={event => update({ confirmed: event.target.checked })}/>已核对题面、版本和主要考点</label>
      <button type="button" disabled={!valid} onClick={apply}>确认用题与主要考点</button>
      <button type="button" onClick={onClose}>取消更换</button>
    </div>
  </section>;
}


function RetestForm({ session, book, sheet, items, onSave, onBack }: Omit<Props, 'onOpenSource'> & {
  sheet?: ClassWorksheetRecord; items: ClassWorksheetRecord['items']; onBack: (record?: RetestRecord) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState(() => initialResults(session, items));
  const [date, setDate] = useState(localDay);
  const [termOverride, setTermOverride] = useState<string | null>(null);
  const [participants, setParticipants] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [changingRowId, setChangingRowId] = useState('');
  const [error, setError] = useState('');
  const term = termOverride ?? (!date ? '' : schoolTerm(date) === schoolTerm(session.date) ? session.term : schoolTerm(date));
  const className = book.classes.find(item => item.id === session.classId)?.name;
  const wrongLabel = classMetricLabels[session.wrongBasis ?? 'wrong'];
  const countLabel = session.wrongBasis === 'not-full' ? '未满分人数' : '错误人数';
  useEffect(() => { heading.current?.focus(); }, []);
  const replaceChoices = changingRowId ? session.rows.flatMap(row => [
    { id: 'original:' + row.id, topic: row.topic, question: classQuestionSnapshot(row, session.id) },
    ...row.versions.filter(version => version.kind === 'variant' && version.reviewed).map(version => ({
      id: 'variant:' + row.id + ':' + version.id, topic: row.topic, question: classQuestionSnapshot(row, session.id, version),
    })),
  ]) : [];

  function editRow(rowId: string, patch: Partial<DraftRow>) {
    setDirty(true);
    setDraft(current => current.map(item => item.rowId === rowId ? { ...item, ...patch } : item));
  }

  function pasteRates(event: ClipboardEvent<HTMLInputElement>, rowId: string) {
    const text = event.clipboardData.getData('text').trim();
    if (!/[\r\n]/u.test(text)) return;
    event.preventDefault();
    const values = text.split(/\r?\n/u).map(value => value.trim());
    const start = draft.findIndex(item => item.rowId === rowId);
    try {
      if (values.length > draft.length - start) throw new Error('粘贴的百分比多于当前题往后的剩余题数。');
      for (const [index, value] of values.entries()) numeric(value, '第 ' + (index + 1) + ' 行百分比', 100);
      setDraft(current => current.map((item, i) => i >= start && i < start + values.length
        ? { ...item, wrongMode: 'rate', wrong: values[i - start] } : item));
      setDirty(true);
      setError('');
    } catch (error) {
      setError(errorText(error));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || changingRowId) return;
    setBusy(true);
    setError('');
    try {
      const id = crypto.randomUUID();
      const results = draft.map(item => {
        const label = '第 ' + item.question.number + ' 题';
        const topic = item.topic.trim();
        if (!topic) throw new Error('请确认' + label + '实际用题的主要考点。');
        const ownParticipants = item.usesOwnParticipants ? numeric(item.participants, label + '参与人数', Infinity, true, 1) : undefined;
        if (item.usesOwnParticipants && ownParticipants === undefined) throw new Error('请填写' + label + '实际参与人数。');
        const score: RetestScore = {
          participants: ownParticipants,
          lossRate: numeric(item.loss, label + '平均失分率', 100),
          ...(item.wrongMode === 'count' ? { wrongCount: numeric(item.wrong, label + countLabel, Infinity, true) }
            : { wrongRate: numeric(item.wrong, label + wrongLabel, 100) }),
        };
        return { rowId: item.rowId, topic, question: item.question, score, taught: classTopicTaughtBeforeRetest(book, session, topic, date) };
      });
      const record = createClassRetest(session, {
        id, date, term, note: note.trim(), worksheetId: sheet?.id,
        participants: numeric(participants, '共同参与人数', Infinity, true, 1), results,
      });
      const selectedDue = new Map(draft.filter(item => item.completeSchedule).map(item => [item.rowId, item.scheduledDue]));
      const sessions = book.sessions.map(item => completeRetestSchedules(item, record, selectedDue));
      await onSave({ ...book, sessions, retests: [...book.retests, record] });
      onBack(record);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <form className="class-retest-form" aria-label="录入复测结果" onSubmit={submit}
    data-class-busy={busy || undefined} data-class-dirty={dirty || Boolean(changingRowId) || undefined}>
    <header className="class-retest-toolbar">
      <button type="button" disabled={busy} onClick={() => {
        if ((dirty || changingRowId) && !window.confirm('放弃尚未保存的复测结果？')) return;
        onBack();
      }}>{sheet ? '返回题单' : '返回本场题单'}</button>
      <h3 ref={heading} tabIndex={-1}>录入结果</h3>
      <span>{className}{sheet && ' · ' + classWorksheetLabel(sheet.shortNumber)}</span>
    </header>
    {error && <p role="alert">{error}</p>}
    <fieldset disabled={busy}>
      <div className="class-retest-fields">
        <label>实测日期<input type="date" required min={session.date} value={date} onChange={event => { setDate(event.target.value); setDirty(true); }}/></label>
        <label>共同参与人数<input className="class-retest-number" inputMode="numeric" value={participants} onChange={event => { setParticipants(event.target.value); setDirty(true); }}/></label>
      </div>
      {draft.map(item => {
        const row = session.rows.find(row => row.id === item.rowId);
        const rate = item.wrongMode === 'count' ? countRate(item.wrong, item.usesOwnParticipants ? item.participants : participants, countLabel) : undefined;
        return <section className="class-retest-draft-row" key={item.rowId} aria-label={'第 ' + (row?.number ?? item.question.number) + ' 题复测成绩'}>
          <div className="class-retest-score-row">
            <details>
              <summary>{classWorksheetQuestionLabel(item.question)}</summary>
              <QuestionDetail question={item.question}/>
            </details>
            <label>{item.wrongMode === 'count' ? countLabel : wrongLabel + '（%）'}<input className="class-retest-number" data-retest-score
              inputMode={item.wrongMode === 'count' ? 'numeric' : 'decimal'} value={item.wrong}
              onChange={event => editRow(item.rowId, { wrong: event.target.value })}
              onPaste={item.wrongMode === 'rate' ? event => pasteRates(event, item.rowId) : undefined}
              onKeyDown={event => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                const inputs = [...(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('[data-retest-score]') ?? [])];
                inputs[inputs.indexOf(event.currentTarget) + 1]?.focus();
              }}/></label>
            <output aria-label={wrongLabel} data-invalid={rate?.invalid || undefined}>{rate?.text}</output>
          </div>
          <div className="class-retest-actions">
            <span>{item.topic || '待核对考点'}</span>
            <button type="button" onClick={() => setChangingRowId(item.rowId)} disabled={Boolean(changingRowId)}>更换实际用题</button>
            {item.usesOwnParticipants ? <>
              <label>本题参与人数<input className="class-retest-number" inputMode="numeric" value={item.participants} onChange={event => editRow(item.rowId, { participants: event.target.value })}/></label>
              <button type="button" onClick={() => editRow(item.rowId, { usesOwnParticipants: false, participants: '' })}>使用共同人数</button>
            </> : <button type="button" onClick={() => editRow(item.rowId, { usesOwnParticipants: true })}>调整本题参与人数</button>}
            {item.scheduledDue && item.scheduledDue === row?.due && item.topic === row.topic && <label className="class-retest-check">
              <input type="checkbox" checked={item.completeSchedule} onChange={event => editRow(item.rowId, { completeSchedule: event.target.checked })}/>
              完成 {item.scheduledDue} 的复测安排
            </label>}
          </div>
          {changingRowId === item.rowId && <ReplacementEditor choices={replaceChoices} current={item}
            onApply={(question, topic) => { editRow(item.rowId, { question, topic }); setChangingRowId(''); }}
            onClose={() => setChangingRowId('')}/>}
          <details>
            <summary>其他成绩</summary>
            <div className="class-retest-fields">
              <label>录入方式<select value={item.wrongMode} onChange={event => editRow(item.rowId, { wrongMode: event.target.value === 'rate' ? 'rate' : 'count', wrong: '' })}>
                <option value="count">{countLabel}</option><option value="rate">{wrongLabel}（%）</option>
              </select></label>
              <label>平均失分率（%）<input className="class-retest-number" inputMode="decimal" value={item.loss} onChange={event => editRow(item.rowId, { loss: event.target.value })}/></label>
            </div>
          </details>
        </section>;
      })}
      <details>
        <summary>学期与教师备注</summary>
        <div className="class-retest-fields">
          <label>学期<input value={term} onChange={event => { setTermOverride(event.target.value); setDirty(true); }}/></label>
          <label>教师备注<textarea value={note} onChange={event => { setNote(event.target.value); setDirty(true); }}/></label>
        </div>
      </details>
      <button type="submit" className="class-retest-primary" disabled={Boolean(changingRowId)}>保存 {draft.length} 题复测结果</button>
    </fieldset>
  </form>;
}


type ListProps = Pick<Props, 'book' | 'session'> & {
  retests: RetestRecord[]; selected: string[]; setSelected: (ids: string[]) => void; focusSheetId: string;
  busy: boolean; onSaveFeedback: (next: ClassBook, success: string) => Promise<boolean>;
  onPreview: (sheet?: ClassWorksheetRecord) => void; onRecord: (sheet?: ClassWorksheetRecord) => void;
};

function RetestList({ book, session, retests, selected, setSelected, focusSheetId, busy, onSaveFeedback, onPreview, onRecord }: ListProps) {
  const [filter, setFilter] = useState<'all' | 'due' | 'taught'>('all');
  const [due, setDue] = useState('');
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState('3');
  const [matches, setMatches] = useState<string[]>();
  const [feedback, setFeedback] = useState('');
  const returnedSheet = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!focusSheetId) return;
    returnedSheet.current?.scrollIntoView({ block: 'nearest' });
    returnedSheet.current?.focus({ preventScroll: true });
  }, [focusSheetId]);

  const today = localDay();
  const isPending = (row: ClassRow) => Boolean(row.due && row.due <= today);
  const lastByRow = new Map<string, string>();
  for (const retest of retests) {
    for (const result of retest.results) {
      if (!lastByRow.has(result.rowId)) lastByRow.set(result.rowId, retest.date);
    }
  }
  const visible = session.rows.filter(row => filter === 'all' || (filter === 'due' ? isPending(row) : row.taught && !lastByRow.has(row.id)));
  const topics = [...new Set(session.rows.map(row => row.topic).filter(Boolean))];
  const sheets = [...session.worksheets ?? []].sort((a, b) => (b.shortNumber ?? 0) - (a.shortNumber ?? 0));
  const standalone = retests.filter(retest => !retest.worksheetId);
  const className = book.classes.find(item => item.id === session.classId)?.name;

  async function schedule() {
    if (!due || !selected.length) return;
    if (due < session.date) {
      setFeedback('复测安排不能早于原考试日期。');
      return;
    }
    setFeedback('');
    const topics = new Set(session.rows.filter(row => selected.includes(row.id)).map(row => row.topic).filter(Boolean));
    const rows = session.rows.map(row => selected.includes(row.id) || topics.has(row.topic) ? { ...row, due } : row);
    if (await onSaveFeedback({ ...book, sessions: book.sessions.map(item => item.id === session.id ? { ...session, rows } : item) }, '已保存复测安排。')) setDue('');
  }

  function pick() {
    try {
      const amount = numeric(count, '题量', Infinity, true, 1);
      if (amount === undefined) throw new Error('请填写正整数题量。');
      const prior = book.sessions.filter(item => item.classId === session.classId && item.paperId === session.paperId);
      const candidates = session.rows.filter(row => row.topic === topic).map(row => {
        let practiceCount = 0;
        let inExam = false;
        for (const exam of prior) {
          const original = exam.rows.find(item => item.sourceId === row.sourceId && item.number === row.number);
          if (!original) continue;
          for (const retest of book.retests.filter(item => item.sessionId === exam.id)) {
            practiceCount += retest.results.filter(result => result.rowId === original.id).length;
          }
          if (exam.worksheets?.some(sheet => sheet.items.some(item => item.rowId === original.id))) inExam = true;
        }
        return { id: row.id, practiceCount, inExam };
      });
      setSelected(pickLeastPracticed(candidates, amount).map(row => row.id));
      setFeedback('');
    } catch (error) {
      setFeedback(errorText(error));
    }
  }

  function compare() {
    const found = new Set<string>();
    const other = book.sessions.filter(item => item.classId === session.classId && item.subject === session.subject && item.paperId !== session.paperId);
    for (const row of session.rows.filter(row => selected.includes(row.id))) {
      for (const exam of other) {
        for (const candidate of exam.rows) {
          if (duplicateQuestionSimilarity(row.stem, candidate.stem) !== null) found.add(exam.title + ' · 第 ' + candidate.number + ' 题：' + candidate.stem);
        }
      }
    }
    setMatches([...found]);
  }

  return <div className="class-retest-list-view" data-class-dirty={Boolean(due && selected.length) || undefined}>
    <header className="class-retest-toolbar">
      <h3>本场题单</h3>
      <span>{className} · {session.title}</span>
    </header>
    {feedback && <p role="alert">{feedback}</p>}
    {sheets.length ? <ul className="class-retest-saved-list">
      {sheets.map(sheet => <li key={sheet.id} tabIndex={-1} data-sheet-number={sheet.shortNumber}
        ref={sheet.id === focusSheetId ? returnedSheet : undefined}>
        <div>
          <strong>{classWorksheetLabel(sheet.shortNumber)}</strong>
          <small>第 {sheet.items.map(item => item.question?.number ?? session.rows.find(row => row.id === item.rowId)?.number).join('、')} 题</small>
        </div>
        <div className="class-retest-actions">
          <button type="button" onClick={() => onPreview(sheet)}>查看题单</button>
          <button type="button" onClick={() => onRecord(sheet)}>录入结果</button>
        </div>
      </li>)}
    </ul> : <p>尚无已核对题单。</p>}
    {standalone.length > 0 && <details className="class-retest-history"><summary>历史记录 · 独立复测与旧记录（{standalone.length}）</summary><RetestRecords records={standalone}/></details>}
    <section aria-label="复测选题">
      <header className="class-retest-toolbar">
        <h3>选题</h3>
        <div className="class-retest-actions">
          <button type="button" disabled={busy || !selected.length} onClick={() => onRecord()}>直接录入实测</button>
          <button type="button" className="class-retest-primary" disabled={busy || !selected.length} onClick={() => onPreview()}>核对学生题单{selected.length ? '（' + selected.length + ' 题）' : ''}</button>
        </div>
      </header>
      <div className="class-retest-fields">
        <label>题单范围<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">全部题目</option><option value="due">到期待复测</option><option value="taught">已讲、尚无复测记录</option>
        </select></label>
        <label>安排复测日期<input type="date" min={session.date} value={due} onChange={event => setDue(event.target.value)}/></label>
        <button type="button" onClick={() => void schedule()} disabled={busy || !due || !selected.length}>安排所选考点</button>
      </div>
      <ul className="class-retest-question-list">{visible.map(row => <li key={row.id}>
        <label className="class-retest-check"><input type="checkbox" checked={selected.includes(row.id)} disabled={busy}
          onChange={() => setSelected(selected.includes(row.id) ? selected.filter(id => id !== row.id) : [...selected, row.id])}/>
          第 {row.number} 题 · {row.topic || '待定考点'}
        </label>
        <span>{[
          row.variantId ? '已采用变式' : '原题',
          row.taught ? '已讲' : '',
          row.due ? row.due + (isPending(row) ? ' 待复测' : ' 安排复测') : '',
          lastByRow.has(row.id) ? '最近实测 ' + lastByRow.get(row.id) : '尚未复测',
        ].filter(Boolean).join(' · ')}</span>
      </li>)}</ul>
      {!visible.length && <p>这个范围没有题目。</p>}
      <details>
        <summary>按考点选题与查重</summary>
        <div className="class-retest-fields">
          <label>考点<select value={topic} onChange={event => setTopic(event.target.value)}><option value="">选择主要考点</option>
            {topics.map(name => <option key={name}>{name}</option>)}
          </select></label>
          <label>题量<input type="number" min={1} value={count} onChange={event => setCount(event.target.value)}/></label>
          <button type="button" disabled={!topic || busy} onClick={pick}>优先选本班练得少的题</button>
          <button type="button" disabled={!selected.length} onClick={compare}>查找其他试卷的相似题</button>
        </div>
        {matches && (matches.length ? <ul>{matches.map(match => <li key={match}>{match}</li>)}</ul> : <p>其他试卷中未找到相似题。</p>)}
      </details>
    </section>
  </div>;
}


export function ClassRetest({ book, session, onSave, onOpenSource }: Props) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [focusSheetId, setFocusSheetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const retests = book.retests.filter(retest => retest.sessionId === session.id).sort((a, b) => b.date.localeCompare(a.date));
  const items = session.rows.filter(row => selected.includes(row.id)).map(row => ({ rowId: row.id, versionId: row.variantId, topic: row.topic }));
  const viewSheet = view.kind === 'list' ? undefined : view.sheet;
  const savedSheet = viewSheet && session.worksheets?.find(sheet => sheet.id === viewSheet.id);
  const activeSheet = savedSheet ?? viewSheet;

  async function save(next: ClassBook, success: string) {
    setBusy(true);
    setFeedback(undefined);
    try {
      await onSave(next);
      setFeedback({ error: false, text: success });
      return true;
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function openPreview(sheet?: ClassWorksheetRecord) {
    setFeedback(undefined);
    try {
      const key = classWorksheetSelectionKey(items);
      const existing = sheet ?? session.worksheets?.find(candidate => classWorksheetSelectionKey(candidate.items) === key);
      const preview = existing ?? {
        id: crypto.randomUUID(), createdAt: new Date().toISOString(), shortNumber: nextClassWorksheetNumber(book),
        items: items.map(item => ({ ...item, question: resolveWorksheetQuestion(session, item) })),
      };
      studentWorksheetEntries(session, preview.items, preview.shortNumber);
      setConfirmed(Boolean(existing));
      setView({ kind: 'preview', sheet: preview });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    }
  }

  async function output(format: 'pdf' | 'pptx') {
    if (!activeSheet || !confirmed || busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      if (!savedSheet) {
        const worksheets = [...session.worksheets ?? [], activeSheet];
        await onSave({ ...book, sessions: book.sessions.map(item => item.id === session.id ? { ...session, worksheets } : item) });
      }
      const result = await invoke('class-worksheet', session.id, activeSheet.id, format);
      if (typeof result === 'number' && result > 0) {
        setFeedback({ error: false, text: '已导出 ' + classWorksheetLabel(activeSheet.shortNumber) + '（' + (format === 'pptx' ? 'PPT' : 'PDF') + '）。' });
      }
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  function startRetest(sheet?: ClassWorksheetRecord) {
    setFeedback(undefined);
    try {
      const chosen = sheet?.items ?? items;
      if (!chosen.length) return;
      for (const item of chosen) classWorksheetQuestion(session, item);
      setView({ kind: 'entry', sheet });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    }
  }

  function returnToList() {
    setFocusSheetId(savedSheet?.id ?? '');
    setView({ kind: 'list' });
    setFeedback(undefined);
  }

  function finishEntry(record?: RetestRecord) {
    if (record) {
      setFeedback({ error: false, text: '已保存 ' + record.results.length + ' 条实测成绩。' });
      setSelected([]);
    }
    if (savedSheet) {
      setConfirmed(true);
      setView({ kind: 'preview', sheet: savedSheet });
    } else {
      setView({ kind: 'list' });
    }
  }

  return <section className="class-retest" aria-label="班级复测" data-class-busy={busy || undefined}>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {view.kind === 'list' ? <RetestList book={book} session={session} retests={retests}
      selected={selected} setSelected={setSelected} focusSheetId={focusSheetId} busy={busy}
      onSaveFeedback={save} onPreview={openPreview} onRecord={startRetest}/>
      : view.kind === 'entry' ? <RetestForm book={book} session={session} onSave={onSave} sheet={activeSheet} items={activeSheet?.items ?? items} onBack={finishEntry}/>
        : activeSheet && <ClassWorksheet session={session} sheet={activeSheet} saved={Boolean(savedSheet)} confirmed={confirmed}
          busy={busy} onConfirm={setConfirmed} onExport={format => void output(format)} onBack={returnToList}
          onRecord={() => startRetest(savedSheet)} history={savedSheet && <WorksheetHistory session={session} sheet={savedSheet}
            records={retests.filter(retest => retest.worksheetId === savedSheet.id)} onOpenSource={onOpenSource}/>}/>}
  </section>;
}
