import { z } from 'zod';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from './class-book';
import { scoreRates } from './class-scores';
import { variantFigureIndices } from './class-lesson';
import { localDay } from './notebook';

const percent = z.number().min(0).max(100);
const participantCount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const questionSnapshotSchema = z.object({
  kind: z.enum(['original', 'variant']),
  versionId: z.string().min(1),
  number: z.string(),
  stem: z.string(),
  material: z.string(),
  answer: z.string(),
  images: z.array(z.string()),
  evidence: z.string(),
  evidenceKind: z.string(),
  evidenceBlock: z.string().optional(),
  condition: z.string().optional(),
  warning: z.string().optional(),
  imageIndex: z.number().int().nonnegative().optional(),
  region: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
  sourceSessionId: z.string().optional(),
  questionImageIndices: z.array(z.number().int().nonnegative()).optional(),
});

const retestScoreSchema = z.object({
  wrongCount: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  participants: participantCount.optional(),
  wrongRate: percent.optional(),
  lossRate: percent.optional(),
});

const resultSchema = z.object({
  id: z.string().min(1),
  rowId: z.string().min(1),
  topic: z.string().trim().min(1),
  question: questionSnapshotSchema,
  score: retestScoreSchema,
  wrongBasis: z.enum(['wrong', 'not-full']).default('wrong'),
  wrongThreshold: percent,
  lossThreshold: percent.nullable().default(null),
  taught: z.boolean(),
  topicCorrections: z.array(z.object({ from: z.string(), to: z.string().trim().min(1), at: z.string() })).default([]),
});

export const classRetestSchema = z.object({
  id: z.string().min(1),
  classId: z.string().min(1),
  sessionId: z.string().min(1),
  subject: z.enum(['english', 'chinese', 'chemistry']),
  term: z.string().trim().min(1),
  date: z.iso.date(),
  participants: participantCount.optional(),
  note: z.string(),
  results: z.array(resultSchema).min(1),
}).superRefine((retest, context) => {
  const resultIds = new Set<string>();
  for (const [index, result] of retest.results.entries()) {
    const denominator = result.score.participants ?? retest.participants;
    const addError = (message: string, field: string) => context.addIssue({ code: 'custom', message, path: ['results', index, field] });
    if (resultIds.has(result.id)) addError('复测成绩标识重复。', 'id');
    resultIds.add(result.id);
    if (result.score.wrongCount === undefined && result.score.wrongRate === undefined && result.score.lossRate === undefined) {
      addError(`第 ${result.question.number} 题缺少实测成绩。`, 'score');
    }
    if (result.score.wrongCount !== undefined && (denominator === undefined || result.score.wrongCount > denominator)) {
      addError(`第 ${result.question.number} 题须填写实际参与人数，且错误人数不能超过参与人数。`, 'score');
    }
    if (result.score.wrongCount !== undefined && result.score.wrongRate !== undefined) {
      addError(`第 ${result.question.number} 题请选择一种错误率录入方式。`, 'score');
    }
    let topic = result.topic;
    for (const correction of result.topicCorrections) {
      if (correction.from !== topic || correction.from === correction.to) addError('复测考点修正与历史记录不一致。', 'topicCorrections');
      topic = correction.to;
    }
  }
});

export type ClassRetest = z.infer<typeof classRetestSchema>;
export type RetestQuestion = z.infer<typeof questionSnapshotSchema>;
export type RetestScore = z.infer<typeof retestScoreSchema>;
export type RetestResult = ClassRetest['results'][number];
type RetestInput = Pick<ClassRetest, 'id' | 'date' | 'term' | 'participants' | 'note'> & {
  results: Pick<RetestResult, 'rowId' | 'topic' | 'taught' | 'question' | 'score'>[];
};

export function createClassRetest(session: ClassSession, input: RetestInput): ClassRetest {
  if (input.date < session.date) throw new RangeError('复测日期不能早于原考试日期。');
  return classRetestSchema.parse({
    ...input,
    classId: session.classId,
    sessionId: session.id,
    subject: session.subject,
    results: input.results.map((result, index) => ({
      ...result,
      id: `${input.id}:${index + 1}`,
      wrongBasis: session.wrongBasis,
      wrongThreshold: session.wrongThreshold,
      lossThreshold: session.lossThreshold,
    })),
  });
}

export function retestTopic(result: RetestResult) {
  return result.topicCorrections.at(-1)?.to ?? result.topic;
}

export function classTopicTaughtBeforeRetest(book: ClassBook, scope: Pick<ClassSession, 'classId' | 'subject'>, topic: string, date: string) {
  return book.sessions.some(session => session.classId === scope.classId && session.subject === scope.subject && session.date <= date &&
    session.rows.some(row => {
      if (row.topic !== topic || !row.taught || !row.taughtAt) return false;
      if (z.iso.date().safeParse(row.taughtAt).success) return row.taughtAt <= date;
      const time = new Date(row.taughtAt);
      return Number.isFinite(time.getTime()) && localDay(time) <= date;
    }));
}

