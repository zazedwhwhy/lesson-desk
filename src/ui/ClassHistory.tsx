import React, { useState, type ClipboardEvent, type FormEvent } from 'react';
import { ZodError } from 'zod';
import { schoolTerm, type ClassBook, type ClassRow, type ClassSession, type ClassWorksheetRecord } from '../core/class-book';
import {
  classMetricLabels, classQuestionSnapshot, classRetestMetrics, classTermHistory, classTopicTaughtBeforeRetest,
  completeRetestSchedules, createClassRetest, retestTopic, questionFigures,
  type ClassMetric, type RetestQuestion, type RetestScore,
} from '../core/class-history';
import { hasMeasuredScore } from '../core/class-scores';
import { topicChoices } from '../core/class-topics';
import { lessonBlocks } from '../core/class-lesson';
import { localDay } from '../core/notebook';
import { MathText } from './MathText';
import './class-history.css';
import { ClassWorksheet } from './ClassWorksheet';

type Props = { book: ClassBook; session: ClassSession; mode: 'retest' | 'term'; onSave: (next: ClassBook) => Promise<void> };
const subjects = { english: '英语', chinese: '语文', chemistry: '化学' };
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const formatRate = (rate: number) => `${percent.format(rate)}%`;

function MetricList({ metrics }: { metrics: ClassMetric[] }) {
  return <span className="class-history-metrics">{metrics.map(metric => <span key={metric.kind}>
    {classMetricLabels[metric.kind]} {formatRate(metric.rate)}
    {metric.count !== undefined && metric.participants !== undefined && `（${metric.count}/${metric.participants}）`}
    {metric.count === undefined && metric.participants !== undefined && `（${metric.participants} 人参与）`}
  </span>)}</span>;
}

