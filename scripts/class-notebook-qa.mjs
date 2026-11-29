import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { _electron as electron } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const results = path.join(root, 'test-results/class-notebook');
const [flag, executableArgument, ...extraArguments] = process.argv.slice(2);
assert.ok(flag === undefined || (flag === '--packaged' && executableArgument && !extraArguments.length),
  '运行方式：node scripts/class-notebook-qa.mjs [--packaged <win-unpacked 下的 Beta 程序路径>]');
const packagedExecutable = executableArgument ? path.resolve(executableArgument) : undefined;
const entry = path.join(root, 'dist-desktop-beta/main.cjs');
const third = '高一（3）班';
const fourth = '高一（4）班';
const attitude = '作者态度判断';
const vocabulary = '词义推断';
const request = '应用文写作中的请求表达';
const teacherNote = '三班有同学把镇长的评价当成作者态度';
const teacherQuestion = '说项目成功的是谁？作者自己觉得，一周的数据够不够下结论？';
const evidence = 'One week of results, however, is hardly enough to call the trial a success.';
const variantOne = 'How does the author assess the library pilot?';
const variantTwo = 'How does the author assess the bus pilot?';
const variantVocabulary = 'What does “sparse” most nearly mean?';
const variantOneMaterial = 'The librarian called the pilot a triumph. The writer says one weekend is too short to be sure.';
const variantVocabularyMaterial = 'The shelves were sparse, with only two books available.';
const variantOneAnswer = 'A. The preview period cannot support a firm judgment.';
const variantVocabularyAnswer = 'A. The shelves hold fewer books than expected.';
const decemberStem = 'What is the writer’s view of the school garden trial?';
const octoberDate = '2026-10-12';
const retestDate = '2026-10-19';
const sizes = [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }];
const tabs = { scores: '录入成绩', lesson: '讲评与变式', retest: '班级复测', term: '期末回看' };

function makePaper(id, title, passages, questions) {
  return {
    schemaVersion: 1, id, title, subject: 'english', example: false,
    updatedAt: '2026-10-12T09:00:00.000Z', sources: [], passages, questions,
    job: { state: 'idle', done: [], errors: {} },
  };
}

function passage(id, title, type, ...paragraphs) {
  return { id, title, type, paragraphs: paragraphs.map((text, index) => ({ id: id + '-' + index, text })) };
}

function question(id, number, material, stem, answer, options = []) {
  return {
    id, number, passageId: material.id, type: material.type, stem, answer, options,
    confirmed: true, stale: false, excluded: false, versions: [],
  };
}

const octoberReading = passage('oct-reading', '阅读 · 镇上的试点项目', 'reading',
  'The town ran a bicycle trial for one week. The mayor called the pilot a success.',
  evidence,
  'The report described the result as tentative, since the trial had only just begun.');
const octoberWriting = passage('oct-writing', '写作 · 向图书馆提出请求', 'writing',
  'Your school library closes at 4 p.m.');
const novemberReading = passage('nov-reading', '阅读 · 河边步道', 'reading',
  'The council welcomed the river path, but the writer wanted evidence from another season.');
const decemberReading = passage('dec-reading', '阅读 · 校园花园', 'reading',
  'The writer welcomes the garden but asks the school to monitor it for a full term.');
const papers = [
  makePaper('class-qa-oct', '十月阅读与写作小测', [octoberReading, octoberWriting], [
    question('oct-q1', '1', octoberReading, 'How long did the town run the bicycle trial?', 'A', ['A. One week.', 'B. One month.']),
    question('oct-q2', '2', octoberReading, 'How does the author view the town bicycle trial?', 'B', ['A. Fully convinced.', 'B. Cautious.', 'C. Uninterested.']),
    question('oct-q3', '3', octoberReading, 'What does “tentative” mean in the report?', 'B', ['A. Permanent.', 'B. Provisional.']),
    question('oct-q4', '4', octoberWriting, 'Write an email asking the librarian to extend the opening hours.', 'I would be grateful if the library could stay open until 5 p.m.'),
  ]),
  makePaper('class-qa-nov', '十一月月考', [novemberReading], [
    question('nov-q7', '7', novemberReading, 'What is the writer’s attitude towards the new river path?\n(1) Which words support your answer?\n(2) What evidence is still needed?', 'The writer is cautious.\n(1) Wanted evidence.\n(2) Another season.'),
  ]),
  makePaper('class-qa-dec', '十二月周测', [decemberReading], [
    question('dec-q5', '5', decemberReading, decemberStem, 'A', ['A. Supportive but cautious.', 'B. Completely opposed.']),
  ]),
];

