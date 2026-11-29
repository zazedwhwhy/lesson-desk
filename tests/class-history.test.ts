import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { classQuestionSnapshot, classTermHistory, classTopicTaughtBeforeRetest, completeRetestSchedules, createClassRetest } from '../src/core/class-history';
import type { ClassBook, ClassRow, ClassSession, PreparedVersion } from '../src/core/class-book';
import { ClassRetest } from '../src/ui/ClassRetest';

const october = {
  id: 'october', classId: 'third', paperId: 'oct-paper', title: '十月阅读与写作小测',
  subject: 'english', date: '2026-10-12', term: '2026 秋', wrongThreshold: 40, lossThreshold: 30,
  rows: [],
} as ClassSession;

const original = {
  kind: 'original', versionId: 'original-2', number: '2', stem: 'What is the author’s attitude?',
  material: 'One week of results is hardly enough.', answer: 'Cautious.',
  images: [], evidence: 'hardly enough', evidenceKind: 'text',
} as const;

const sourceRow: ClassRow = {
  id: 'original-2', sourceId: 'q2', number: '2', stem: 'What is the author’s attitude?', material: '', answer: '',
  images: [], topic: '作者态度判断', score: {}, decision: 'auto', versions: [], lessonId: '', taught: false,
  focus: false, practice: false, variantId: '', typical: '', due: '',
};

const classBook = (sessions: ClassSession[]): ClassBook => ({ format: 1, revision: 0, classes: [], sessions, retests: [], corrections: [] });

describe('班级复测', () => {
  it('用整个场次的实际参与人数保存两条独立成绩和实际用题', () => {
    const variant = { ...original, images: [], kind: 'variant' as const, versionId: 'variant-used', stem: 'Is one day of data sufficient?' };
    const record = createClassRetest(october, {
      id: 'retest', date: '2026-10-19', term: october.term, participants: 38, note: '留意转折句',
      results: [
        { rowId: 'original-2', topic: '作者态度判断', taught: true, question: variant, score: { wrongCount: 8 } },
        { rowId: 'original-3', topic: '词义推断', taught: false, question: { ...variant, versionId: 'v-3' }, score: { wrongCount: 14, participants: 35 } },
      ],
    });
    variant.stem = 'The next edit';

    expect(record).toMatchObject({ classId: 'third', sessionId: 'october', note: '留意转折句', participants: 38 });
    expect(record.results).toHaveLength(2);
    expect(record.results[0]).toMatchObject({ question: { versionId: 'variant-used', stem: 'Is one day of data sufficient?' }, score: { wrongCount: 8 } });
    expect(record.results[1].score).toMatchObject({ wrongCount: 14, participants: 35 });
  });

  it('保留实际变式引用的题图和区域，以及规律在题干中的定位', () => {
    const base: PreparedVersion = { id: 'figure-v', createdAt: '2026-10-13', kind: 'variant', question: 'See the diagram.',
      evidence: 'Compare the last two bars.', evidenceKind: 'image', imageIndex: 1, answer: '', change: '', reviewed: true,
      region: { x: 0.2, y: 0.1, width: 0.3, height: 0.4 }, warning: '核对纵轴单位' };
    const row = { ...sourceRow, images: ['file-a', 'file-b'] };
    expect(classQuestionSnapshot(row, october.id, base)).toMatchObject({ images: ['file-a', 'file-b'], imageIndex: 1, region: base.region, warning: '核对纵轴单位' });
    const rule = { ...base, id: 'rule-v', evidenceKind: 'rule' as const, imageIndex: undefined, region: undefined, warning: '',
      condition: '初始温度相同', question: '哪项变化最大？\n初始温度相同', evidenceBlock: 'S2' };
    expect(classQuestionSnapshot(row, october.id, rule)).toMatchObject({ images: [], evidenceBlock: 'S2', condition: '初始温度相同' });
  });

  it('复测记录按一位小数显示结果，只在已定位的题干段标出适用条件', () => {
    const record = createClassRetest(october, { id: 'render', date: '2026-10-19', term: october.term, note: '', participants: 38,
      results: [8, 14].map(wrongCount => ({ rowId: sourceRow.id, topic: sourceRow.topic, taught: true, score: { wrongCount },
        question: { ...original, images: [], material: '初始温度相同', stem: '哪项变化最大？\n第二段：初始温度相同',
          evidence: '控制变量法', evidenceKind: 'rule', evidenceBlock: 'S2', condition: '初始温度相同' },
      })) });
    const book = { ...classBook([october]), retests: [record] };
    const markup = renderToStaticMarkup(createElement(ClassRetest, { session: october, book, onSave: async () => {} }));
    expect(markup).toContain('21.1%（8/38）');
    expect(markup).toContain('36.8%（14/38）');
    expect(markup).toMatch(/第二段：<\/span><mark><span class="math-text">初始温度相同<\/span><\/mark>/u);
    expect(markup.match(/<mark>/gu)).toHaveLength(2);
  });

  it('换考点时只认当前班学科中复测日期之前或当天的实际讲评', () => {
    const actual = '词义推断';
    const date = '2026-10-19';
    const taughtAt = new Date(2026, 9, 19, 0, 30).toISOString();
    const row = { ...sourceRow, taught: true, taughtAt };
    const differentClass = { ...october, id: 'fourth-session', classId: 'fourth', rows: [{ ...row, topic: actual }] };
    const differentSubject = { ...october, id: 'chinese-session', subject: 'chinese' as const, rows: [{ ...row, topic: actual }] };
    const future = { ...october, id: 'next-session', rows: [{ ...row, topic: actual, taughtAt: new Date(2026, 9, 20).toISOString() }] };
    const withoutMatch = [differentClass, differentSubject, future, { ...october, rows: [row] }];
    expect(classTopicTaughtBeforeRetest(classBook(withoutMatch), october, actual, date)).toBe(false);
    const sameClass = { ...october, rows: [{ ...row, topic: actual }] };
    expect(classTopicTaughtBeforeRetest(classBook([...withoutMatch, sameClass]), october, actual, date)).toBe(true);
  });

  it('提前做完也结清所选安排，保留另一次安排和换考点留下的安排', () => {
    const session: ClassSession = { ...october, rows: [
      { ...sourceRow, id: 'completed', due: '2026-10-20' },
      { ...sourceRow, id: 'rescheduled', due: '2026-10-21' },
      { ...sourceRow, id: 'changed-topic', due: '2026-10-20' },
    ] };
    const record = createClassRetest(session, { id: 'early', date: '2026-10-19', term: october.term, note: '', results: session.rows.map(row => ({
      rowId: row.id, question: { ...original, images: [] }, score: { wrongRate: 20 }, taught: false,
      topic: row.id === 'changed-topic' ? '词义推断' : row.topic,
    })) });
    const selectedDue = new Map(session.rows.map(row => [row.id, '2026-10-20']));
    expect(completeRetestSchedules(session, record, selectedDue).rows.map(row => row.due)).toEqual(['', '2026-10-21', '2026-10-20']);
  });
});

