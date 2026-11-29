import { expect, it } from 'vitest';
import { classScoreSchema, collectionReasons, editScoreField, hasMeasuredScore, isCollected, planScorePaste, retainCountDenominator, scoreIssues, scoreRates } from '../src/core/class-scores';

it('keeps the two measured rates distinct and collects a question at the threshold', () => {
  const score = classScoreSchema.parse({ notFullCount: 26, maxScore: 6, averageScore: 4.8 });
  expect(scoreRates(score, { participants: 40 })).toEqual({ loss: 20, notFull: 65 });
  const settings = { participants: 40, wrongBasis: 'not-full', wrongThreshold: 65, lossThreshold: 30 } as const;
  expect(scoreRates(score, settings)).toEqual({ wrong: 65, loss: 20, notFull: 65 });
  expect(isCollected({ score, decision: 'auto' }, settings)).toBe(true);
});

it('matches the four-paper example to the original questions and collects three', () => {
  const rows = ['1', '2', '3', '4'].map(number => ({ id: number, number, stem: '', score: {} }));
  const pasted = planScorePaste('题号\t错误率\t满分\t平均分\t得分率\n3\t42%\n1\t25\n4\t\t10\t6.8\t68%\n2\t48%', rows, { field: 'wrongRate' });
  expect(pasted.issues).toEqual([]);
  expect(pasted.changes.map(change => [change.number, isCollected({ score: change.after, decision: 'auto' }, { wrongThreshold: 40, lossThreshold: 30 })]))
    .toEqual([['3', true], ['1', false], ['4', true], ['2', true]]);
});

it('matches real subquestions independently and reports unresolved sheet rows', () => {
  const rows = [
    { id: 'parent', number: '18', stem: '用原文作答：\n（1）解释原因。\n（3）核对证据。\n（4）说明结论。', score: {} },
    { id: 'next', number: '19', stem: '选出正确选项。', score: {} },
  ];
  const result = planScorePaste('"题号","错率（%）"\r\n第１８题（３）,45.0%\r\n18(2),40\r\n19,0', rows, { field: 'wrongRate' });
  expect(result.changes).toMatchObject([
    { number: '18(3)', target: { parentId: 'parent', stem: '核对证据。' }, after: { wrongRate: 45, wrongRatePrecision: 1 } },
    { number: '19', target: { rowId: 'next' }, after: { wrongRate: 0 } },
  ]);
  expect(result.issues).toEqual([{ line: 3, number: '18(2)', message: '原卷未找到此题号' }]);
});

it('advances sequential scores across blank cells and confirms only changes', () => {
  const rows = ['1', '2', '3', '4'].map(number => ({ id: number, number, stem: '', score: { wrongRate: 48, averageScore: 4 } }));
  const result = planScorePaste('错误率\n48%\n\n0', rows, { field: 'wrongCount', startId: '2' });
  expect(result.unchanged).toBe(1);
  expect(result.changes).toEqual([
    { line: 4, number: '4', target: { rowId: '4' }, after: { wrongRate: 0, wrongRatePrecision: 0, averageScore: 4 }, fields: [{ field: 'wrongRate', before: '48', after: '0' }] },
  ]);
  expect(editScoreField(result.changes[0].after, 'wrongRate', '')).toEqual({ averageScore: 4 });
});

it('retains raw conflicting measures and blocks collection until the teacher chooses', () => {
  const thresholds = { wrongThreshold: 40, lossThreshold: 30 };
  const score = { maxScore: 6, averageScore: 4.8, scoreRate: 60, wrongRate: 42 };
  expect(scoreIssues(score)).toEqual([{ metric: 'loss', message: '原表得分率与平均分换算不一致', reported: 60, calculated: 80 }]);
  expect(isCollected({ score, decision: 'include' }, thresholds)).toBe(false);
  expect(collectionReasons({ ...score, lossSource: 'reported' }, thresholds)).toEqual(['wrong', 'loss']);
  expect(collectionReasons({ ...score, lossSource: 'calculated' }, thresholds)).toEqual(['wrong']);
  expect(scoreRates({ ...score, lossSource: 'calculated' })).toEqual({ wrong: 42, loss: 20 });
});

it('keeps the reported precision, local denominators and raw error definitions', () => {
  const score = { wrongCount: 8, participants: 38, wrongRate: 21.1, notFullRate: 65, maxScore: 6, averageScore: 4.8, scoreRate: 79 };
  expect(scoreRates(score, { participants: 40 })).toEqual({ wrong: 21.1, notFull: 65, loss: 21 });
  expect(scoreRates(score, { participants: 40, wrongBasis: 'not-full' })).toEqual({ wrong: 65, notFull: 65, loss: 21 });
  expect(scoreIssues({ ...score, wrongRate: 21.10, wrongRatePrecision: 2 })).toMatchObject([{ metric: 'wrong' }]);
  expect(scoreIssues({ ...score, participants: 7 })).toEqual([{ message: '错误人数不能超过参与人数' }]);
});

it('leaves partial values pending and distinguishes a recorded zero from participation metadata', () => {
  const settings = { wrongThreshold: 40, lossThreshold: null };
  expect(hasMeasuredScore({ participants: 40 })).toBe(false);
  expect(scoreIssues({ wrongCount: 0 })).toEqual([{ message: '缺少参与人数，成绩待核实' }]);
  expect(scoreIssues({ averageScore: 4 })).toEqual([{ message: '缺少满分，成绩待核实' }]);
  expect(hasMeasuredScore({ wrongCount: 0 }, { participants: 40 })).toBe(true);
  expect(hasMeasuredScore({ scoreRate: 0, maxScore: 6 })).toBe(true);
  expect(hasMeasuredScore({ wrongRate: 0 }, { wrongBasis: 'not-full' })).toBe(true);
  expect(isCollected({ score: { wrongCount: 40 }, decision: 'include' }, settings)).toBe(false);
});

it('does not substitute the reported percent after a chosen count calculation loses its denominator', () => {
  const score = { wrongCount: 5, wrongRate: 80, wrongSource: 'calculated' } as const;
  const settings = { wrongThreshold: 40, lossThreshold: null };
  expect(scoreRates(score, { participants: 10 })).toEqual({ wrong: 50 });
  expect(scoreIssues(score)).toEqual([{ message: '缺少参与人数，成绩待核实' }]);
  expect(isCollected({ score, decision: 'auto' }, settings)).toBe(false);
});

it('在部分保存时为冲突行保留实测分母，其他题可采用新人数', () => {
  const saved = { wrongCount: 14 };
  const retained = retainCountDenominator(saved, 38, 10);
  expect(retained).toEqual({ wrongCount: 14, participants: 38 });
  expect(scoreRates(retained, { participants: 10 }).wrong).toBeCloseTo(36.842);
  expect(retainCountDenominator({ wrongCount: 0, participants: 20 }, 38, 10).participants).toBe(20);
  expect(retainCountDenominator({ wrongRate: 18 }, 38, 10)).toEqual({ wrongRate: 18 });
});