const octoberScores = '题号\t错误率\t满分\t平均分\t得分率\n1\t25%\t\t\t\n2\t48%\t\t\t\n3\t42%\t\t\t\n4\t\t10\t6.8\t68%';

const target = packagedExecutable ?? entry;
assert.ok((await fs.stat(target)).isFile(), '验收启动目标必须是文件');
await fs.mkdir(results, { recursive: true });
const profile = await fs.mkdtemp(path.join(results, 'profile-'));
const aiCalls = [];
const report = { profile, target, ai: '本机回环 HTTP 模拟 OpenAI 兼容接口', checks: [], screenshots: [], exports: [], errors: [], aiCalls };
let app;
let page;

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const book = () => page.getByRole('dialog', { name: 'AI 班级错题本' });
const lesson = () => book().locator('.class-lesson');
const history = () => book().getByRole('region', { name: '学期回看', exact: true });
const review = number => book().getByRole('region', { name: `核对第 ${number} 题备课内容` });
const tableRow = number => lesson().locator('tbody tr').filter({ has: button(page, `第 ${number} 题`) });
const scoreRow = number => book().getByRole('row').filter({ has: page.getByRole('rowheader', { name: String(number), exact: true }) });
const resultItem = (date, text) => book().locator('.class-history-event').filter({ has: page.locator('summary').filter({ hasText: date }) })
  .locator('details').filter({ has: page.locator('summary').filter({ hasText: text }) });
const passed = description => {
  report.checks.push(description);
  console.log('PASS ' + description);
};

async function visible(locator, message = '应显示指定内容') {
  await locator.waitFor({ state: 'visible' }).catch(error => { throw new Error(message, { cause: error }); });
}

async function contains(locator, content) {
  await visible(locator.filter({ hasText: content }), '未看到 ' + String(content));
}

async function selectedLabel(select, text) {
  await visible(select);
  assert.match(await select.locator('option:checked').textContent(), text);
}

async function openPaper(paper) {
  const link = page.locator('.library-open').filter({ hasText: paper.title });
  if (await button(page, '课件库').isVisible()) await button(page, '课件库').click();
  await link.click();
  const menu = page.locator('.notebook-tools details.notebook-menu');
  await visible(menu);
  if (!await menu.evaluate(element => element.open)) await menu.locator('summary').click();
  await button(page, '录入班级成绩').click();
  await visible(book());
}

async function closeBook() {
  await button(book(), '关闭班级错题本').click();
  await book().waitFor({ state: 'hidden' });
}

async function newSession(date, { name, existing } = {}) {
  if (await button(book(), '新建班级或场次').isVisible()) await button(book(), '新建班级或场次').click();
  const form = book().locator('.class-session-form');
  await visible(form);
  if (name) {
    await form.getByLabel('教学班').selectOption({ label: '新建教学班' });
    await form.getByLabel('班级名称').fill(name);
    await form.getByLabel('届别').fill('2026 级');
  }
  if (existing) await form.getByLabel('教学班').selectOption({ label: existing + ' · 2026 级' });
  await form.getByLabel('考试日期').fill(date);
  assert.equal(await form.getByLabel('学期').inputValue(), '2026–2027学年上学期');
  await button(form, '进入成绩录入').click();
  await visible(book().getByRole('region', { name: '整卷成绩录入' }));
}

async function selectSession(name) {
  const select = book().getByLabel('当前班级与场次');
  const options = await select.locator('option').allTextContents();
  const label = options.find(option => option.startsWith(name + ' · '));
  assert.ok(label, '试卷没有对应班级的场次：' + name);
  await select.selectOption({ label });
  assert.equal(await select.locator('option:checked').textContent(), label);
}

async function tab(section) {
  await button(book().getByRole('navigation', { name: '班级错题本栏目' }), tabs[section]).click();
  await visible(book().locator('.class-tabs button[aria-current="page"]').filter({ hasText: tabs[section] }));
}

async function pasteScores(text, changedRows) {
  await book().getByLabel('粘贴成绩').fill(text);
  await visible(button(book(), `应用 ${changedRows} 题变动`));
}

async function saveScores(measured, collected) {
  const message = `${measured} 题成绩，收录 ${collected} 题`;
  await button(book(), '保存 ' + message).click();
  await contains(book().getByRole('status'), '已保存 ' + message);
  assert.notEqual(await book().getByRole('region', { name: '整卷成绩录入' }).getAttribute('data-class-dirty'),
    'true', '保存有效成绩后不应继续提示有未保存编辑');
}

