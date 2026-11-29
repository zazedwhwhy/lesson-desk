import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClassRow, ClassSession } from '../core/class-book';
import {
  collectionReasons, editScoreField, findSubquestion, hasMeasuredScore, hasScore, isCollected, planScorePaste,
  retainCountDenominator, scoreFields, scoreFieldText, scoreIssues, scoreLabel, scoreNumber, scoreRates, type ScoreField,
} from '../core/class-scores';

type Props = { session: ClassSession; participants?: number; onSave: (next: ClassSession) => Promise<ClassSession>; onComplete: (message: string) => void };
type RowInputs = Partial<Record<ScoreField, { text: string; error?: string }>>;
const fields = Object.keys(scoreFields) as ScoreField[];
const decisionLabels = { auto: '按门槛', include: '手动收录', exclude: '取消收录' } as const;
const sourceKeys = { wrong: 'wrongSource', notFull: 'notFullSource', loss: 'lossSource' } as const;
const percentage = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
const formatPercent = (value: number) => percentage.format(value) + '%';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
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

function ScoresEditor({ session, participants, onSave, onComplete }: Props) {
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
  const [expanded, setExpanded] = useState<string>('');
  const detailFields = useRef<HTMLDivElement>(null);
  const nextField = useRef<ScoreField | null>(null);
  useLayoutEffect(() => {
    if (nextField.current) {
      const input = detailFields.current?.querySelector<HTMLInputElement>(`[data-score-field="${nextField.current}"]`);
      input?.focus();
      input?.select();
      nextField.current = null;
    }
  }, [expanded]);
  const [pasteWarnings, setPasteWarnings] = useState<ReturnType<typeof planScorePaste>['issues']>([]);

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

  const visibleRows = pastedDraft.rows;
  const warnings = pastePlan?.issues ?? pasteWarnings;
  const warningsByNumber = new Map(warnings.filter(issue => issue.number).map(issue => [issue.number!, issue.message]));
  const invalidRows = new Set(visibleRows.filter(row => warningsByNumber.has(scoreNumber(row.number)) || scoreIssues(row.score, settings).length
    || Object.values(pastedDraft.inputs[row.id] ?? {}).some(input => input?.error)).map(row => row.id));
  const snapshot = visibleRows.flatMap(row => {
    if (!invalidRows.has(row.id)) return [row];
    const saved = savedRows.get(row.id);
    return saved ? [{ ...saved, score: retainCountDenominator(saved.score, session.participants, settings.participants) }] : [];
  });
  const measured = snapshot.filter(row => hasMeasuredScore(row.score, settings)).length;
  const collected = snapshot.filter(row => isCollected(row, settings)).length;

  // A manual edit starts from the preview, including any pasted subquestions.
  function keepPreview() {
    if (!pastePlan) return;
    setRows(visibleRows);
    setInputs(pastedDraft.inputs);
    setPasteWarnings(pastePlan.issues);
    setPreviewPaste(false);
  }

  function updateRow(id: string, change: (row: ClassRow) => ClassRow) {
    keepPreview();
    setRows(current => current.map(row => row.id === id ? change(row) : row));
    setStatus('');
  }

  function changeCommon(value: string) {
    keepPreview();
    setCommon(value);
    setStatus('');
    setRows(current => current.map(row => row.score.participants === undefined
      ? { ...row, score: { ...row.score, wrongSource: undefined, notFullSource: undefined } }
      : row));
  }

  function changeField(row: ClassRow, field: ScoreField, value: string) {
    let error: string | undefined;
    try {
      const score = editScoreField(row.score, field, value);
      updateRow(row.id, current => ({ ...current, score }));
      setPasteWarnings(warnings.filter(issue => issue.number !== scoreNumber(row.number)));
    } catch (caught) {
      keepPreview();
      error = errorText(caught);
    }
    setInputs(current => ({ ...current, [row.id]: { ...current[row.id], [field]: { text: value, error } } }));
  }

  function finishField(rowId: string, field: ScoreField) {
    if (inputs[rowId]?.[field]?.error) return;
    setInputs(current => ({ ...current, [rowId]: { ...current[rowId], [field]: undefined } }));
  }

  function addSubquestion() {
    const number = scoreNumber(subNumber);
    const parentNumber = /^\d+(?=\(\d+\)$)/.exec(number)?.[0];
    const parents = visibleRows.filter(row => scoreNumber(row.number) === parentNumber);
    if (!parentNumber || parents.length !== 1 || visibleRows.some(row => scoreNumber(row.number) === number)) {
      setFailure('请输入尚未录入的原卷小问，如 18（3）');
      return;
    }
    try {
      keepPreview();
      const next = insertSubquestion(visibleRows, parents[0], number);
      setRows(next);
      setExpanded(next.find(row => row.number === number)!.id);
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
      setPasteWarnings(warnings);
      const message = `已保存 ${measured} 题成绩，收录 ${collected} 题`;
      if (invalidRows.size || warnings.length) setStatus(message + '，其余行请核对。');
      else onComplete(message);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  const wrongLabel = scoreLabel(settings);
  return <section className="class-scores" aria-label="整卷成绩录入" data-class-busy={saving} data-class-dirty={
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
      <label className="class-paste-label">粘贴成绩<textarea value={paste} rows={2} placeholder="题号　错误率　满分　平均分　得分率" onChange={event => {
        setPaste(event.target.value); setPreviewPaste(Boolean(event.target.value.trim())); setPasteWarnings([]); setStatus('');
      }}/></label>
      <details className="class-paste-options"><summary>单列成绩与小问</summary>
        <div className="class-fields">
          <label>单列从<select value={startId} onChange={event => { setStartId(event.target.value); setPreviewPaste(Boolean(paste.trim())); }}>
            {rows.map(row => <option key={row.id} value={row.id}>第 {row.number} 题</option>)}
          </select></label>
          <label>单列指标<select value={field} onChange={event => { setField(event.target.value as ScoreField); setPreviewPaste(Boolean(paste.trim())); }}>
            {fields.map(key => <option key={key} value={key}>{scoreFields[key]}</option>)}
          </select></label>
          <label>小问题号<input size={8} placeholder="18（3）" value={subNumber} onChange={event => setSubNumber(event.target.value)}/></label>
          <button type="button" disabled={!subNumber.trim()} onClick={addSubquestion}>添加小问</button>
        </div>
      </details>
      {warnings.length > 0 && <ul role="alert">{warnings.map(issue => <li key={issue.line}>粘贴第 {issue.line} 行{issue.number && ` · 第 ${issue.number} 题`} · {issue.message}</li>)}</ul>}
      <table aria-label="收录预览" className="class-score-preview">
        <thead><tr><th>题号</th><th>本班成绩</th><th>收录结果</th><th>收录方式</th></tr></thead>
        <tbody>{visibleRows.map(row => {
          const { score } = row;
          const rates = scoreRates(score, settings);
          const issues = scoreIssues(score, settings);
          const resolved = scoreIssues({ ...score, wrongSource: undefined, notFullSource: undefined, lossSource: undefined }, settings)
            .filter(issue => issue.metric && score[sourceKeys[issue.metric]]);
          const included = isCollected(row, settings);
          const saved = savedRows.get(row.id);
          const thresholdChanged = saved && hasScore(saved.score) &&
            collectionReasons(saved.score, session).join() !== collectionReasons(score, settings).join();
          const summary = [
            rates.wrong !== undefined && `${wrongLabel} ${formatPercent(rates.wrong)}`,
            rates.notFull !== undefined && basis === 'wrong' && `未满分率 ${formatPercent(rates.notFull)}`,
            rates.loss !== undefined && `平均失分率 ${formatPercent(rates.loss)}`,
          ].filter(Boolean).join(' · ');
          return <Fragment key={row.id}><tr>
            <th scope="row"><button type="button" className="class-text-button" aria-expanded={expanded === row.id} onClick={() => setExpanded(expanded === row.id ? '' : row.id)}>第 {row.number} 题</button></th>
            <td>{warningsByNumber.get(scoreNumber(row.number)) ?? (summary || (issues.length ? issues[0].message : '未统计'))}</td>
            <td className={included ? 'class-score-included' : undefined}>{invalidRows.has(row.id) ? '待核实' : included ? '将收录' : hasScore(score) ? '仅保存成绩' : '—'}</td>
            <td><select aria-label={`第 ${row.number} 题收录方式`} value={row.decision} onChange={event => {
              const decision = event.target.value as ClassRow['decision'];
              updateRow(row.id, current => ({ ...current, decision }));
            }}>{Object.entries(decisionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></td>
          </tr>{expanded === row.id && <tr><td colSpan={4} className="class-score-details">
            <div className="class-fields" ref={detailFields}>{fields.map(key => <label key={key}>{scoreFields[key]}
              <input data-score-field={key} aria-label={`第 ${row.number} 题 ${scoreFields[key]}`} aria-invalid={Boolean(inputs[row.id]?.[key]?.error)}
                inputMode={key.endsWith('Count') || key === 'participants' ? 'numeric' : 'decimal'} size={7}
                placeholder={key === 'participants' && settings.participants !== undefined ? String(settings.participants) : undefined}
                value={pastedDraft.inputs[row.id]?.[key]?.text ?? scoreFieldText(score, key)}
                onChange={event => changeField(row, key, event.target.value)} onBlur={() => finishField(row.id, key)}
                onKeyDown={event => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  const next = visibleRows[visibleRows.indexOf(row) + 1];
                  if (next) { event.preventDefault(); nextField.current = key; setExpanded(next.id); }
                }}/>
              {inputs[row.id]?.[key]?.error && <small role="alert">{inputs[row.id][key]?.error}</small>}
            </label>)}</div>
            {thresholdChanged && <p>达线状态有变化{row.taught && '，保留已讲评'}</p>}
            {[...issues, ...resolved].map(issue => {
              const metric = issue.metric;
              return <div key={issue.message}>{issue.message} {metric && (['reported','calculated'] as const).map(source =>
                <button type="button" key={source} aria-pressed={score[sourceKeys[metric]] === source}
                  onClick={() => updateRow(row.id, current => ({ ...current, score: { ...current.score, [sourceKeys[metric]]: source } }))}>
                  {source === 'reported' ? '采用表列' : '采用换算'} {formatPercent(issue[source])}
                </button>)}</div>;
            })}
          </td></tr>}</Fragment>;
        })}</tbody>
      </table>
      <div className="class-score-save">
        <button type="button" className="primary" disabled={!configured || saving} onClick={save}>
          {saving ? '正在保存' : `保存 ${measured} 题成绩，收录 ${collected} 题`}
        </button>
        {invalidRows.size > 0 && <small>{invalidRows.size} 行待核实，可先保存其余题目。</small>}
        {status && <span role="status">{status}</span>}
        {failure && <span role="alert">{failure}</span>}
      </div>
    </fieldset>
  </section>;
}
