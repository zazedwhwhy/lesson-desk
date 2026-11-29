import { z } from 'zod';

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional();
const percent = z.number().min(0).max(100).optional();
const precision = z.number().int().min(0).max(12).optional();
const metricSource = z.enum(['reported', 'calculated']).optional();

export const classScoreSchema = z.object({
  wrongCount: count,
  notFullCount: count,
  participants: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  wrongRate: percent,
  wrongRatePrecision: precision,
  notFullRate: percent,
  notFullRatePrecision: precision,
  maxScore: z.number().positive().optional(),
  averageScore: z.number().min(0).optional(),
  averageScorePrecision: precision,
  scoreRate: percent,
  scoreRatePrecision: precision,
  wrongSource: metricSource,
  notFullSource: metricSource,
  lossSource: metricSource,
});

export type ClassScore = z.infer<typeof classScoreSchema>;
/** A skipped count-based row must keep the denominator used when it was measured. */
export function retainCountDenominator(score: ClassScore, previous?: number, next?: number): ClassScore {
  if (previous === undefined || previous === next || score.participants !== undefined) return score;
  if (score.wrongCount === undefined && score.notFullCount === undefined) return score;
  return { ...score, participants: previous };
}
export type ScoreContext = { participants?: number; wrongBasis?: 'wrong' | 'not-full' };
type CollectionSettings = ScoreContext & { wrongThreshold: number; lossThreshold: number | null };
type ScoredRow = { score: ClassScore; decision: 'auto' | 'include' | 'exclude' };

type ScoreIssue =
  | { message: string; metric?: undefined }
  | { message: string; metric: 'wrong' | 'notFull' | 'loss'; reported: number; calculated: number };

const cleanRate = (value: number) => Number(value.toFixed(12));

export function scoreLabel(context: ScoreContext) {
  return context.wrongBasis === 'not-full' ? '未满分率' : '错误率';
}

function scoreEvidence(score: ClassScore, context: ScoreContext) {
  const participants = score.participants ?? context.participants;
  const countRate = (value?: number) => participants && value !== undefined && value <= participants
    ? cleanRate(100 * value / participants)
    : undefined;
  const notFull = countRate(score.notFullCount);
  const wrong = countRate(score.wrongCount);
  const { averageScore, maxScore } = score;
  const achievement = maxScore !== undefined && averageScore !== undefined && averageScore <= maxScore
    ? cleanRate(100 * (averageScore / maxScore))
    : undefined;
  return { participants, notFull, wrong, achievement };
}

function roundingMargin(digits: number | undefined, reported: number) {
  const decimals = digits ?? String(reported).split('.')[1]?.length ?? 0;
  return 0.5 / 10 ** decimals;
}

export function scoreIssues(score: ClassScore, context: ScoreContext = {}): ScoreIssue[] {
  const evidence = scoreEvidence(score, context);
  const issues: ScoreIssue[] = [];
  if (evidence.participants === undefined) {
    if (score.wrongCount !== undefined || score.notFullCount !== undefined
        || score.wrongSource === 'calculated' || score.notFullSource === 'calculated') {
      issues.push({ message: '缺少参与人数，成绩待核实' });
    }
  } else {
    if (score.wrongCount !== undefined && score.wrongCount > evidence.participants) {
      issues.push({ message: '错误人数不能超过参与人数' });
    }
    if (score.notFullCount !== undefined && score.notFullCount > evidence.participants) {
      issues.push({ message: '未满分人数不能超过参与人数' });
    }
  }
  const { averageScore, maxScore } = score;
  if (averageScore !== undefined && maxScore !== undefined && averageScore > maxScore) {
    issues.push({ message: '平均分不能超过满分' });
  }
  if (score.lossSource === 'calculated' || (score.scoreRate === undefined && (maxScore !== undefined || averageScore !== undefined))) {
    if (maxScore === undefined) issues.push({ message: '缺少满分，成绩待核实' });
    if (averageScore === undefined) issues.push({ message: '缺少平均分，成绩待核实' });
  }

  const rates = [
    { metric: 'wrong', label: '错误率', countField: '错误人数', count: score.wrongCount, reported: score.wrongRate, calculated: evidence.wrong, digits: score.wrongRatePrecision, source: score.wrongSource },
    { metric: 'notFull', label: '未满分率', countField: '未满分人数', count: score.notFullCount, reported: score.notFullRate, calculated: evidence.notFull, digits: score.notFullRatePrecision, source: score.notFullSource },
  ] as const;
  for (const rate of rates) {
    const { reported, calculated } = rate;
    if (evidence.participants !== undefined && rate.source === 'calculated' && rate.count === undefined) {
      issues.push({ message: `缺少${rate.countField}，成绩待核实` });
    }
    if (reported !== undefined && calculated !== undefined && !rate.source
        && Math.abs(reported - calculated) > roundingMargin(rate.digits, reported) + 1e-10) {
      issues.push({ metric: rate.metric, message: `${rate.label}与人数换算不一致`, reported, calculated });
    }
  }
  if (score.scoreRate !== undefined && evidence.achievement !== undefined && averageScore !== undefined && maxScore !== undefined && !score.lossSource) {
    const averageMargin = 100 * roundingMargin(score.averageScorePrecision, averageScore) / maxScore;
    const reportedMargin = roundingMargin(score.scoreRatePrecision, score.scoreRate);
    if (Math.abs(score.scoreRate - evidence.achievement) > averageMargin + reportedMargin + 1e-10) {
      issues.push({ metric: 'loss', message: '原表得分率与平均分换算不一致', reported: score.scoreRate, calculated: evidence.achievement });
    }
  }
  return issues;
}