async function topic(number, name) {
  const row = tableRow(number);
  const input = row.getByLabel(`第 ${number} 题主要考点`, { exact: true });
  await input.fill(name);
  await button(row, '确认').click();
  await button(row, '确认').waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), name);
}

async function selectQuestion(number) {
  await button(tableRow(number), `第 ${number} 题`).click();
  await visible(review(number));
  return review(number);
}

async function adopt(number, type) {
  const detail = await selectQuestion(number);
  const lane = detail.getByRole('region', { name: type === 'lesson' ? '课堂追问与依据' : '同考点变式' });
  if (type === 'variant') await contains(lane, number === 2 ? variantOneAnswer : variantVocabularyAnswer);
  await button(lane, '核对并采用').click();
  await visible(button(tableRow(number), type === 'lesson' ? '讲解已采用' : '变式已采用'));
}

async function selectRetestRows(scores) {
  for (const [number, name] of scores) {
    await book().getByRole('checkbox', { name: `第 ${number} 题 · ${name}`, exact: true }).check();
  }
}

function compactText(text) {
  return text.normalize('NFKC').replace(/\s+/gu, '');
}

function requireStudentContent(text, label) {
  const content = compactText(text);
  for (const expected of [variantOne, variantVocabulary, variantOneMaterial, variantVocabularyMaterial,
    'A. Cautious.', 'B. Certain.', 'A. Scant.', 'B. Crowded.']) {
    assert.ok(content.includes(compactText(expected)), `${label} 缺少所选题面或共用材料：${expected}`);
  }
}

function requireStudentPrivacy(text, label) {
  const content = compactText(text);
  for (const restricted of [teacherNote, teacherQuestion, variantOneAnswer, variantVocabularyAnswer,
    '教师备注', '典型错答', '答案', third, fourth, papers[0].title, papers[0].questions[1].stem, papers[0].questions[2].stem]) {
    assert.ok(!content.includes(compactText(restricted)), `${label} 包含教师资料或场次：${restricted}`);
  }
}