function QuestionDetail({ question }: { question: RetestQuestion }) {
  const quotation = question.evidenceKind === 'quote' ? question.evidence : question.evidenceKind === 'rule' ? question.condition : undefined;
  const blocks = lessonBlocks(question);
  const evidenceBlock = question.warning ? undefined : question.evidenceBlock;
  function showBlock(block: typeof blocks[number]) {
    const at = quotation && evidenceBlock === block.id ? block.text.indexOf(quotation) : -1;
    return <p key={block.id}>{at >= 0 && quotation ? <>
      <MathText text={block.text.slice(0, at)}/><mark><MathText text={quotation}/></mark>
      <MathText text={block.text.slice(at + quotation.length)}/>
    </> : <MathText text={block.text}/>}</p>;
  }
  return <div className="class-history-question">
    {blocks.map(showBlock)}
    {questionFigures(question).map(({src:source,index}) => {
      const region = question.evidenceKind === 'image' && index === question.imageIndex && !question.warning ? question.region : undefined;
      return <div className="class-history-image" key={index}>
        <img src={source} alt={`第 ${question.number} 题题图 ${index + 1}`}/>
        {region && <span className="class-history-image-marker" aria-label="依据区域" role="img" style={{
          left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%`,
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

type DraftRow = {
  choice: string;
  topic: string;
  topicConfirmed: boolean;
  wrongMode: 'count' | 'rate';
  wrong: string;
  loss: string;
  participants: string;
  replacementStem: string;
  replacementMaterial: string;
  replacementAnswer: string;
  scheduledDue: string;
  completeSchedule: boolean;
};

function initialDraftRow(row: ClassRow): DraftRow {
  const adopted = row.versions.find(version => version.id === row.variantId && version.kind === 'variant' && version.reviewed);
  return {
    choice: adopted ? `variant:${adopted.id}` : `original:${row.id}`, topic: row.topic, topicConfirmed: Boolean(row.topic),
    wrongMode: 'count', wrong: '', loss: '', participants: '', replacementStem: '', replacementMaterial: '', replacementAnswer: '',
    scheduledDue: row.due, completeSchedule: Boolean(row.due),
  };
}

function numeric(value: string, label: string, max = Infinity, integer = false, min = 0) {
  const cleaned = value.trim();
  if (!cleaned) return undefined;
  const numeral = cleaned.normalize('NFKC').trim();
  const plain = max === 100 && !integer ? numeral.replace(/%$/, '').trim() : numeral;
  const number = Number(plain);
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(plain) || !Number.isFinite(number) || (integer && !Number.isSafeInteger(number)) || number < min || number > max) {
    throw new RangeError(`${label}格式或范围有误。`);
  }
  return number;
}

function RetestHistory({ book, session, onSave }: Omit<Props, 'mode'>) {
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState<'all' | 'due' | 'taught'>('all');
  const [due, setDue] = useState('');
  const [draft, setDraft] = useState<Record<string, DraftRow> | null>(null);
  const [date, setDate] = useState(localDay);
  const [termOverride, setTermOverride] = useState<string | null>(null);
  const [participants, setParticipants] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const term = termOverride ?? (!date ? '' : schoolTerm(date) === schoolTerm(session.date) ? session.term : schoolTerm(date));
  const className = book.classes.find(item => item.id === session.classId)?.name;
  const retests = book.retests.filter(retest => retest.sessionId === session.id).sort((a, b) => b.date.localeCompare(a.date));
  const lastByRow = new Map<string, string>();
  for (const retest of retests) {
    for (const result of retest.results) {
      if (!lastByRow.has(result.rowId)) lastByRow.set(result.rowId, retest.date);
    }
  }
  const today = localDay();
  const wrongLabel = classMetricLabels[session.wrongBasis ?? 'wrong'];
  const countLabel = session.wrongBasis === 'not-full' ? '未满分人数' : '错误人数';
  const isPending = (row: ClassRow) => Boolean(row.due && row.due <= today);
  const visible = session.rows.filter(row => filter === 'all' || (filter === 'due' ? isPending(row) : row.taught && !lastByRow.has(row.id)));
  const actualQuestions = session.rows.flatMap(row => [
    { id: `original:${row.id}`, label: `第 ${row.number} 题 · 原题`, question: classQuestionSnapshot(row, session.id) },
    ...row.versions.filter(version => version.kind === 'variant' && version.reviewed).map(version => ({
      id: `variant:${version.id}`, label: `第 ${row.number} 题 · 变式 · ${version.createdAt.slice(0, 10)}${version.id === row.variantId ? '（已采用）' : ''} · ${version.question.slice(0, 36)}`,
      question: classQuestionSnapshot(row, session.id, version),
    })),
  ]);

  function toggleRow(id: string) {
    setSelected(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  }

  async function save(next: ClassBook, success: string) {
    setBusy(true);
    setFeedback(undefined);
    try {
      await onSave(next);
      setFeedback({ error: false, text: success });
      return true;
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : String(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function schedule() {
    if (!due || !selected.length) return;
    if (due < session.date) {
      setFeedback({ error: true, text: '复测安排不能早于原考试日期。' });
      return;
    }
    const selectedTopics = new Set(session.rows.filter(row => selected.includes(row.id)).map(row => row.topic).filter(Boolean));
    const rows = session.rows.map(row => selected.includes(row.id) || selectedTopics.has(row.topic) ? { ...row, due } : row);
    if (await save({ ...book, sessions: book.sessions.map(item => item.id === session.id ? { ...session, rows } : item) }, '已保存复测安排。')) setDue('');
  }

  function startRetest(sheet?: ClassWorksheetRecord) {
    setFeedback(undefined);
    setDate(localDay());
    setTermOverride(null);
    setNote('');
    setParticipants('');
    setDirty(false);
    const ids = sheet ? sheet.items.map(item=>item.rowId) : selected;
    setDraft(Object.fromEntries(session.rows.filter(row => ids.includes(row.id)).map(row => {
      const item = sheet?.items.find(i=>i.rowId===row.id);
      const draftRow = initialDraftRow(row);
      if (item) {
        draftRow.choice = item.versionId ? 'variant:'+item.versionId : 'original:'+row.id;
        draftRow.topic = item.topic;
        draftRow.topicConfirmed = Boolean(item.topic) && item.topic===row.topic;
      }
      return [row.id, draftRow];
    })));
  }

  function editRow(id: string, update: Partial<DraftRow>) {
    setDirty(true);
    setDraft(current => current && { ...current, [id]: { ...current[id], ...update } });
  }

  function pasteRates(event: ClipboardEvent<HTMLInputElement>, rowId: string) {
    if (!draft) return;
    const text = event.clipboardData.getData('text').trim();
    if (!/[\r\n]/u.test(text)) return;
    event.preventDefault();
    const values = text.split(/\r?\n/u).map(value => value.trim());
    const ids = session.rows.filter(row => draft[row.id]).map(row => row.id);
    const targetIds = ids.slice(ids.indexOf(rowId), ids.indexOf(rowId) + values.length);
    try {
      if (values.length !== targetIds.length) throw new Error('粘贴的百分比多于当前题往后的剩余题数。');
      for (const [index, value] of values.entries()) numeric(value, `第 ${index + 1} 行百分比`, 100);
      setDraft(current => current && { ...current, ...Object.fromEntries(targetIds.map((id, index) => [id,
        { ...current[id], wrongMode: 'rate', wrong: values[index] },
      ])) });
      setDirty(true);
      setFeedback(undefined);
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : String(error) });
    }
  }

  async function saveRetest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy) return;
    try {
      const id = crypto.randomUUID();
      const results = session.rows.filter(row => draft[row.id]).map(row => {
        const item = draft[row.id];
        const label = `第 ${row.number} 题`;
        const topic = item.topic.trim();
        if (!topic || !item.topicConfirmed) throw new Error(`请确认${label}实际用题的主要考点。`);
        const question: RetestQuestion | undefined = item.choice === 'manual' ? {
          versionId: id + ':' + row.id, kind: 'variant', number: row.number, sourceSessionId: session.id,
          stem: item.replacementStem.trim(), material: item.replacementMaterial.trim(), answer: item.replacementAnswer.trim(),
          images: [], evidence: '', evidenceKind: '',
        } : actualQuestions.find(question => question.id === item.choice)?.question;
        if (!question || (item.choice === 'manual' && !question.stem)) throw new Error(`请填写${label}实际使用的替换题题面。`);
        const score: RetestScore = {
          participants: numeric(item.participants, `${label}参与人数`, Infinity, true, 1),
          lossRate: numeric(item.loss, `${label}平均失分率`, 100),
          ...(item.wrongMode === 'count' ? { wrongCount: numeric(item.wrong, `${label}${countLabel}`, Infinity, true) }
            : { wrongRate: numeric(item.wrong, `${label}${wrongLabel}`, 100) }),
        };
        const taught = classTopicTaughtBeforeRetest(book, session, topic, date);
        return { rowId: row.id, topic, question, score, taught };
      });
      const record = createClassRetest(session, {
        id, date, term, note: note.trim(), participants: numeric(participants, '共同参与人数', Infinity, true, 1), results,
      });
      const selectedDue = new Map(Object.entries(draft).filter(([, item]) => item.completeSchedule).map(([rowId, item]) => [rowId, item.scheduledDue]));
      const sessions = book.sessions.map(item => completeRetestSchedules(item, record, selectedDue));
      if (await save({ ...book, sessions, retests: [...book.retests, record] }, `已保存 ${record.results.length} 条实测成绩。`)) {
        setDraft(null);
        setSelected([]);
        setDirty(false);
      }
    } catch (error) {
      const message = error instanceof ZodError ? error.issues[0].message : error instanceof Error ? error.message : String(error);
      setFeedback({ error: true, text: message });
    }
  }

  return <section className="class-history" aria-label="复测题单" data-class-dirty={dirty || Boolean(due && selected.length) ? 'true' : undefined}
    data-class-busy={busy ? 'true' : undefined}>
    <h3>复测题单</h3>
    <p>{className} · {session.title}</p>
    {feedback && <p className="class-history-feedback" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {draft ? <form onSubmit={saveRetest}>
      <h4>录入结果</h4>
      <fieldset disabled={busy}>
        <div className="class-history-controls">
          <label>复测日期<input type="date" required min={session.date} value={date} onChange={event => { setDate(event.target.value); setDirty(true); }}/></label>
          <label>学期<input required value={term} onChange={event => { setTermOverride(event.target.value); setDirty(true); }}/></label>
          <label>共同参与人数<input className="class-history-number" inputMode="numeric" value={participants} onChange={event => { setParticipants(event.target.value); setDirty(true); }}/></label>
        </div>
        {session.rows.filter(row => draft[row.id]).map(row => {
          const item = draft[row.id];
          const question = actualQuestions.find(option => option.id === item.choice)?.question;
          return <section className="class-history-draft-row" key={row.id} aria-label={`第 ${row.number} 题复测成绩`}>
            <h4>第 {row.number} 题 {row.topic && `· ${row.topic}`}</h4>
            <div className="class-history-controls">
              <label>实际用题<select value={item.choice} onChange={event => editRow(row.id, { choice: event.target.value, topicConfirmed: false })}>
                {actualQuestions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                <option value="manual">手工录入替换题</option>
              </select></label>
              <label>主要考点<input required value={item.topic} onChange={event => editRow(row.id, { topic: event.target.value, topicConfirmed: false })}/></label>
              <label className="class-history-check"><input type="checkbox" checked={item.topicConfirmed} onChange={event => editRow(row.id, { topicConfirmed: event.target.checked })}/>已核对考点</label>
            </div>
            {question && <details><summary>查看实际用题</summary><QuestionDetail question={question}/></details>}
            {item.choice === 'manual' && <div className="class-history-manual">
              <label>替换题题面<textarea required value={item.replacementStem} onChange={event => editRow(row.id, { replacementStem: event.target.value })}/></label>
              <label>共用材料<textarea value={item.replacementMaterial} onChange={event => editRow(row.id, { replacementMaterial: event.target.value })}/></label>
              <label>答案<textarea value={item.replacementAnswer} onChange={event => editRow(row.id, { replacementAnswer: event.target.value })}/></label>
            </div>}
            <div className="class-history-controls">
              <label>录入方式<select value={item.wrongMode} onChange={event => editRow(row.id, { wrongMode: event.target.value === 'rate' ? 'rate' : 'count', wrong: '' })}>
                <option value="count">{countLabel}</option><option value="rate">{wrongLabel}（%）</option>
              </select></label>
              <label>{item.wrongMode === 'count' ? countLabel : `${wrongLabel}（%）`}<input className="class-history-number class-history-retest-score" inputMode={item.wrongMode === 'count' ? 'numeric' : 'decimal'} value={item.wrong}
                onChange={event => editRow(row.id, { wrong: event.target.value })}
                onPaste={item.wrongMode === 'rate' ? event => pasteRates(event, row.id) : undefined}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  const inputs = [...(event.currentTarget.form?.querySelectorAll<HTMLInputElement>('.class-history-retest-score') ?? [])];
                  inputs[inputs.indexOf(event.currentTarget) + 1]?.focus();
                }}/></label>
              <label>本题参与人数<input className="class-history-number" inputMode="numeric" value={item.participants} onChange={event => editRow(row.id, { participants: event.target.value })}/></label>
              <label>平均失分率（%）<input className="class-history-number" inputMode="decimal" value={item.loss} onChange={event => editRow(row.id, { loss: event.target.value })}/></label>
              {item.scheduledDue && item.scheduledDue === row.due && item.topic.trim() === row.topic && <label className="class-history-check">
                <input type="checkbox" checked={item.completeSchedule} onChange={event => editRow(row.id, { completeSchedule: event.target.checked })}/>
                完成 {item.scheduledDue} 的复测安排
              </label>}
            </div>
          </section>;
        })}
        <label>教师备注<textarea value={note} onChange={event => { setNote(event.target.value); setDirty(true); }}/></label>
        <div className="class-history-controls">
          <button type="submit" className="class-history-primary">保存复测结果</button>
          <button type="button" onClick={() => {
            if (dirty && !window.confirm('放弃尚未保存的复测结果？')) return;
            setDraft(null);
            setDirty(false);
            setFeedback(undefined);
          }}>返回题单</button>
        </div>
      </fieldset>
    </form> : <>
      <div className="class-history-controls">
        <label>题单范围<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">全部题目</option><option value="due">到期待复测</option><option value="taught">已讲、尚无复测记录</option>
        </select></label>
        <label>安排复测日期<input type="date" min={session.date} value={due} onChange={event => setDue(event.target.value)}/></label>
        <button type="button" onClick={schedule} disabled={busy || !due || !selected.length}>安排所选考点</button>
        <button type="button" className="class-history-primary" onClick={()=>startRetest()} disabled={busy || !selected.length}>录入结果{selected.length ? `（${selected.length} 题）` : ''}</button>
      </div>
      <ClassWorksheet session={session} book={book} selected={selected} onSelect={setSelected} onSave={onSave}/>
      {!!session.worksheets?.length && <details><summary>已核对题单（{session.worksheets.length}）</summary>
        {session.worksheets.slice().reverse().map(sheet=><p key={sheet.id}>{new Date(sheet.createdAt).toLocaleString()} · 第 {sheet.items.map(item => session.rows.find(row=>row.id===item.rowId)?.number).join('、')} 题
          {' '}<button type="button" onClick={()=>startRetest(sheet)}>用这份题单录入结果</button></p>)}
      </details>}
      <ul className="class-history-list">{visible.map(row => <li key={row.id}>
        <label className="class-history-check"><input type="checkbox" checked={selected.includes(row.id)} disabled={busy} onChange={() => toggleRow(row.id)}/>
          第 {row.number} 题 · {row.topic || '待定考点'}
        </label>
        <span>{[
          row.taught ? '已讲' : '', row.due ? `${row.due}${isPending(row) ? ' 待复测' : ' 安排复测'}` : '',
          lastByRow.get(row.id) ? `最近实测 ${lastByRow.get(row.id)}` : '尚未复测',
        ].filter(Boolean).join(' · ')}</span>
      </li>)}</ul>
      {!visible.length && <p>这个范围没有题目。</p>}
      <h4>复测记录</h4>
      {!retests.length && <p>尚未复测</p>}
      {retests.map(retest => <details className="class-history-event" key={retest.id}>
        <summary>{retest.date} · {retest.results.length} 题</summary>
        {retest.note && <p>教师备注　{retest.note}</p>}
        {retest.results.map(result => <details key={result.id}>
          <summary>{retestTopic(result)} · {result.question.kind === 'variant' ? '变式复测' : '重做原题'} · <MetricList metrics={classRetestMetrics(result, retest)}/></summary>
          <QuestionDetail question={result.question}/>
        </details>)}
      </details>)}
    </>}
  </section>;
}

function TermHistory({ book, session, onSave }: Omit<Props, 'mode'>) {
  const [classId, setClassId] = useState(session.classId);
  const [subject, setSubject] = useState(session.subject);
  const [term, setTerm] = useState(session.term);
  const [uniform, setUniform] = useState(false);
  const [wrong, setWrong] = useState(String(session.wrongThreshold));
  const [loss, setLoss] = useState(session.lossThreshold === null ? '' : String(session.lossThreshold));
  const scope = { classId, subject, term };
  const termChoices = [...new Set([...book.sessions, ...book.retests]
    .filter(item => item.classId === classId && item.subject === subject).map(item => item.term))].sort().reverse();
  const activeTerm = termChoices.includes(term) ? term : termChoices[0] ?? '';
  const uniformWrong = wrong && Number(wrong) >= 0 && Number(wrong) <= 100 ? Number(wrong) : undefined;
  const uniformLoss = !loss ? null : Number(loss) >= 0 && Number(loss) <= 100 ? Number(loss) : undefined;
  const valid = !uniform || (uniformWrong !== undefined && uniformLoss !== undefined);
  const history = valid ? classTermHistory(book, { ...scope, term: activeTerm },
    uniform ? { wrongThreshold: uniformWrong!, lossThreshold: uniformLoss! } : undefined) : [];
  return <section className="class-history" aria-label="学期回看">
    <h3>学期回看</h3>
    <div className="class-history-controls">
      <label>班级<select value={classId} onChange={event => setClassId(event.target.value)}>
        {book.classes.map(item => <option key={item.id} value={item.id}>{item.name} · {item.cohort}</option>)}
      </select></label>
      <label>学期<select value={activeTerm} onChange={event => setTerm(event.target.value)}>
        {!termChoices.length && <option value="">无考试或复测</option>}
        {termChoices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
      </select></label>
      <label>学科<select value={subject} onChange={event => setSubject(event.target.value as typeof subject)}>
        {Object.entries(subjects).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      <label className="class-history-check"><input type="checkbox" checked={uniform} onChange={event => setUniform(event.target.checked)}/>临时使用统一门槛</label>
    </div>
    {uniform && <div className="class-history-controls">
      <label>错误率或未满分率门槛（%）<input className="class-history-number" type="number" min="0" max="100" value={wrong} onChange={event => setWrong(event.target.value)}/></label>
      <label>平均失分率门槛（%）<input className="class-history-number" type="number" min="0" max="100" value={loss} onChange={event => setLoss(event.target.value)}/></label>
    </div>}
    {!valid && <p role="status">请填写 0 至 100 的统一门槛。</p>}
    <TermTopicLink key={JSON.stringify([classId, subject, activeTerm])} book={book} scope={{classId,subject,term:activeTerm}} onSave={onSave}/>
    {valid && !history.length && <p>这个范围没有已关联考点的实测成绩。</p>}
    {history.map(topic => <details className="class-history-topic" key={topic.topic}>
      <summary><strong>{topic.topic}</strong> · {topic.highPapers} 份试卷曾达线{topic.lastHighDate && ` · 最近达线 ${topic.lastHighDate}`}
        {topic.wrongPapers >= 2 && ' · 跨卷反复高错'}{topic.notFullPapers >= 2 && ' · 跨卷反复未满分'}{topic.lossPapers >= 2 && ' · 跨卷反复失分'}
        {topic.stillHighAfterTeaching.length > 0 && ' · 讲评后复测仍达线'}
        <span className="class-history-recent">
          {topic.latestExam.map(item => <span key={item.id}>最近考试 {item.date} 第 {item.question.number} 题 <MetricList metrics={item.metrics}/></span>)}
          {topic.latestRetest.length ? topic.latestRetest.map(item => <span key={item.id}>
            最近复测 {item.date} {item.question.kind === 'variant' ? '变式' : '原题'} · 第 {item.question.number} 题 <MetricList metrics={item.metrics}/>
          </span>) : <span>尚未复测</span>}
        </span>
      </summary>
      {topic.concentrations.map(paper => <p key={paper.paperId}>本卷集中出错 · {paper.title} · 第 {paper.numbers.join('、')} 题</p>)}
      {topic.totals.map(total => <p key={total.kind}>{classMetricLabels[total.kind]}按作答人次汇总 {formatRate(100 * total.count / total.participants)}（{total.count}/{total.participants}），覆盖 {total.covered}/{total.total} 条实测。</p>)}
      <ol aria-label={`${topic.topic}成绩时间轴`} className="class-history-timeline">
        {topic.timeline.map(item => <li key={item.id}>
          <details>
            <summary>{item.date} · {item.kind === 'exam' ? item.title : item.question.kind === 'variant' ? '变式复测' : '重做原题'} · 第 {item.question.number} 题 · <MetricList metrics={item.metrics}/></summary>
            <p>{item.kind === 'retest' && item.title && `来源场次 ${item.title} · `}{item.taught ? '已讲评' : '尚未记录讲评'}</p>
            {item.metrics.filter(metric => metric.threshold !== null).map(metric => <p key={metric.kind}>
              {classMetricLabels[metric.kind]}门槛 {formatRate(metric.threshold!)} · {metric.rate >= metric.threshold! ? '达线' : '低于门槛'}
            </p>)}
            {item.typical && <p>典型错答　{item.typical}</p>}
            {item.note && <p>教师备注　{item.note}</p>}
            {item.topicCorrections?.map((correction, correctionIndex) => <p key={correctionIndex}>考点修正 {correction.at.slice(0, 10)} · {correction.from} → {correction.to}</p>)}
            <QuestionDetail question={item.question}/>
          </details>
        </li>)}
      </ol>
    </details>)}
  </section>;
}

function TermTopicLink({book,scope,onSave}:{book:ClassBook;scope:Pick<ClassSession,'classId'|'subject'|'term'>;onSave:Props['onSave']}) {
  const pending = book.sessions.filter(s=>s.classId===scope.classId && s.term===scope.term && s.subject===scope.subject)
    .flatMap(s=>s.rows.filter(row=>!row.topic && hasMeasuredScore(row.score,s)).map(row=>({s,row,key:JSON.stringify([s.id,row.id])})));
  const [key,setKey]=useState('');
  const [topic,setTopic]=useState('');
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const item=pending.find(entry=>entry.key===key);
  if (!pending.length) return null;
  const topics = new Set([...book.sessions.filter(s=>s.subject===scope.subject).flatMap(s=>s.rows.map(row=>row.topic)).filter(Boolean),...topicChoices(scope.subject)]);
  return <details data-class-dirty={!!item && !!topic.trim() || undefined} data-class-busy={saving || undefined}>
    <summary>补关联已录成绩的题目（{pending.length}）</summary>
    <form className="class-history-controls" onSubmit={async e=>{
      e.preventDefault();
      if (!item || !topic.trim() || saving) return;
      setSaving(true);setError('');
      try {
        const rows=item.s.rows.map(row=>row.id===item.row.id?{...row,topic:topic.trim()}:row);
        await onSave({...book,sessions:book.sessions.map(s=>s.id===item.s.id?{...s,rows}:s)});
        setKey('');setTopic('');
      } catch (err) {setError(err instanceof Error?err.message:String(err));}
      finally {setSaving(false);}
    }}>
      <label>未关联题目<select required value={key} onChange={e=>{setKey(e.target.value);setTopic('');}}>
        <option value="">选择考试与题号</option>{pending.map(({key,s,row})=><option key={key} value={key}>{s.date} · {s.title} · 第 {row.number} 题</option>)}
      </select></label>
      {item && <><details><summary>查看原题</summary><QuestionDetail question={classQuestionSnapshot(item.row,item.s.id)}/></details>
        <label>补关联主要考点<input required list="term-link-topics" value={topic} onChange={e=>setTopic(e.target.value)}/></label>
        <datalist id="term-link-topics">{[...topics].map(name=><option key={name} value={name}/>)}</datalist>
        <button disabled={saving||!topic.trim()}>确认关联</button></>}
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

export function ClassHistory({ book, session, mode, onSave }: Props) {
  return mode === 'term' ? <TermHistory book={book} session={session} onSave={onSave}/>
    : <RetestHistory key={session.id} book={book} session={session} onSave={onSave}/>;
}
