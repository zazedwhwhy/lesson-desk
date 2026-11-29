import { afterEach, expect, it, vi } from 'vitest';
import { registerClassPreparation } from '../src/desktop/class-preparation';
import { defaultSettings } from '../src/core/model';
import { projectionQuestion, recordClassTaught } from '../src/core/class-lesson';
import type { ClassRow, PreparedVersion } from '../src/core/class-book';

const source = {
  sourceId: 'question-2',
  number: '2',
  stem: 'How does the author view the trial?',
  material: 'The mayor called it a success.\nOne week of results, however, is hardly enough.',
  answer: 'The author is cautious.',
  images: [],
  topic: '作者态度判断',
  typical: '有同学把镇长的评价当成作者态度',
};

afterEach(() => vi.unstubAllGlobals());

function mockConnection(response: unknown, status = 200) {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const fetch = vi.fn(async (_url: string, _request: RequestInit) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response) } }] }, { status }));
  vi.stubGlobal('fetch', fetch);
  registerClassPreparation((name, handler) => handlers.set(name, handler), {
    load: async () => { throw new Error('historical snapshot should be enough'); },
  }, async () => ({ s: { ...defaultSettings, baseUrl: 'https://configured.invalid' }, key: 'fixture-key' }));
  return { prepare: handlers.get('class-prepare')!, fetch };
}

it('leaves a source-linked classroom question ready for review after the configured service responds', async () => {
  const { prepare, fetch } = mockConnection({
    question: '说试点成功的是谁？一周的结果够下结论吗？',
    evidenceKind: 'quote', evidence: 'One week of results, however, is hardly enough.',
    evidenceBlock: 'M2', warning: '', imageIndex: null, region: null,
  });
  const output = await prepare({ subject: 'english', kind: 'lesson', row: source });
  expect(output).toMatchObject({ status: 'ready', version: {
    kind: 'lesson', reviewed: false, question: '说试点成功的是谁？一周的结果够下结论吗？',
    evidenceKind: 'quote', evidenceBlock: 'M2', evidence: 'One week of results, however, is hardly enough.',
  } });
  expect(fetch).toHaveBeenCalledWith('https://configured.invalid/chat/completions', expect.objectContaining({ method: 'POST' }));
});

it('retains an out-of-frame image as pending review with no saveable highlight rectangle', async () => {
  const { prepare } = mockConnection({
    question: '哪支导管提供对照？', evidenceKind: 'image', evidence: '图右侧导管', evidenceBlock: '',
    warning: '', imageIndex: 0, region: { x: 0.8, y: 0.8, width: 0.4, height: 0.4 },
  });
  const output = await prepare({ subject: 'chemistry', kind: 'lesson', row: { ...source, images: ['data:image/png;base64,eA=='] } });
  expect(output).toMatchObject({ status: 'ready', version: { warning: expect.stringContaining('超出原图'), region: undefined } });
});

it('validates a variant quote against its new material instead of the archived exam text', async () => {
  const { prepare, fetch } = mockConnection({
    question: 'Why does the reporter withhold judgment?', material: 'The results must be repeated in winter.',
    answer: 'The winter result is unknown.', change: '保留推断态度的考点，将试点时长改为跨季节核验。',
    evidenceKind: 'quote', evidence: 'The results must be repeated in winter.', evidenceBlock: 'M1',
    warning: '', imageIndex: null, region: null,
  });
  const output = await prepare({ subject: 'english', kind: 'variant', row: source });
  expect(output).toMatchObject({ status: 'ready', version: {
    reviewed: false, material: 'The results must be repeated in winter.', evidenceBlock: 'M1', warning: undefined,
  } });
  expect(String(fetch.mock.calls[0][1].body)).not.toContain(source.typical);
});

it('does not manufacture a teaching version on credential rejection', async () => {
  const { prepare } = mockConnection({}, 401);
  await expect(prepare({ subject: 'chinese', kind: 'lesson', row: source })).resolves.toEqual({
    status: 'paused', message: expect.stringContaining('401'),
  });
});

const adopted: PreparedVersion = {
  id: 'v1', createdAt: '2026-11-01T12:00:00Z', kind: 'lesson', reviewed: true,
  question: '一周的结果够下结论吗？', evidenceKind: 'quote', evidence: 'One week of results, however, is hardly enough.',
  evidenceBlock: 'M2', answer: '', change: '',
};
const classRow: ClassRow = {
  ...source, id: 'q2', score: { wrongRate: 48 }, decision: 'auto', focus: true, practice: true,
  taught: false, due: '', versions: [adopted], lessonId: 'v1', variantId: '',
};

it('projects only the archived question and adopted follow-up until the teacher reveals the evidence', () => {
  expect(projectionQuestion(classRow, false)).toEqual({
    id: 'q2', number: '2', stem: source.stem, material: source.material, images: [],
    question: '一周的结果够下结论吗？', evidence: undefined,
  });
  expect(projectionQuestion(classRow, true).evidence).toMatchObject({ block: 'M2', text: 'One week of results, however, is hardly enough.' });
  const pending = { ...classRow, versions: [{ ...adopted, warning: '图表模糊，待核对' }] };
  expect(projectionQuestion(pending, true)).toMatchObject({ question: '一周的结果够下结论吗？', evidence: undefined });
});

it('records the version actually taught once, even when a different version is adopted later', () => {
  const marked = recordClassTaught(classRow, '2026-11-02T08:00:00Z');
  const another = { ...marked, lessonId: 'v2', versions: [...marked.versions, { ...adopted, id: 'v2' }] };
  expect(recordClassTaught(another, '2026-11-03T08:00:00Z')).toMatchObject({
    taught: true, taughtAt: '2026-11-02T08:00:00Z', taughtLessonId: 'v1', lessonId: 'v2',
  });
});