export function completeRetestSchedules(session: ClassSession, retest: ClassRetest, selectedDue: ReadonlyMap<string, string>): ClassSession {
  if (session.id !== retest.sessionId) return session;
  return { ...session, rows: session.rows.map(row => row.due && row.due === selectedDue.get(row.id) &&
    retest.results.some(result => result.rowId === row.id && result.topic === row.topic) ? { ...row, due: '' } : row) };
}

export function classQuestionSnapshot(row: ClassRow, sessionId: string, variant?: PreparedVersion): RetestQuestion {
  const lessonId = row.taughtLessonId ?? row.lessonId;
  const lesson = row.versions.find(version => version.id === lessonId && version.kind === 'lesson' && version.reviewed);
  const evidence = variant ?? lesson;
  return {
    kind: variant ? 'variant' : 'original',
    versionId: variant?.id ?? row.sourceId,
    number: row.number,
    stem: variant?.question ?? row.stem,
    material: variant ? variant.material ?? '' : row.material,
    answer: variant?.answer ?? row.answer,
    images: variant && !variantFigureIndices(variant).length ? [] : row.images,
    questionImageIndices: variant ? variantFigureIndices(variant) : undefined,
    evidence: evidence?.evidence ?? '',
    evidenceKind: evidence?.evidenceKind ?? '',
    evidenceBlock: evidence?.evidenceBlock,
    condition: evidence?.condition,
    warning: evidence?.warning,
    imageIndex: evidence?.imageIndex,
    region: evidence?.region,
    sourceSessionId: sessionId,
  };
}

export function questionFigures(question: RetestQuestion) {
  const indices = question.questionImageIndices ?? (question.kind === 'variant'
    ? (question.imageIndex === undefined ? [] : [question.imageIndex]) : question.images.map((_, index) => index));
  return indices.map(index => ({ index, src: question.images[index] }));
}

type MetricKind = 'wrong' | 'not-full' | 'loss';
export const classMetricLabels: Record<MetricKind, string> = { wrong: '错误率', 'not-full': '未满分率', loss: '平均失分率' };
type TermScope = Pick<ClassSession, 'classId' | 'subject' | 'term'>;
type Thresholds = Pick<ClassSession, 'wrongThreshold' | 'lossThreshold'>;
export type ClassMetric = { kind: MetricKind; rate: number; threshold: number | null; count?: number; participants?: number };
type TimelineItem = {
  id: string;
  eventId: string;
  paperId?: string;
  title: string;
  date: string;
  kind: 'exam' | 'retest';
  topic: string;
  question: RetestQuestion;
  metrics: ClassMetric[];
  taught: boolean;
  typical: string;
  note: string;
  originalTopic?: string;
  topicCorrections?: RetestResult['topicCorrections'];
};

function examMetrics(row: ClassRow, session: ClassSession, thresholds: Thresholds): ClassMetric[] {
  const { wrong, loss, notFull } = scoreRates(row.score, session);
  const wrongBasis = session.wrongBasis ?? 'wrong';
  const participants = row.score.participants ?? session.participants;
  const wrongCount = row.score.wrongSource === 'reported' && row.score.wrongRate !== undefined ? undefined : row.score.wrongCount;
  const notFullCount = row.score.notFullSource === 'reported' && row.score.notFullRate !== undefined ? undefined : row.score.notFullCount;
  const metrics: ClassMetric[] = [];
  if (wrong !== undefined) {
    const count = wrongBasis === 'not-full' ? notFullCount : wrongCount;
    metrics.push({ kind: wrongBasis, rate: wrong, threshold: thresholds.wrongThreshold, count: participants === undefined ? undefined : count, participants });
  }
  if (wrongBasis !== 'not-full' && notFull !== undefined) {
    metrics.push({ kind: 'not-full', rate: notFull, threshold: null, count: participants === undefined ? undefined : notFullCount, participants });
  }
  if (loss !== undefined) metrics.push({ kind: 'loss', rate: loss, threshold: thresholds.lossThreshold, participants });
  return metrics;
}

export function classRetestMetrics(result: RetestResult, retest: ClassRetest, thresholds: Thresholds = result): ClassMetric[] {
  const participants = result.score.participants ?? retest.participants;
  const { wrongCount: count, wrongRate, lossRate } = result.score;
  const rate = wrongRate ?? (count !== undefined && participants !== undefined ? 100 * count / participants : undefined);
  const metrics: ClassMetric[] = [];
  if (rate !== undefined) metrics.push({ kind: result.wrongBasis, rate, count, participants, threshold: thresholds.wrongThreshold });
  if (lossRate !== undefined) metrics.push({ kind: 'loss', rate: lossRate, participants, threshold: thresholds.lossThreshold });
  return metrics;
}