export function scoreRates(score: ClassScore, context: ScoreContext = {}): { wrong?: number; loss?: number; notFull?: number } {
  if (scoreIssues(score, context).length) return {};
  const evidence = scoreEvidence(score, context);
  const notFull = score.notFullSource === 'calculated' ? evidence.notFull : score.notFullRate ?? evidence.notFull;
  const wrong = context.wrongBasis === 'not-full' ? notFull
    : score.wrongSource === 'calculated' ? evidence.wrong : score.wrongRate ?? evidence.wrong;
  const achievement = score.lossSource === 'calculated'
    ? evidence.achievement
    : score.scoreRate ?? evidence.achievement;

  return {
    ...(wrong !== undefined && { wrong }),
    ...(achievement !== undefined && { loss: cleanRate(100 - achievement) }),
    ...(notFull !== undefined && { notFull }),
  };
}

export function hasMeasuredScore(score: ClassScore, context: ScoreContext = {}) {
  const { wrong, notFull, loss } = scoreRates(score, { participants: context.participants });
  return wrong !== undefined || notFull !== undefined || loss !== undefined;
}

export function collectionReasons(score: ClassScore, settings: CollectionSettings) {
  const rates = scoreRates(score, settings);
  const reasons: Array<'wrong' | 'loss'> = [];
  if (rates.wrong !== undefined && rates.wrong >= settings.wrongThreshold) reasons.push('wrong');
  if (rates.loss !== undefined && settings.lossThreshold !== null && rates.loss >= settings.lossThreshold) reasons.push('loss');
  return reasons;
}

export function isCollected(row: ScoredRow, settings: CollectionSettings) {
  if (row.decision === 'exclude' || scoreIssues(row.score, settings).length) return false;
  return row.decision === 'include' || collectionReasons(row.score, settings).length > 0;
}

export const scoreFields = {
  wrongCount: '错误人数',
  participants: '参与人数',
  wrongRate: '错误率',
  notFullCount: '未满分人数',
  notFullRate: '未满分率',
  maxScore: '满分',
  averageScore: '平均分',
  scoreRate: '得分率',
} as const;

export type ScoreField = keyof typeof scoreFields;
const fields = Object.keys(scoreFields) as ScoreField[];
const fieldPrecisions = { wrongRate: 'wrongRatePrecision', notFullRate: 'notFullRatePrecision', averageScore: 'averageScorePrecision', scoreRate: 'scoreRatePrecision' } as const;

export function hasScore(score: ClassScore) {
  return fields.some(field => score[field] !== undefined);
}

export function scoreFieldText(score: ClassScore, field: ScoreField) {
  const value = score[field];
  if (value === undefined) return '';
  const digits = field in fieldPrecisions ? score[fieldPrecisions[field as keyof typeof fieldPrecisions]] : undefined;
  return digits === undefined ? String(value) : value.toFixed(digits);
}

