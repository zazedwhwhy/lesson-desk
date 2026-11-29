import { useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ClassRow, ClassSession } from '../core/class-book';
import {
  collectionReasons, editScoreField, findSubquestion, hasMeasuredScore, hasScore, isCollected, planScorePaste,
  scoreFields, scoreFieldText, scoreIssues, scoreLabel, scoreNumber, scoreRates, type ScoreField,
} from '../core/class-scores';

type Props = { session: ClassSession; participants?: number; onSave: (next: ClassSession) => Promise<ClassSession> };
type RowInputs = Partial<Record<ScoreField, { text: string; error?: string }>>;
const fields = Object.keys(scoreFields) as ScoreField[];
const decisionLabels = { auto: '按门槛', include: '手动收录', exclude: '取消收录' } as const;
const sourceKeys = { wrong: 'wrongSource', notFull: 'notFullSource', loss: 'lossSource' } as const;
const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const formatPercent = (value: number) => percentage.format(value) + '%';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const cellStyle = { verticalAlign: 'top', padding: 4, textAlign: 'left' } satisfies CSSProperties;

function insertSubquestion(rows: ClassRow[], parent: ClassRow, number: string): ClassRow[] {
  const index = /^\d+\((\d+)\)$/.exec(number)?.[1];
  if (!index) throw new Error('小问题号应写成 18（3）');
  const question = findSubquestion(parent.stem, index);
  if (!question) throw new Error(`原卷未找到第 ${number} 题`);
  const child: ClassRow = {
    id: crypto.randomUUID(), sourceId: parent.sourceId, number, stem: question.stem,
    material: [parent.material, question.shared].filter(Boolean).join('\n\n'),
    answer: findSubquestion(parent.answer, index)?.stem ?? '', images: parent.images,
    score: {}, decision: 'auto', topic: '', focus: false, practice: false, taught: false,
    typical: '', versions: [], lessonId: '', variantId: '', due: '',
  };
  const prefix = scoreNumber(parent.number) + '(';
  let slot = rows.indexOf(parent) + 1;
  while (slot < rows.length) {
    const next = scoreNumber(rows[slot].number);
    if (!next.startsWith(prefix) || Number(next.slice(prefix.length, -1)) > Number(index)) break;
    slot++;
  }
  return [...rows.slice(0, slot), child, ...rows.slice(slot)];
}

export function ClassScores(props: Props) {
  return <ScoresEditor key={props.session.id} {...props} />;
}

