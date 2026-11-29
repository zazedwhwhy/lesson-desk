import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { ClassBook, ClassSession } from '../core/class-book';
import {
  classMetricLabels, classQuestionSnapshot, classTermHistory, meetingThreshold, questionFigures,
  type ClassMetric, type RetestQuestion, type TimelineItem,
} from '../core/class-history';
import { hasMeasuredScore } from '../core/class-scores';
import { topicChoices } from '../core/class-topics';
import { ClassReadingBlocks, ClassReadingFigures, ClassText } from './ClassProjection';
import { classQuestionVersionLabel, classWorksheetLabel } from '../core/class-worksheet';
import './class-history.css';

type Props = { book: ClassBook; session: ClassSession; onSave: (next: ClassBook) => Promise<void>; onReadingChange?: (reading: boolean) => void };
type TermTopic = ReturnType<typeof classTermHistory>[number];
const subjects = { english: '英语', chinese: '语文', chemistry: '化学' };
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const formatRate = (rate: number) => `${percent.format(rate)}%`;
function MetricList({ metrics }: { metrics: ClassMetric[] }) {
  return <span className="class-history-metrics">{metrics.map(metric => <span key={metric.kind}>
    {classMetricLabels[metric.kind]} {formatRate(metric.rate)}
    {metric.count !== undefined && metric.participants !== undefined && `（${metric.count}/${metric.participants}）`}
  </span>)}</span>;
}
function sourceName(item: TimelineItem) {
  if (item.kind === 'exam') return item.title;
  return item.sheetNumber ? classWorksheetLabel(item.sheetNumber) : '班级复测';
}
function thresholdLabel(item: TimelineItem) {
  const high = item.metrics.filter(meetingThreshold);
  if (high.some(m => m.kind === 'wrong')) return '高错';
  if (high.some(m => m.kind === 'not-full')) return '未满分率达线';
  return high.length ? '平均失分率达线' : '';
}

function HistoryPages({ question, subject, item, compact = false }: {
  question: RetestQuestion; subject: ClassSession['subject']; item?: TimelineItem; compact?: boolean;
}) {
  const [reveal, setReveal] = useState(false);
  const images = questionFigures(question);
  const kind = question.evidenceKind;
  const evidence = reveal && !question.warning && (kind === 'quote' || kind === 'rule' || kind === 'image')
    ? { kind, text: question.evidence, phrases: question.evidencePhrases, condition: question.condition, block: question.evidenceBlock,
      imageIndex: question.imageIndex, region: question.region } as const : undefined;
  const hasSource = Boolean(question.material || images.length);
  return <div className={`class-lesson-spread class-history-pages${hasSource ? '' : ' single'}${compact ? ' compact' : ''}`} data-spread={hasSource}>
    {hasSource && <article aria-label="当时的材料" className="class-lesson-page history-paper">
      <h3>阅读材料</h3>
      <ClassReadingBlocks source={question} subject={subject} part="M" evidence={evidence}/>
      <ClassReadingFigures images={question.images} indices={images.map(image => image.index)} evidence={evidence}/>
    </article>}
    <article aria-label="当时的题目" className="class-lesson-page history-paper">
      <h3>第 {question.number} 题{item && ` · ${classQuestionVersionLabel(item.question)}`}</h3>
      {item && <p className="class-history-provenance">{item.date} · {sourceName(item)} · <MetricList metrics={item.metrics}/></p>}
      <ClassReadingBlocks source={question} subject={subject} part="S" evidence={evidence}/>
      {!question.stem && !images.length && <p>题面待核实</p>}
      {question.answer && <details><summary>参考答案</summary><p><ClassText subject={subject} text={question.answer}/></p></details>}
      {(question.evidence || question.warning) && <details onToggle={event => setReveal(event.currentTarget.open)}><summary>讲评依据</summary>
        <p><ClassText subject={subject} text={question.evidence}/></p>{question.condition && <p>已知条件　<ClassText subject={subject} text={question.condition}/></p>}{question.warning && <p>依据待核对　{question.warning}</p>}
      </details>}
      {(item?.note || item?.typical) && <details><summary>教师备注</summary>{item.typical && <p>{item.typical}</p>}{item.note && <p>{item.note}</p>}</details>}
      {item?.topicCorrections?.map((c,i) => <p className="class-history-provenance" key={i}>考点修正 {c.at.slice(0,10)} · {c.from} → {c.to}</p>)}
    </article>
  </div>;
}