async function inspectPdf(data) {
  assert.equal(data.subarray(0, 5).toString('ascii'), '%PDF-');
  const pdf = await getDocument({ data: new Uint8Array(data) }).promise;
  try {
    const pageTexts = [];
    const pageSizes = [];
    for (let index = 1; index <= pdf.numPages; index++) {
      const sheet = await pdf.getPage(index);
      const { width, height } = sheet.getViewport({ scale: 1 });
      assert.ok(Math.abs(width - 595.28) < 2 && Math.abs(height - 841.89) < 2, `第 ${index} 页不是 A4：${width}×${height}`);
      pageSizes.push([width, height]);
      const parts = await sheet.getTextContent();
      pageTexts.push(parts.items.map(part => part.str ?? '').join(' '));
    }
    assert.ok(pageTexts.length && pageTexts.every(text => text.trim()), 'PDF 为空或出现空白页');
    const text = pageTexts.join('\n');
    requireStudentContent(text, 'PDF');
    for (const [stem, material] of [[variantOne, variantOneMaterial], [variantVocabulary, variantVocabularyMaterial]]) {
      assert.ok(pageTexts.some(text => [stem, material, '作答区'].every(section => compactText(text).includes(compactText(section)))),
        'PDF 应在同一 A4 页排入本题题面、共用材料和作答区');
    }
    assert.equal([...compactText(text).matchAll(/作答区/gu)].length, 2, 'PDF 每题应有一个作答区');
    requireStudentPrivacy(text, 'PDF');
    const metadata = await pdf.getMetadata();
    requireStudentPrivacy(JSON.stringify(metadata.info), 'PDF 元数据');
    return { pages: pdf.numPages, pageSizes, answerSpaces: 2 };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function inspectPptx(data) {
  assert.deepEqual([...data.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const archive = Object.entries(unzipSync(data)).filter(([name]) => name.endsWith('.xml'))
    .map(([name, bytes]) => [name, new DOMParser().parseFromString(strFromU8(bytes), 'application/xml')]);
  const slides = archive.filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/u.test(name));
  const slideText = slides.map(([, xml]) => {
    return Array.from(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 't'), cell => cell.textContent).join(' ');
  });
  assert.ok(slides.length && slideText.every(text => text.trim()), 'PPTX 缺少可编辑幻灯片文字');
  requireStudentContent(slideText.join('\n'), 'PPTX');
  const xmlText = archive.map(([, xml]) => xml.documentElement.textContent);
  requireStudentPrivacy(xmlText.join('\n'), 'PPTX（含隐藏的备注与元数据）');
  return { slides: slides.length };
}

async function exportStudentWorksheet(scores) {
  await selectRetestRows(scores);
  const worksheet = book().locator('.class-worksheet');
  await worksheet.locator(':scope > summary').click();
  for (const [number, expected] of [[2, variantOne], [3, variantVocabulary]]) {
    const preview = worksheet.locator('details').filter({ has: page.locator('summary').filter({ hasText: `第 ${number} 题 · 已采用变式` }) });
    await preview.locator('summary').click();
    await contains(preview, expected);
  }
  const formats = [{ extension: 'pdf', buttonName: '导出学生 PDF', inspect: inspectPdf },
    { extension: 'pptx', buttonName: '导出学生 PPT', inspect: inspectPptx }];
  for (const format of formats) assert.ok(await button(worksheet, format.buttonName).isDisabled());
  await worksheet.getByRole('checkbox', { name: '已核对所选学生题面、材料和配图' }).check();
  await capture('07-student-worksheet', book(), worksheet.getByRole('checkbox', { name: '已核对所选学生题面、材料和配图' }));
  const directory = await fs.mkdtemp(path.join(results, 'worksheet-'));
  for (const { extension, buttonName, inspect } of formats) {
    const file = path.join(directory, 'class-student.' + extension);
    await app.evaluate(({ dialog }, { file, extension }) => {
      const original = dialog.showSaveDialog;
      dialog.showSaveDialog = async (_window, options) => {
        dialog.showSaveDialog = original;
        if (!options.filters?.some(filter => filter.extensions.includes(extension))) throw Error('保存对话框格式不匹配');
        return { canceled: false, filePath: file };
      };
    }, { file, extension });
    await button(worksheet, buttonName).click();
    await contains(worksheet.getByRole('status'), `已导出 ${extension.toUpperCase()} 学生题单。`);
    const data = await fs.readFile(file);
    assert.ok(data.length > 0, '导出的文件为空');
    report.exports.push({ extension, file, bytes: data.length, ...await inspect(data) });
  }
  assert.equal(await book().locator('.class-history-event').count(), 0, '导出题单不能生成实测记录');
  await visible(book().locator('summary').filter({ hasText: /^已核对题单（1）$/u }));
  passed('经真实 Electron 导出学生 PDF 和可编辑 PPTX，校验两道变式题面及材料，无答案、班级、场次或教师备注');
}

async function openFrozenWorksheet() {
  await book().locator('summary').filter({ hasText: /^已核对题单（1）$/u }).click();
  await button(book(), '用这份题单录入结果').click();
  const row = book().getByRole('region', { name: '第 2 题复测成绩', exact: true });
  await row.locator('summary').filter({ hasText: '查看实际用题' }).click();
  await visible(row.getByText(variantOne, { exact: false }));
  assert.equal(await row.getByText(variantTwo, { exact: false }).count(), 0, '冻结题单不能指向后来采用的新变式');
}

async function retest(scores, date, { frozen = false } = {}) {
  if (frozen) await openFrozenWorksheet();
  else {
    await selectRetestRows(scores);
    await button(book(), `录入结果（${scores.length} 题）`).click();
  }
  await book().getByLabel('复测日期').fill(date);
  await book().getByLabel('共同参与人数').fill('38');
  for (const [number, , count] of scores) {
    const row = book().getByRole('region', { name: `第 ${number} 题复测成绩`, exact: true });
    await selectedLabel(row.getByLabel('实际用题'), /变式/u);
    await row.getByLabel('错误人数', { exact: true }).fill(String(count));
  }
  await button(book(), '保存复测结果').click();
  await contains(book().getByRole('status'), `已保存 ${scores.length} 条实测成绩`);
  await book().locator('.class-history-event > summary').filter({ hasText: date }).click();
}

async function capture(name, scope, anchor) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    if (anchor) await anchor.scrollIntoViewIfNeeded();
    const geometry = await scope.evaluate(element => {
      const box = element.getBoundingClientRect();
      return {
        viewport: [innerWidth, innerHeight],
        dialog: [Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)],
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
        dialogOverflow: element.scrollWidth - element.clientWidth,
      };
    });
    assert.ok(geometry.documentOverflow <= 1 && geometry.dialogOverflow <= 1, JSON.stringify(geometry));
    assert.ok(geometry.dialog[0] >= 0 && geometry.dialog[1] >= 0 &&
      geometry.dialog[2] <= size.width && geometry.dialog[3] <= size.height, JSON.stringify(geometry));
    const filename = name + '-' + size.width + '.png';
    await page.screenshot({ path: path.join(results, filename), animations: 'disabled' });
    report.screenshots.push({ filename, ...geometry });
  }
  await page.setViewportSize(sizes[0]);
}