function ScoresEditor({ session, participants, onSave }: Props) {
  const [rows, setRows] = useState(session.rows);
  const [inputs, setInputs] = useState<Record<string, RowInputs>>({});
  const [common, setCommon] = useState(String(session.participants ?? participants ?? ''));
  const [wrong, setWrong] = useState(String(session.wrongThreshold));
  const [loss, setLoss] = useState(String(session.lossThreshold ?? ''));
  const [basis, setBasis] = useState(session.wrongBasis ?? 'wrong');
  const [paste, setPaste] = useState('');
  const [field, setField] = useState<ScoreField>('wrongRate');
  const [startId, setStartId] = useState(session.rows[0]?.id ?? '');
  const [subNumber, setSubNumber] = useState('');
  const [previewPaste, setPreviewPaste] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');
  const table = useRef<HTMLTableElement>(null);
  const commonValue = useRef(session.participants ?? participants);

  const pastePlan = useMemo(() => previewPaste ? planScorePaste(paste, rows, { field, startId }) : undefined,
    [previewPaste, paste, rows, field, startId]);
  const savedRows = useMemo(() => new Map(session.rows.map(row => [row.id, row])), [session.rows]);
  let configured: ClassSession | undefined;
  let settingsError = '';
  try {
    const wrongThreshold = editScoreField({}, 'wrongRate', wrong).wrongRate;
    if (wrongThreshold === undefined) throw new Error('请输入错误指标的入本门槛');
    configured = {
      ...session,
      participants: editScoreField({}, 'participants', common).participants,
      wrongBasis: basis,
      wrongThreshold,
      lossThreshold: editScoreField({}, 'wrongRate', loss).wrongRate ?? null,
    };
  } catch (error) {
    settingsError = errorText(error);
  }
  const settings = configured ?? session;
  const pastedDraft = useMemo(() => {
    if (!pastePlan) return { rows, inputs };
    let next = rows;
    const nextInputs = { ...inputs };
    for (const change of pastePlan.changes) {
      const target = change.target;
      if ('parentId' in target) {
        const parent = next.find(row => row.id === target.parentId);
        if (!parent) continue;
        next = insertSubquestion(next, parent, change.number);
        next = next.map(row => row.number === change.number ? { ...row, score: change.after } : row);
      } else {
        next = next.map(row => row.id === target.rowId ? { ...row, score: change.after } : row);
        const rowInputs = { ...nextInputs[target.rowId] };
        for (const { field } of change.fields) delete rowInputs[field];
        nextInputs[target.rowId] = rowInputs;
      }
    }
    return { rows: next, inputs: nextInputs };
  }, [pastePlan, rows, inputs]);

  function applyPaste() {
    if (!pastePlan) return;
    setRows(pastedDraft.rows);
    setInputs(pastedDraft.inputs);
    setPreviewPaste(false);
    setStatus(`已应用 ${pastePlan.changes.length} 题成绩`);
  }
  const invalidRows = new Set(Object.entries(pastedDraft.inputs)
    .filter(([, row]) => Object.values(row).some(input => input?.error))
    .map(([id]) => id));
  const snapshot = pastedDraft.rows.flatMap(row => {
    if (!invalidRows.has(row.id)) return [row];
    const saved = savedRows.get(row.id);
    return saved ? [saved] : [];
  });
  const measured = snapshot.filter(row => hasMeasuredScore(row.score,settings)).length;
  const collected = snapshot.filter(row => isCollected(row, settings)).length;

  function updateRow(id: string, change: (row: ClassRow) => ClassRow) {
    setRows(current => current.map(row => row.id === id ? change(row) : row));
    setStatus('');
  }

  function changeCommon(value: string) {
    setCommon(value);
    setStatus('');
    try {
      const next = editScoreField({}, 'participants', value).participants;
      if (next === commonValue.current) return;
      if (next === undefined) { commonValue.current = undefined; return; }
      commonValue.current = next;
      setRows(current => current.map(row => row.score.participants === undefined
        ? { ...row, score: { ...row.score, wrongSource: undefined, notFullSource: undefined } }
        : row));
    } catch { return; }
  }

  function changeField(row: ClassRow, field: ScoreField, value: string) {
    let error: string | undefined;
    try {
      const score = editScoreField(row.score, field, value);
      updateRow(row.id, current => ({ ...current, score }));
    } catch (caught) {
      error = errorText(caught);
    }
    setInputs(current => ({ ...current, [row.id]: { ...current[row.id], [field]: { text: value, error } } }));
  }

  function finishField(rowId: string, field: ScoreField) {
    if (inputs[rowId]?.[field]?.error) return;
    setInputs(current => ({ ...current, [rowId]: { ...current[rowId], [field]: undefined } }));
  }

  function nextInput(current: HTMLInputElement, field: ScoreField) {
    const column = Array.from(table.current?.querySelectorAll<HTMLInputElement>(`input[data-score-field="${field}"]`) ?? []);
    const next = column[column.indexOf(current) + 1];
    next?.focus();
    next?.select();
  }

  function addSubquestion() {
    const number = scoreNumber(subNumber);
    const parentNumber = /^\d+(?=\(\d+\)$)/.exec(number)?.[0];
    const parents = rows.filter(row => scoreNumber(row.number) === parentNumber);
    if (!parentNumber || parents.length !== 1 || rows.some(row => scoreNumber(row.number) === number)) {
      setFailure('请输入尚未录入的原卷小问，如 18（3）');
      return;
    }
    try {
      setRows(insertSubquestion(rows, parents[0], number));
      setSubNumber('');
      setFailure('');
    } catch (error) {
      setFailure(errorText(error));
    }
  }

  async function save() {
    if (!configured || saving) return;
    setSaving(true);
    setFailure('');
    setStatus('');
    try {
      const stored = await onSave({ ...configured, rows: snapshot });
      const storedRows = new Map(stored.rows.map(row => [row.id, row]));
      setRows(pastedDraft.rows.map(row => invalidRows.has(row.id) ? row : storedRows.get(row.id)!));
      setWrong(String(stored.wrongThreshold)); setLoss(String(stored.lossThreshold??'')); setCommon(String(stored.participants??''));
      if (previewPaste) { setInputs(pastedDraft.inputs); setPreviewPaste(false); }
      setStatus(`已保存 ${measured} 题成绩，收录 ${collected} 题${invalidRows.size ? `，${invalidRows.size} 行格式错误待修正` : ''}`);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  const wrongLabel = scoreLabel(settings);
  return <section aria-label="整卷成绩录入" data-class-busy={saving} data-class-dirty={
    (previewPaste && !!paste.trim() || rows.length!==savedRows.size || rows.some(row => {
      const saved=savedRows.get(row.id);
      if (!saved || row.decision!==saved.decision) return true;
      const keys=new Set([...Object.keys(row.score),...Object.keys(saved.score)]) as Set<keyof typeof row.score>;
      return [...keys].some(key=>row.score[key]!==saved.score[key]);
    }) || basis!==(session.wrongBasis??'wrong') ||
    common!==String(session.participants??'') || wrong!==String(session.wrongThreshold) || loss!==String(session.lossThreshold??'') || invalidRows.size>0) ? 'true' : undefined}>
    <fieldset disabled={saving} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <div className="nb-row">
        <label>全场参与人数<input inputMode="numeric" size={6} value={common} onChange={event => changeCommon(event.target.value)} /></label>
        <label>错误指标<select value={basis} onChange={event => setBasis(event.target.value === 'not-full' ? 'not-full' : 'wrong')}>
          <option value="wrong">错误率</option><option value="not-full">未满分率（按原表定义）</option>
        </select></label>
        <label>{wrongLabel}门槛 %<input inputMode="decimal" size={6} value={wrong} onChange={event => setWrong(event.target.value)} /></label>
        <label>平均失分率门槛 %<input inputMode="decimal" size={6} value={loss} placeholder="未设置" onChange={event => setLoss(event.target.value)} /></label>
      </div>
      {configured?.lossThreshold===null && snapshot.some(row=>scoreRates(row.score,settings).loss!==undefined) &&
        <p role="status">本场已有平均失分率。填写平均失分率门槛后，工作台会按这一项自动收录。</p>}
      {settingsError && <p className="error-text" role="alert">{settingsError}</p>}
      <label>粘贴成绩<textarea value={paste} rows={4} placeholder="题号　错误率　满分　平均分　得分率" onChange={event => { setPaste(event.target.value); setPreviewPaste(Boolean(event.target.value.trim())); }} /></label>
      <div className="nb-row">
        <button type="button" disabled={!paste.trim()} onClick={() => setPreviewPaste(true)}>预览粘贴</button>
        <label>单列从<select value={startId} onChange={event => setStartId(event.target.value)}>
          {rows.map(row => <option key={row.id} value={row.id}>第 {row.number} 题</option>)}
        </select></label>
        <label>单列指标<select value={field} onChange={event => setField(event.target.value as ScoreField)}>
          {fields.map(key => <option key={key} value={key}>{scoreFields[key]}</option>)}
        </select></label>
      </div>
      {pastePlan && <section aria-label="粘贴预览">
        <h3>粘贴预览</h3>
        {pastePlan.changes.length ? <ul>{pastePlan.changes.map(change => <li key={change.line}>
          第 {change.number} 题{change.fields.map(difference => <span key={difference.field}> · {scoreFields[difference.field]} {difference.before ? `${difference.before} → ` : ''}{difference.after}</span>)}
          {(() => {
            const before = 'rowId' in change.target ? savedRows.get(change.target.rowId) : undefined;
            const rates = scoreRates(change.after, settings);
            const reasons = collectionReasons(change.after, settings);
            const oldReasons = before ? collectionReasons(before.score, session) : [];
            const included = isCollected({score:change.after,decision:before?.decision ?? 'auto'},settings);
            return <div>
              {rates.wrong !== undefined && <span>{wrongLabel} {formatPercent(rates.wrong)} · </span>}
              {rates.loss !== undefined && <span>平均失分率 {formatPercent(rates.loss)} · </span>}
              <strong>{included ? '收录' : '仅保存成绩'}</strong>
              {before && hasScore(before.score) && oldReasons.join() !== reasons.join() && <small> · 达线状态有变化{before.taught && '，保留已讲评'}</small>}
            </div>;
          })()}
          {scoreIssues(change.after, settings).map(issue => <small key={issue.message}> · {issue.message}</small>)}
        </li>)}</ul> : <p>没有要更新的成绩。</p>}
        {pastePlan.unchanged > 0 && <p>{pastePlan.unchanged} 行无变化。</p>}
        {pastePlan.issues.length > 0 && <ul className="error-text">{pastePlan.issues.map(issue => <li key={issue.line}>
          第 {issue.line} 行{issue.number && ` · 第 ${issue.number} 题`} · {issue.message}
        </li>)}</ul>}
        <div className="nb-row">
          <button type="button" disabled={!pastePlan.changes.length} onClick={applyPaste}>应用 {pastePlan.changes.length} 题变动</button>
          <button type="button" onClick={() => setPreviewPaste(false)}>关闭粘贴预览</button>
        </div>
      </section>}

      <div className="nb-row" style={{ marginTop: 16 }}>
        <h3>{previewPaste ? '粘贴前的成绩' : '收录预览'}</h3>
        <label>小问题号<input size={8} placeholder="18（3）" value={subNumber} onChange={event => setSubNumber(event.target.value)} /></label>
        <button type="button" disabled={!subNumber.trim()} onClick={addSubquestion}>添加小问</button>
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table aria-label={previewPaste ? '粘贴前的成绩' : '收录预览'} ref={table} style={{ borderSpacing: 0, width: '100%' }}>
          <thead><tr>
            <th scope="col" style={cellStyle}>题号</th>
            {fields.map(key => <th key={key} scope="col" style={cellStyle}>{scoreFields[key]}</th>)}
            <th scope="col" style={cellStyle}>入本及指标</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const { score } = row;
            const rates = scoreRates(score, settings);
            const issues = scoreIssues(score, settings);
            const resolved = scoreIssues({ ...score, wrongSource: undefined, notFullSource: undefined, lossSource: undefined }, settings)
              .filter(issue => issue.metric && score[sourceKeys[issue.metric]]);
            const reasons = collectionReasons(score, settings);
            const included = isCollected({ ...row, score }, settings);
            const saved = savedRows.get(row.id);
            const previous = saved && hasScore(saved.score) ? collectionReasons(saved.score, session) : undefined;
            return <tr key={row.id}>
              <th scope="row" style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{row.number}</th>
              {fields.map(key => <td key={key} style={cellStyle}>
                <input
                  aria-label={`第 ${row.number} 题 ${scoreFields[key]}`} aria-invalid={Boolean(inputs[row.id]?.[key]?.error)}
                  data-score-field={key} inputMode={key.endsWith('Count') || key === 'participants' ? 'numeric' : 'decimal'}
                  size={5} style={{ width: '100%', minWidth: 64 }}
                  placeholder={key === 'participants' && settings.participants !== undefined ? String(settings.participants) : undefined}
                  value={inputs[row.id]?.[key]?.text ?? scoreFieldText(score, key)}
                  onChange={event => changeField(row, key, event.target.value)} onBlur={() => finishField(row.id, key)}
                  onKeyDown={event => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    nextInput(event.currentTarget, key);
                  }}
                />
                {inputs[row.id]?.[key]?.error && <small className="error-text">{inputs[row.id][key]?.error}</small>}
              </td>)}
              <td style={{ ...cellStyle, minWidth: 168 }}>
                <select aria-label={`第 ${row.number} 题收录方式`} value={row.decision} onChange={event => {
                  const decision = event.target.value as ClassRow['decision'];
                  updateRow(row.id, current => ({ ...current, decision }));
                }}>
                  {Object.entries(decisionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <div>{invalidRows.has(row.id) || issues.length ? '暂缓入本' : included ? '收录' : hasScore(score) ? '仅保存成绩' : '未统计'}
                  {reasons.length > 0 && ` · ${reasons.map(reason => reason === 'wrong' ? `${wrongLabel}达线` : '平均失分率达线').join('、')}`}</div>
                <small>{[
                  rates.wrong !== undefined && `${wrongLabel} ${formatPercent(rates.wrong)}`,
                  rates.notFull !== undefined && basis === 'wrong' && `未满分率 ${formatPercent(rates.notFull)}`,
                  rates.loss !== undefined && `平均失分率 ${formatPercent(rates.loss)}`,
                ].filter(Boolean).join(' · ')}</small>
                {previous && previous.join() !== reasons.join() && <small style={{ display: 'block' }}>达线状态有变化{row.taught && '，保留已讲评'}</small>}
                {[...issues, ...resolved].map(issue => {
                  const metric = issue.metric;
                  const chosen = metric && score[sourceKeys[metric]];
                  return <div key={issue.message} className={chosen ? undefined : 'error-text'}>
                    {issue.message}
                    {metric && <div className="nb-row">
                      <button type="button" aria-pressed={chosen === 'reported'} onClick={() => updateRow(row.id, current => ({ ...current, score: { ...current.score, [sourceKeys[metric]]: 'reported' } }))}>
                        采用表列 {formatPercent(issue.reported)}
                      </button>
                      <button type="button" aria-pressed={chosen === 'calculated'} onClick={() => updateRow(row.id, current => ({ ...current, score: { ...current.score, [sourceKeys[metric]]: 'calculated' } }))}>
                        采用换算 {formatPercent(issue.calculated)}
                      </button>
                    </div>}
                  </div>;
                })}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <div className="nb-row" style={{ marginTop: 16 }}>
        <button type="button" className="primary" disabled={!configured || saving} onClick={save}>
          {saving ? '正在保存' : `保存 ${measured} 题成绩，收录 ${collected} 题`}
        </button>
        {invalidRows.size > 0 && <small>{invalidRows.size} 行格式错误，本次保留其已保存成绩。</small>}
        {status && <span role="status">{status}</span>}
        {failure && <span className="error-text" role="alert">{failure}</span>}
      </div>
    </fieldset>
  </section>;
}