export function ClassHistory({ book, session, onSave, onReadingChange }: Props) {
  const [classId, setClassId] = useState(session.classId);
  const [subject, setSubject] = useState(session.subject);
  const [term, setTerm] = useState(session.term);
  const [uniform, setUniform] = useState(false);
  const [wrong, setWrong] = useState(String(session.wrongThreshold));
  const [loss, setLoss] = useState(session.lossThreshold === null ? '' : String(session.lossThreshold));
  const [topicName, setTopicName] = useState('');
  const topicAnchor = useRef<HTMLButtonElement | null>(null);
  const scope = { classId, subject, term };
  const termChoices = [...new Set([...book.sessions, ...book.retests]
    .filter(item => item.classId === classId && item.subject === subject).map(item => item.term))].sort().reverse();
  const activeTerm = termChoices.includes(term) ? term : termChoices[0] ?? '';
  const uniformWrong = wrong && Number(wrong) >= 0 && Number(wrong) <= 100 ? Number(wrong) : undefined;
  const uniformLoss = !loss ? null : Number(loss) >= 0 && Number(loss) <= 100 ? Number(loss) : undefined;
  const valid = !uniform || (uniformWrong !== undefined && uniformLoss !== undefined);
  const history = valid ? classTermHistory(book,{...scope,term:activeTerm},uniform ? {wrongThreshold:uniformWrong!,lossThreshold:uniformLoss!} : undefined) : [];
  const topic = history.find(item => item.topic === topicName);
  useLayoutEffect(() => { if (!topicName) topicAnchor.current?.focus({preventScroll:true}); },[topicName]);
  return <section className="class-history class-term-workspace" aria-label="学期回看">
    <div className="class-term-list" hidden={!!topic}>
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

    {history.length > 0 && <table aria-label="考点清单"><thead><tr><th>主要考点</th><th>达线试卷</th><th>最近考试</th><th>最近复测</th></tr></thead>
      <tbody>{history.map(item => <tr key={item.topic}><th scope="row"><button type="button" className="class-text-button" onClick={event => {
        topicAnchor.current = event.currentTarget;
        setTopicName(item.topic); onReadingChange?.(true);
      }}>{item.topic}</button>{item.stillHighAfterTeaching.length > 0 && <small>讲评后复测仍达线</small>}</th>
        <td>{item.highPapers} 份{item.lastHighDate && <small>最近达线 {item.lastHighDate}</small>}</td>
        <td>{item.latestExam.length ? item.latestExam.map(row => <div key={row.id}><MetricList metrics={row.metrics}/><small>{row.date} · 第 {row.question.number} 题</small></div>) : '尚无考试成绩'}</td>
        <td>{item.latestRetest.length ? item.latestRetest.map(row => <div key={row.id}><MetricList metrics={row.metrics}/><small>{row.date} · {classQuestionVersionLabel(row.question)}</small></div>) : '尚未复测'}</td>
      </tr>)}</tbody>
    </table>}
    </div>
    {topic && <TermDetail topic={topic} subject={subject} scopeText={[book.classes.find(c=>c.id===classId)?.name,activeTerm,subjects[subject]].filter(Boolean).join(' · ')}
      onBack={() => {setTopicName('');onReadingChange?.(false);}}/>}
  </section>;
}