describe('学期回看', () => {
  it('沿时间线保留低错试题及各场复测，并将同一份试卷只统计一次', () => {
    const topic = '作者态度判断';
    const row = (number: string, wrongRate: number): ClassRow => ({
      id: `row-${number}`, sourceId: number, number, stem: `第 ${number} 题题面`, material: '', answer: '', images: [],
      topic, score: { wrongRate }, decision: 'auto', versions: [], lessonId: '', taught: false,
      focus: false, practice: false, variantId: '', typical: '', due: '',
    });
    const first = { ...october, rows: [row('2', 48), row('2（1）', 52)] };
    const november = { ...october, id: 'november', paperId: 'nov-paper', date: '2026-11-16', rows: [row('7', 45)] };
    const december = { ...october, id: 'december', paperId: 'dec-paper', date: '2026-12-10', rows: [row('5', 18)] };
    const retest = createClassRetest(first, {
      id: 'retest', date: '2026-10-19', term: october.term, note: '', participants: 38,
      results: [{ rowId: 'row-2', question: { ...original, images: [] }, score: { wrongCount: 8 }, topic, taught: true }],
    });
    const book: ClassBook = { format: 1, revision: 0, classes: [], sessions: [first, november, december], retests: [retest], corrections: [] };
    const scope = { classId: first.classId, term: first.term, subject: first.subject };

    const [history] = classTermHistory(book, scope);
    expect(history).toMatchObject({ topic, highPapers: 2, wrongPapers: 2, lastHighDate: '2026-11-16' });
    expect(history.concentrations).toMatchObject([{ paperId: 'oct-paper', numbers: ['2', '2（1）'] }]);
    expect(history.latestExam).toMatchObject([{ question: { number: '5' }, metrics: [{ rate: 18 }] }]);
    expect(history.latestRetest[0].metrics[0]).toMatchObject({ count: 8, participants: 38 });
    expect(history.latestRetest[0].metrics[0].rate).toBeCloseTo(21.0526, 4);
    expect(history.timeline.map(item => item.date)).toEqual(['2026-10-12', '2026-10-12', '2026-10-19', '2026-11-16', '2026-12-10']);
    expect(history.records.map(group => [group.main.question.number, group.subquestions.map(item => item.question.number)])).toEqual([
      ['2', ['2（1）']], ['2', []], ['7', []], ['5', []],
    ]);
    expect(history.highPaperRecords.map(item => [item.paperId, item.metrics[0].rate])).toEqual([['oct-paper', 48], ['nov-paper', 45]]);
    const [stricter] = classTermHistory(book, scope, { wrongThreshold: 50, lossThreshold: null });
    expect(stricter.highPapers).toBe(1);
    expect(stricter.latestExam[0].metrics[0].rate).toBe(18);
  });

  it('使用原表百分比时，不用冲突人数装饰结果或累计人次', () => {
    const exams: ClassSession[] = [
      { ...october, participants: 40, rows: [{ ...sourceRow, score: { wrongCount: 8, wrongRate: 50, wrongSource: 'reported', notFullCount: 16, notFullRate: 65, notFullSource: 'reported' } }] },
      { ...october, id: 'not-full', wrongBasis: 'not-full', participants: 40,
        rows: [{ ...sourceRow, score: { notFullCount: 16, notFullRate: 65, notFullSource: 'reported' } }] },
      { ...october, id: 'counts', wrongBasis: 'not-full', participants: 40,
        rows: [{ ...sourceRow, score: { notFullCount: 16 } }, { ...sourceRow, id: 'q3', score: { notFullCount: 20 } }] },
    ];
    const [history] = classTermHistory(classBook(exams), october);
    expect(history.timeline[0].metrics).toEqual([
      { kind: 'wrong', rate: 50, threshold: 40, count: undefined, participants: 40 },
      { kind: 'not-full', rate: 65, threshold: null, count: undefined, participants: 40 },
    ]);
    expect(history.timeline[1].metrics[0]).toMatchObject({ kind: 'not-full', rate: 65, count: undefined });
    expect(history.totals).toEqual([{ kind: 'not-full', count: 36, participants: 80, covered: 2, total: 4 }]);
  });
});