function respondToPreparation(prompt) {
  const marker = '\n输入：';
  const footer = '\n输出必须';
  assert.ok(prompt.includes(marker) && prompt.includes(footer), '模拟接口收到了未知请求');
  const data = JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length, prompt.indexOf(footer)));
  const kind = prompt.includes('班级错题本同考点变式') ? 'variant' : 'lesson';
  const first = !aiCalls.some(call => call.kind === kind && call.number === data.number);
  const basis = (text, block) => ({ evidenceKind: 'quote', evidence: text, evidenceBlock: block,
    warning: '', imageIndex: null, region: null });
  let response;
  if (kind === 'lesson' && data.number === '2') {
    assert.equal(data.teacherObservation, teacherNote, '缺少本班教师备注');
    response = { question: teacherQuestion, ...basis(evidence, 'M2') };
  } else if (kind === 'lesson' && data.number === '4') {
    response = { question: '收件人能从哪条信息判断请求能否实现？', ...basis('Your school library closes at 4 p.m.', 'M1') };
  } else if (kind === 'variant' && data.number === '2') {
    const material = first ? variantOneMaterial
      : 'The mayor praised the new bus route. The writer says two days are too few to judge the pilot.';
    response = { question: (first ? variantOne : variantTwo) + '\nA. Cautious.\nB. Certain.',
      material, answer: first ? variantOneAnswer : 'A', change: '保留作者态度判断，换成另一项试点。', ...basis(material, 'M1') };
  } else if (kind === 'variant' && data.number === '3') {
    response = { question: variantVocabulary + '\nA. Scant.\nB. Crowded.',
      material: variantVocabularyMaterial, answer: variantVocabularyAnswer, change: '保留词义推断，改用图书借阅语境。', ...basis(variantVocabularyMaterial, 'M1') };
  } else throw Error('验收收到未定义的生成任务');
  aiCalls.push({ kind, number: data.number, topic: data.topic });
  return { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(response) } }] };
}

const server = http.createServer(async (incoming, outgoing) => {
  try {
    assert.equal(incoming.method, 'POST');
    assert.equal(incoming.url, '/chat/completions');
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = messages.find(message => message.role === 'user')?.content;
    const response = respondToPreparation(prompt);
    outgoing.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
  } catch (error) {
    report.errors.push('模拟 AI 请求错误：' + error.message);
    outgoing.writeHead(500).end();
  }
});