function meetingThreshold(metric: ClassMetric) {
  return metric.threshold !== null && metric.rate >= metric.threshold;
}

function latestEvent(timeline: TimelineItem[], kind: TimelineItem['kind']) {
  const events = timeline.filter(item => item.kind === kind);
  const latest = events.at(-1);
  return latest ? events.filter(item => item.eventId === latest.eventId) : [];
}

function metricTotals(timeline: TimelineItem[]) {
  return (['wrong', 'not-full'] as const).flatMap(kind => {
    const all = timeline.flatMap(item => item.metrics.filter(metric => metric.kind === kind));
    const pairs = all.filter((metric): metric is ClassMetric & { count: number; participants: number } =>
      metric.count !== undefined && metric.participants !== undefined);
    if (pairs.length < 2) return [];
    return [{ kind, covered: pairs.length, total: all.length,
      count: pairs.reduce((sum, metric) => sum + metric.count, 0),
      participants: pairs.reduce((sum, metric) => sum + metric.participants, 0),
    }];
  });
}

export function classTermHistory(book: ClassBook, scope: TermScope, thresholds?: Thresholds) {
  const timelines = new Map<string, TimelineItem[]>();
  const matches = (item: TermScope) => item.classId === scope.classId && item.subject === scope.subject && item.term === scope.term;
  const add = (item: TimelineItem) => {
    if (!item.topic || !item.metrics.length) return;
    const items = timelines.get(item.topic) ?? [];
    items.push(item);
    timelines.set(item.topic, items);
  };

  for (const session of book.sessions.filter(matches)) {
    for (const row of session.rows) {
      add({
        id: `exam:${session.id}:${row.id}`, eventId: session.id, kind: 'exam', paperId: session.paperId,
        date: session.date, title: session.title, topic: row.topic, question: classQuestionSnapshot(row, session.id),
        metrics: examMetrics(row, session, thresholds ?? session), taught: row.taught, typical: row.typical, note: '',
      });
    }
  }
  const sessions = new Map(book.sessions.map(session => [session.id, session]));
  for (const retest of book.retests.filter(matches)) {
    for (const result of retest.results) {
      const topic = retestTopic(result);
      add({
        id: `retest:${result.id}`, eventId: retest.id, kind: 'retest', date: retest.date,
        title: sessions.get(retest.sessionId)?.title ?? '', topic, question: result.question,
        metrics: classRetestMetrics(result, retest, thresholds ?? result),
        taught: topic === result.topic ? result.taught : classTopicTaughtBeforeRetest(book, retest, topic, retest.date),
        typical: '', note: retest.note, originalTopic: result.topic, topicCorrections: result.topicCorrections,
      });
    }
  }

  return [...timelines].map(([topic, timeline]) => {
    timeline.sort((a, b) => a.date.localeCompare(b.date));
    const highExams = timeline.filter(item => item.paperId !== undefined && item.metrics.some(meetingThreshold));
    const highPapers = new Map<string, { title: string; numbers: Set<string> }>();
    const papersByMetric: Record<MetricKind, Set<string>> = { wrong: new Set(), 'not-full': new Set(), loss: new Set() };
    for (const item of highExams) {
      const paperId = item.paperId!;
      const paper = highPapers.get(paperId) ?? { title: item.title, numbers: new Set<string>() };
      paper.numbers.add(item.question.number);
      highPapers.set(paperId, paper);
      for (const metric of item.metrics.filter(meetingThreshold)) papersByMetric[metric.kind].add(paperId);
    }
    const concentrations = [...highPapers].filter(([, value]) => value.numbers.size > 1)
      .map(([paperId, value]) => ({ paperId, title: value.title, numbers: [...value.numbers] }));
    return {
      topic, timeline, concentrations, highPapers: highPapers.size,
      wrongPapers: papersByMetric.wrong.size, notFullPapers: papersByMetric['not-full'].size, lossPapers: papersByMetric.loss.size,
      lastHighDate: highExams.at(-1)?.date ?? '', latestExam: latestEvent(timeline, 'exam'), latestRetest: latestEvent(timeline, 'retest'),
      stillHighAfterTeaching: timeline.filter(item => item.kind === 'retest' && item.taught && item.metrics.some(meetingThreshold)),
      totals: metricTotals(timeline),
    };
  }).sort((a, b) => b.highPapers - a.highPapers || b.lastHighDate.localeCompare(a.lastHighDate) || a.topic.localeCompare(b.topic, 'zh-CN'));
}