function TermDetail({ topic, subject, scopeText, onBack }: { topic: TermTopic; subject: ClassSession['subject']; scopeText: string; onBack: () => void }) {
  const [actual, setActual] = useState<TimelineItem>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [fontSize, setFontSize] = useState(24);
  const [jump, setJump] = useState('');
  const anchors = useRef(new Map<string, HTMLButtonElement>());
  const origin = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const latestVariant = topic.latestRetest.length > 0 && topic.latestRetest.every(item => item.question.kind === 'variant');
  useLayoutEffect(() => { if (!actual) (origin.current ?? backButton.current)?.focus({preventScroll:true}); },[actual]);
  useLayoutEffect(() => {
    const node = anchors.current.get(jump);
    if (!node) return;
    node.scrollIntoView({block:'nearest'}); node.focus({preventScroll:true}); setJump('');
  },[jump]);
  function showRecord(item: TimelineItem) {
    const parent = topic.records.find(record => record.subquestions.some(q => q.id === item.id));
    if (parent && !expanded.includes(parent.main.id)) setExpanded([...expanded,parent.main.id]);
    setJump(item.id);
  }
  function recordButton(item: TimelineItem, isChild = false) {
    const mark = thresholdLabel(item);
    return <button type="button" className="class-record-link" ref={node => {if (node) anchors.current.set(item.id,node); else anchors.current.delete(item.id);}}
      onClick={event => {origin.current=event.currentTarget;setActual(item);}}>
      <time>{item.date}</time><span><strong>{sourceName(item)} · 第 {item.question.number} {isChild ? '小问' : '题'}</strong>
        <small>{classQuestionVersionLabel(item.question)}{item.taught && (item.kind === 'exam' ? ' · 已讲' : ' · 讲评后复测')}{item.kind === 'retest' && item.question.stem && ` · ${item.question.stem.split('\n')[0]}`}</small></span>
      <span className={mark ? 'class-high-rate' : undefined}><MetricList metrics={item.metrics}/>{mark && <b>{mark}</b>}</span>
    </button>;
  }
  return <>
    <section className="class-term-detail" aria-label="考点回看" hidden={!!actual}>
      <button ref={backButton} data-class-back type="button" className="class-back" onClick={onBack}>返回考点清单</button>
      <header className="class-term-heading"><h2>{topic.topic}</h2><span>{scopeText}</span></header>
      <nav className="class-term-papers" aria-label="达线试卷"><strong>{topic.highPapers} 份试卷{topic.wrongPapers === topic.highPapers && topic.highPapers ? '高错' : '达线'}</strong>
        {topic.highPaperRecords.map(item => <button className="class-text-button" key={item.id} onClick={() => showRecord(item)}>{item.title} <MetricList metrics={item.metrics.filter(meetingThreshold)}/></button>)}
      </nav>
      <div className="class-term-recent">{(['exam','retest'] as const).map(kind => {
        const items=kind==='exam'?topic.latestExam:topic.latestRetest;
        return <div key={kind}><h3>{kind==='exam'?'最近考试':latestVariant?'最近变式复测':'最近复测'}</h3>
          {items.length ? items.map(item=><button className="class-text-button" key={item.id} onClick={()=>showRecord(item)}>
            {kind==='exam'?item.title:item.date} <MetricList metrics={item.metrics}/></button>) : <p>{kind==='exam'?'尚无考试成绩':'尚未复测'}</p>}
        </div>;
      })}</div>
      <ol aria-label={`${topic.topic}成绩时间轴`} className="class-history-timeline">{topic.records.map(({main,subquestions}) => <li key={main.id}>
        {recordButton(main)}
        {!!subquestions.length && <><button type="button" className="class-subquestion-toggle" aria-expanded={expanded.includes(main.id)}
          onClick={() => setExpanded(expanded.includes(main.id)?expanded.filter(id=>id!==main.id):[...expanded,main.id])}>
          {expanded.includes(main.id)?'收起':'展开'}第 {main.question.number} 题的 {subquestions.length} 个相关小问</button>
          {expanded.includes(main.id) && <ul>{subquestions.map(item=><li key={item.id}>{recordButton(item,true)}</li>)}</ul>}</>}
      </li>)}</ol>
      {(topic.totals.length>0 || topic.stillHighAfterTeaching.length>0 || topic.concentrations.length>0) && <details><summary>查看统计明细</summary>
        {topic.concentrations.map(paper=><p key={paper.paperId}>本卷集中出错 · {paper.title} · 第 {paper.numbers.join('、')} 题</p>)}
        {topic.totals.map(total=><p key={total.kind}>{classMetricLabels[total.kind]}按作答人次汇总 {formatRate(100*total.count/total.participants)}（{total.count}/{total.participants}），覆盖 {total.covered}/{total.total} 条实测。</p>)}
        {topic.stillHighAfterTeaching.map(item=><p key={item.id}>讲评后复测仍达线 · {item.date} · 第 {item.question.number} 题</p>)}
      </details>}
    </section>
    {actual && <section className="class-history-reader" aria-label="历史题面" style={{'--class-lesson-size':`${fontSize}px`} as CSSProperties}>
      <header><button autoFocus data-class-back className="class-back" onClick={()=>setActual(undefined)}>返回考点回看</button>
        <label>字号<input type="range" min={22} max={48} value={fontSize} onChange={event=>setFontSize(Number(event.target.value))}/></label></header>
      <HistoryPages subject={subject} key={actual.id} question={actual.question} item={actual}/>
    </section>}
  </>;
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
      {item && <><details><summary>查看原题</summary><HistoryPages subject={item.s.subject} compact question={classQuestionSnapshot(item.row,item.s.id)}/></details>
        <label>补关联主要考点<input required list="term-link-topics" value={topic} onChange={e=>setTopic(e.target.value)}/></label>
        <datalist id="term-link-topics">{[...topics].map(name=><option key={name} value={name}/>)}</datalist>
        <button disabled={saving||!topic.trim()}>确认关联</button></>}
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}