async function startService() {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function launch() {
  const profileArgument = '--user-data-dir=' + profile;
  const options = packagedExecutable ? { executablePath: packagedExecutable, args: [profileArgument] }
    : { args: [entry, profileArgument] };
  const instance = await electron.launch({ ...options, cwd: root, timeout: 60000 });
  try {
    const window = await instance.firstWindow({ timeout: 25000 });
    const details = await instance.evaluate(({ app: running }) => ({
      path: running.getPath('userData'), title: running.getName(), version: running.getVersion(),
      isolated: running.commandLine.hasSwitch('user-data-dir'), packaged: running.isPackaged,
      appPath: running.getAppPath(), executablePath: process.execPath,
      platform: process.platform, arch: process.arch, electronVersion: process.versions.electron,
    }));
    assert.ok(details.isolated && path.resolve(details.path).toLowerCase() === path.resolve(profile).toLowerCase(),
      '验收仅能读写临时 Electron 配置档');
    assert.equal(details.packaged, Boolean(packagedExecutable));
    if (packagedExecutable) {
      assert.equal((await fs.realpath(details.executablePath)).toLowerCase(), (await fs.realpath(packagedExecutable)).toLowerCase(),
        '实际启动的程序与指定的 Beta 程序不一致');
      assert.equal(path.basename(details.appPath).toLowerCase(), 'app.asar', '已打包版应加载自己的 app.asar');
    }
    const artifactPath = packagedExecutable ? details.appPath : entry;
    const artifact = { path: artifactPath, sha256: await sha256File(artifactPath) };
    if (report.artifact) assert.deepEqual(artifact, report.artifact, '重启前后使用了不同的构建产物');
    report.artifact = artifact;
    report.app = details;
    window.setDefaultTimeout(6500);
    await window.setViewportSize(sizes[0]);
    window.on('pageerror', error => report.errors.push(String(error)));
    window.on('dialog', async dialog => {
      report.errors.push('出现意外的界面确认：' + dialog.message());
      await dialog.dismiss();
    });
    return { instance, window };
  } catch (error) {
    await instance.close();
    throw error;
  }
}

try {
  const baseUrl = await startService();
  ({ instance: app, window: page } = await launch());
  await visible(page.getByRole('heading', { name: '我的课件' }));
  await contains(page.locator('.product-title'), '讲题工作台 Beta');
  await page.evaluate(async ({ syntheticPapers, baseUrl }) => {
    for (const paper of syntheticPapers) {
      const created = await window.desk.invoke('create', paper.title, paper.subject);
      await window.desk.invoke('save', { ...paper, id: created.id });
    }
    await window.desk.invoke('save-settings', {
      provider: 'custom', model: 'class-notebook-qa', baseUrl,
      key: 'synthetic-class-notebook-test',
    });
  }, { syntheticPapers: papers, baseUrl });
  await page.reload();
  await page.clock.setFixedTime(new Date('2026-10-12T12:00:00+08:00'));
  await openPaper(papers[0]);
  await newSession(octoberDate, { name: third });
  await book().getByLabel('平均失分率门槛 %').fill('30');
  await pasteScores(octoberScores, 4);
  const writingPreview = book().getByRole('region', { name: '粘贴预览' }).getByRole('listitem').filter({ hasText: '第 4 题' });
  await contains(writingPreview, '平均失分率 32%');
  await saveScores(4, 3);
  await contains(scoreRow(4), '平均失分率 32%');
  await capture('01-scores', book(), book().getByRole('heading', { name: '收录预览' }));
  passed('十月成绩经一次混合粘贴保存 4 题、入本 3 题');

  await tab('lesson');
  await topic(2, attitude);
  await topic(3, vocabulary);
  await topic(4, request);
  const q2Review = await selectQuestion(2);
  await q2Review.getByLabel('本班典型错答（教师备注）').fill(teacherNote);
  await button(q2Review, '保存教师备注').click();
  await button(q2Review, '保存教师备注').waitFor({ state: 'hidden' });
  for (const name of ['第 2 题重点讲', '第 2 题出变式', '第 3 题出变式', '第 4 题重点讲']) {
    await lesson().getByRole('checkbox', { name, exact: true }).check();
  }
  await contains(lesson().getByRole('group', { name: '确认生成范围' }), '2 份讲解，2 道变式');
  await button(lesson(), '准备所选内容').click();
  for (const [number, label] of [[2, '讲解待核对'], [2, '变式待核对'], [3, '变式待核对'], [4, '讲解待核对']]) {
    await visible(button(tableRow(number), label), `第 ${number} 题应显示${label}`);
  }
  assert.deepEqual(aiCalls, [
    { kind: 'lesson', number: '2', topic: attitude }, { kind: 'variant', number: '2', topic: attitude },
    { kind: 'variant', number: '3', topic: vocabulary }, { kind: 'lesson', number: '4', topic: request },
  ]);
  await capture('02-preparation', book(), lesson().locator('.class-lesson-table'));
  for (const [number, kind] of [[2, 'lesson'], [2, 'variant'], [3, 'variant'], [4, 'lesson']]) await adopt(number, kind);
  passed('一次准备实际经过四次模拟服务请求，保存并核对采用 2 份讲解、2 道变式');

  await button(lesson(), '开始课堂投影').click();
  const projection = page.getByRole('dialog', { name: '班级课堂投影' });
  await contains(projection, '说项目成功的是谁？');
  assert.equal(await projection.getByText(teacherNote, { exact: true }).count(), 0);
  assert.equal(await projection.locator('.class-lesson-data').count(), 0);
  assert.equal(await projection.locator('mark').count(), 0);
  await button(projection, '显示依据').click();
  await contains(projection.locator('mark'), evidence);
  await button(projection, '展示本班数据').click();
  await contains(projection.locator('.class-lesson-data'), /高一（3）班.*第 2 题.*48%/u);
  await capture('03-projection', projection);
  await button(projection, '下一题').click();
  await visible(projection.getByRole('heading', { name: '第 4 题' }));
  await button(projection, '上一题').click();
  await visible(projection.getByRole('heading', { name: '第 2 题' }));
  await button(projection, '已讲，下一题').click();
  await visible(projection.getByRole('heading', { name: '第 4 题' }));
  assert.equal(await projection.locator('.class-lesson-data').count(), 0);
  await button(projection, '结束投影').click();
  await contains(lesson().locator('small').filter({ hasText: '选了 2 道重点题' }), '已讲 1 道，待讲 第 4 题');
  passed('课堂按需揭示原句和本班数据，普通翻页不记进度，只标记第 2 题已讲');

  await tab('retest');
  await page.clock.setFixedTime(new Date('2026-10-19T12:00:00+08:00'));
  const thirdScores = [[2, attitude, 8], [3, vocabulary, 14]];
  await exportStudentWorksheet(thirdScores);
  await retest(thirdScores, retestDate, { frozen: true });
  await contains(resultItem(retestDate, attitude).locator('summary'), /变式复测.*21\.1%.*8\/38/u);
  await contains(resultItem(retestDate, vocabulary).locator('summary'), /变式复测.*36\.8%.*14\/38/u);
  await capture('04-retest', book(), book().locator('.class-history-event'));
  passed('三班一次回填两道变式，历史分别显示 21.1%（8/38）及 36.8%（14/38）');

  await newSession(octoberDate, { name: fourth });
  await pasteScores('题号\t错误率\n2\t61%', 1);
  await saveScores(1, 1);
  await tab('lesson');
  await topic(2, attitude);
  await lesson().getByRole('checkbox', { name: '第 2 题重点讲', exact: true }).check();
  await contains(lesson().locator('small').filter({ hasText: '选了 1 道重点题' }), '已讲 0 道');
  const fourthReview = await selectQuestion(2);
  const fourthLane = fourthReview.getByRole('region', { name: '同考点变式' });
  await fourthLane.locator('summary').filter({ hasText: '查看其他班级已核对版本' }).click();
  const options = fourthLane.getByLabel('版本来源');
  const firstVersion = await options.locator('option').filter({ hasText: third }).getAttribute('value');
  await options.selectOption(firstVersion);
  await button(fourthLane, '采用到本班').click();
  await visible(button(tableRow(2), '变式已采用'));
  assert.equal(await fourthReview.getByLabel('本班典型错答（教师备注）').inputValue(), '');
  await tab('retest');
  await visible(book().getByText('尚未复测', { exact: true }).last());
  await retest([[2, attitude, 6]], retestDate);
  await resultItem(retestDate, attitude).locator('summary').click();
  await visible(resultItem(retestDate, attitude).getByText(variantOne, { exact: false }));
  passed('同一试卷的四班另存成绩、备课与进度，可主动采用并复测三班旧版');

  await selectSession(third);
  await tab('lesson');
  const thirdReview = await selectQuestion(2);
  const thirdLane = thirdReview.getByRole('region', { name: '同考点变式' });
  await button(thirdLane, '重出').click();
  await visible(thirdLane.getByText(variantTwo, { exact: false }));
  await visible(thirdLane.getByText(variantOne, { exact: false }));
  await capture('06-version-comparison', book(), thirdLane.getByRole('heading', { name: '同考点变式' }));
  await button(thirdLane, '核对并采用').click();
  await selectedLabel(thirdLane.getByLabel('查看版本'), /已采用/u);
  await selectSession(fourth);
  await tab('retest');
  await book().locator('.class-history-event > summary').filter({ hasText: retestDate }).click();
  await resultItem(retestDate, attitude).locator('summary').click();
  await visible(resultItem(retestDate, attitude).getByText(variantOne, { exact: false }));
  assert.equal(await resultItem(retestDate, attitude).getByText(variantTwo, { exact: false }).count(), 0);
  passed('三班重出并采用新版后，四班仍能打开实测使用的旧版题面');
  await selectSession(third);
  await closeBook();

  await openPaper(papers[1]);
  await newSession('2026-11-16', { existing: third });
  await pasteScores('题号\t错误率\n7\t45%\n7（1）\t55%', 2);
  await saveScores(2, 2);
  await tab('lesson');
  await topic(7, attitude);
  await topic('7(1)', attitude);
  await closeBook();

  await openPaper(papers[2]);
  await newSession('2026-12-10', { existing: third });
  await pasteScores('题号\t错误率\n5\t18%', 1);
  await saveScores(1, 0);
  await tab('term');
  const pending = history().locator('details').filter({ has: page.locator('summary').filter({ hasText: /^补关联已录成绩的题目/u }) });
  await pending.locator(':scope > summary').click();
  await pending.getByLabel('未关联题目').selectOption({ label: '2026-12-10 · 十二月周测 · 第 5 题' });
  await pending.locator('summary').filter({ hasText: '查看原题' }).click();
  await visible(pending.getByText(decemberStem, { exact: false }));
  await pending.getByLabel('补关联主要考点').fill(attitude);
  await button(pending, '确认关联').click();
  const attitudeTopic = history().locator('.class-history-topic').filter({ has: page.getByText(attitude, { exact: true }) });
  const topicSummary = attitudeTopic.locator(':scope > summary');
  await contains(topicSummary, /2 份试卷曾达线.*跨卷反复高错/u);
  await contains(topicSummary, /最近考试 2026-12-10 第 5 题.*18%/u);
  await contains(topicSummary, /最近复测 2026-10-19 变式.*21\.1%.*8\/38/u);
  await topicSummary.click();
  await contains(attitudeTopic, /本卷集中出错.*十一月月考.*7.*7\(1\)/u);
  await contains(attitudeTopic.locator('li summary').filter({ hasText: '第 7 题' }), '45%');
  const decemberItem = attitudeTopic.locator('li details').filter({ has: page.locator('summary').filter({ hasText: '十二月周测' }) });
  await decemberItem.locator('summary').click();
  await visible(decemberItem.getByText(decemberStem, { exact: false }));
  await capture('05-term', book(), topicSummary);
  passed('期末显示两份不同高错试卷，十一月整题和小问去重，可打开低于门槛的十二月 18% 原题');
  await closeBook();

  await openPaper(papers[0]);
  await selectedLabel(book().getByLabel('当前班级与场次'), /高一（3）班/u);
  await pasteScores('题号\t错误率\n1\t\n2\t35%\n3\t', 1);
  const correction = book().getByRole('region', { name: '粘贴预览' }).getByRole('listitem').filter({ hasText: '第 2 题' });
  await contains(correction, /48\s*→\s*35/u);
  await contains(correction, '达线状态有变化，保留已讲评');
  await saveScores(4, 2);
  await contains(scoreRow(1), '25%');
  await contains(scoreRow(2), '35%');
  await contains(scoreRow(3), '42%');
  await tab('term');
  await contains(topicSummary, '1 份试卷曾达线');
  await topicSummary.click();
  const octoberItem = attitudeTopic.locator('li details').filter({ has: page.locator('summary').filter({ hasText: papers[0].title }) });
  await octoberItem.locator('summary').click();
  await contains(octoberItem, '已讲评');
  await contains(octoberItem, '低于门槛');
  passed('重贴空白保留原分数，修正成 35% 后保留讲评，期末达线试卷从两份变为一份');

  assert.equal(aiCalls.length, 5);
  await app.close();
  app = undefined;
  ({ instance: app, window: page } = await launch());
  await openPaper(papers[0]);
  await selectedLabel(book().getByLabel('当前班级与场次'), /高一（3）班/u);
  await contains(scoreRow(2), '35%');
  await tab('lesson');
  await contains(lesson().locator('small').filter({ hasText: '选了 2 道重点题' }), '已讲 1 道');
  await tab('retest');
  await openFrozenWorksheet();
  await button(book(), '返回题单').click();
  passed('同一题单导出两种格式只保存一份，重出变式及重启后仍可用实测的旧版题单录入');
  await selectSession(fourth);
  await tab('lesson');
  await contains(lesson().locator('small').filter({ hasText: '选了 1 道重点题' }), '已讲 0 道');
  await tab('retest');
  await book().locator('.class-history-event > summary').filter({ hasText: retestDate }).click();
  await resultItem(retestDate, attitude).locator('summary').click();
  await visible(resultItem(retestDate, attitude).getByText(variantOne, { exact: false }));
  passed('关闭并重新启动同一隔离配置档后，恢复原班级，成绩与两班课堂和复测记录仍独立');
  assert.deepEqual(report.errors, []);
  console.log('CLASS NOTEBOOK QA PASS');
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) {
    report.screen = await page.locator('dialog[open]').last().innerText({ timeout: 1000 }).catch(() => undefined);
    report.failureScreenshot = 'failure-' + path.basename(profile) + '.png';
    await page.screenshot({ path: path.join(results, report.failureScreenshot), animations: 'disabled' }).catch(() => {});
  }
  throw error;
} finally {
  if (app) await app.close();
  server.close();
  await fs.writeFile(path.join(results, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