export function editScoreField(score: ClassScore, field: ScoreField, text: string): ClassScore {
  const normalized = text.normalize('NFKC').trim();
  const percentage = field === 'wrongRate' || field === 'notFullRate' || field === 'scoreRate';
  const numeric = percentage ? normalized.replace(/\s*%$/, '') : normalized;
  const fraction = numeric.split('.')[1];
  const value = normalized === '' ? undefined : Number(numeric);
  if ((value !== undefined && !/^(?:\d+(?:\.\d{0,12})?|\.\d{1,12})$/.test(numeric)) || !classScoreSchema.shape[field].safeParse(value).success) {
    throw new Error(`${scoreFields[field]}须为${percentage ? '0–100 的百分比' : field === 'participants' ? '正整数' : field.endsWith('Count') ? '非负整数' : field === 'maxScore' ? '大于 0 的分值' : '非负分值'}`);
  }
  const digitsField = field in fieldPrecisions ? fieldPrecisions[field as keyof typeof fieldPrecisions] : undefined;
  const digits = fraction?.length ?? 0;
  if (score[field] === value && (!digitsField || value === undefined || scoreFieldText(score, field) === value.toFixed(digits))) return score;

  const next = { ...score };
  if (value === undefined) delete next[field];
  else next[field] = value;
  if (digitsField) {
    if (value === undefined) delete next[digitsField];
    else next[digitsField] = digits;
  }
  if (field === 'maxScore' || field === 'averageScore' || field === 'scoreRate') delete next.lossSource;
  if (field === 'wrongCount' || field === 'participants' || field === 'wrongRate') delete next.wrongSource;
  if (field === 'notFullCount' || field === 'participants' || field === 'notFullRate') delete next.notFullSource;
  return next;
}

type ScoreTarget = { id: string; number: string; stem: string; score: ClassScore };
type PasteChange = {
  line: number;
  number: string;
  target: { rowId: string } | { parentId: string; stem: string };
  after: ClassScore;
  fields: Array<{ field: ScoreField; before: string; after: string }>;
};
type PasteIssue = { line: number; number?: string; message: string };
type ScorePaste = { changes: PasteChange[]; issues: PasteIssue[]; unchanged: number };

function pasteTable(content: string) {
  const input = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimEnd();
  const delimiter = input.split('\n', 1)[0].includes('\t') ? '\t' : ',';
  const records: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = line;
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (character === '"' && (quoted || cell === '')) {
      if (quoted && input[index + 1] === '"') {
        cell += '"';
        index++;
      } else quoted = !quoted;
    } else if (!quoted && character === delimiter) {
      cells.push(cell.trim());
      cell = '';
    } else if (!quoted && character === '\n') {
      records.push({ line: start, cells: [...cells, cell.trim()] });
      cells = [];
      cell = '';
      start = line + 1;
    } else cell += character;
    if (character === '\n') line++;
  }
  records.push({ line: start, cells: [...cells, cell.trim()] });
  return { records, unclosedAt: quoted ? start : undefined };
}

type Header = ScoreField | 'number';
const headerNames: Record<Header, string[]> = {
  number: ['题号', '题目编号', '题目', '题序', 'question', 'number'],
  wrongCount: ['错误人数', '答错人数', '错题人数', '错人数', '错误数', '答错数'],
  participants: ['实际参与人数', '参与人数', '实考人数', '参考人数', '应答人数', '实际人数', '作答人数', '总人数'],
  wrongRate: ['错误率', '答错率', '错率', '错误百分比'],
  notFullRate: ['未满分率', '未满分百分比'],
  notFullCount: ['未满分人数', '未得满分人数', '非满分人数'],
  maxScore: ['满分', '题目满分', '总分', '分值', '小题分值'],
  averageScore: ['平均分', '平均得分', '均分'],
  scoreRate: ['得分率', '平均得分率', '得分百分比'],
};

function scoreHeader(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/[\s()%]/g, '');
  return (Object.keys(headerNames) as Header[]).find(field => headerNames[field].includes(normalized));
}

export function scoreNumber(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s/g, '').replace(/^第/, '').replace(/题/g, '');
  const sub = /^(\d+)(?:\((\d+)\)|[.\-](\d+))$/.exec(normalized);
  if (sub) return `${Number(sub[1])}(${Number(sub[2] ?? sub[3])})`;
  if (/^\d+$/.test(normalized)) return String(Number(normalized));
  return normalized;
}

export function findSubquestion(stem: string, index: string) {
  const markers = [...stem.matchAll(/(?<=^|[\s：:。；;？?])[(（]([0-9０-９]+)[)）](?=\s*\S)/g)];
  const position = markers.findIndex(marker => Number(marker[1].normalize('NFKC')) === Number(index));
  if (position < 0) return undefined;
  const marker = markers[position];
  const start = marker.index + marker[0].length;
  const question = stem.slice(start, markers[position + 1]?.index).trim();
  return question ? { stem: question, shared: stem.slice(0, markers[0].index).trim() } : undefined;
}

function scoreTarget(number: string, rows: readonly ScoreTarget[]) {
  const matches = rows.filter(row => scoreNumber(row.number) === number);
  if (matches.length === 1) return { target: { rowId: matches[0].id }, score: matches[0].score };
  if (matches.length > 1) throw new Error('原卷有多个相同题号');
  const sub = /^(\d+)\((\d+)\)$/.exec(number);
  if (sub) {
    const parents = rows.filter(row => scoreNumber(row.number) === sub[1]);
    if (parents.length === 1) {
      const question = findSubquestion(parents[0].stem, sub[2]);
      if (question) return { target: { parentId: parents[0].id, stem: question.stem }, score: {} };
    }
  }
  throw new Error('原卷未找到此题号');
}

export function planScorePaste(content: string, rows: readonly ScoreTarget[], options: { field: ScoreField; startId?: string }): ScorePaste {
  const { records, unclosedAt } = pasteTable(content);
  const first = records[0];
  const headers = first.cells.map(scoreHeader);
  const hasHeader = headers.some(Boolean);
  const numbered = hasHeader && headers.includes('number');
  const result: ScorePaste = { changes: [], issues: [], unchanged: 0 };
  if (!content.trim()) return result;
  const explicitHeaders = headers.filter(Boolean);
  if (new Set(explicitHeaders).size !== explicitHeaders.length) {
    result.issues.push({ line: first.line, message: '表头含有重复的成绩列，请保留一列' });
    return result;
  }
  const input = hasHeader ? records.slice(1) : records;
  const field = headers[0] === 'number' ? options.field : headers[0] ?? options.field;
  const numberIndex = headers.indexOf('number');
  const counts = new Map<string, number>();
  if (numbered) {
    for (const record of input) {
      const number = scoreNumber(record.cells[numberIndex] ?? '');
      counts.set(number, (counts.get(number) ?? 0) + 1);
    }
  }

  const start = options.startId === undefined ? 0 : rows.findIndex(row => row.id === options.startId);
  if (!numbered && (headers.length > 1 || start < 0)) {
    result.issues.push({ line: first.line, message: '粘贴多列时须使用题号表头。粘贴单列时请选择起始题' });
    return result;
  }

  for (const [index, record] of input.entries()) {
    if (!record.cells.some(Boolean)) continue;
    const sequential = rows[start + index];
    const number = numbered ? scoreNumber(record.cells[numberIndex] ?? '') : sequential?.number ?? '';
    try {
      if (record.line === unclosedAt) throw new Error('引号未闭合');
      if (!number) throw new Error(numbered ? '缺少题号' : '超出原卷题目范围');
      if (numbered && counts.get(number)! > 1) throw new Error('粘贴表里有重复题号');
      if (!numbered && record.cells.length !== 1) throw new Error('单列中出现多个字段');
      const match = numbered ? scoreTarget(number, rows) : { target: { rowId: sequential.id }, score: sequential.score };
      let after = match.score;
      const changes: PasteChange['fields'] = [];
      const activeFields = numbered ? headers : [field];
      activeFields.forEach((targetField, column) => {
        const cell = record.cells[column];
        if (!targetField || targetField === 'number' || !cell) return;
        const edited = editScoreField(after, targetField, cell);
        if (edited !== after) {
          changes.push({ field: targetField, before: scoreFieldText(after, targetField), after: scoreFieldText(edited, targetField) });
          after = edited;
        }
      });
      if (changes.length) result.changes.push({ line: record.line, number, target: match.target, after, fields: changes });
      else result.unchanged++;
    } catch (error) {
      result.issues.push({ line: record.line, number: number || undefined, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
