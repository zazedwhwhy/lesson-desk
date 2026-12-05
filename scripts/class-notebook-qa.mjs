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
const results = path.join(root, 'test-results/class-notebook-ui-beta3');
const [flag, executableArgument, ...extraArguments] = process.argv.slice(2);
assert.ok(flag === undefined || (flag === '--packaged' && executableArgument && !extraArguments.length),
  '运行方式：node scripts/class-notebook-qa.mjs [--packaged <Beta 应用可执行文件路径>]');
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
const evidencePhrases = ['however', 'hardly enough'];
const variantOne = 'How does the author assess the library pilot?';
const variantTwo = 'How does the author assess the bus pilot?';
const variantVocabulary = 'What does “sparse” most nearly mean?';
const variantOneEvidence = 'The writer says one weekend is too short to be sure.';
const variantOneMaterial = 'The librarian called the pilot a triumph. ' + variantOneEvidence;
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
  'The report described the result as tentative, since the trial had only just begun.',
  ...Array.from({length: 12}, (_, index) =>
    `Field note ${index + 1}. The trial team logged weather, traffic and bike counts at the river crossing before comparing the streets with the previous month. Each note was included for context while the council waited for a longer test.`));
const octoberWriting = passage('oct-writing', '写作 · 向图书馆提出请求', 'writing');
const novemberReading = passage('nov-reading', '阅读 · 河边步道', 'reading',
  'The council welcomed the river path, but the writer wanted evidence from another season.');
const decemberReading = passage('dec-reading', '阅读 · 校园花园', 'reading',
  'The writer welcomes the garden but asks the school to monitor it for a full term.');
const papers = [
  makePaper('class-qa-oct', '十月阅读与写作小测', [octoberReading, octoberWriting], [
    question('oct-q1', '1', octoberReading, 'How long did the town run the bicycle trial?', 'A', ['A. One week.', 'B. One month.']),
    question('oct-q2', '2', octoberReading, 'How does the author view the town bicycle trial?', 'B', ['A. Fully convinced.', 'B. Cautious.', 'C. Uninterested.']),
    question('oct-q3', '3', octoberReading, 'What does “tentative” mean in the report?', 'B', ['A. Permanent.', 'B. Provisional.']),
    question('oct-q4', '4', octoberWriting, 'Your school library closes at 4 p.m. Write an email asking the librarian to extend the opening hours.', 'I would be grateful if the library could stay open until 5 p.m.'),
  ]),
  makePaper('class-qa-nov', '十一月月考', [novemberReading], [
    question('nov-q7', '7', novemberReading, 'What is the writer’s attitude towards the new river path?\n(1) Which words support your answer?\n(2) What evidence is still needed?', 'The writer is cautious.\n(1) Wanted evidence.\n(2) Another season.'),
  ]),
  makePaper('class-qa-dec', '十二月周测', [decemberReading], [
    question('dec-q5', '5', decemberReading, decemberStem, 'A', ['A. Supportive but cautious.', 'B. Completely opposed.']),
  ]),
];
const longMaterial = passage('long-reading', '阅读 · 社区地图', 'reading', 'The council published a map of the walking routes.');
const longPaper = makePaper('class-qa-long', '长清单滚动验收', [longMaterial], Array.from({ length: 48 }, (_, index) =>
  question('long-q' + (index + 1), String(index + 1), longMaterial, 'Which route is shown in section ' + (index + 1) + '?', 'A',
    ['A. A walking route.', 'B. A flight route.'])));

const octoberScores = '题号\t错误率\t满分\t平均分\t得分率\n1\t25%\t\t\t\n2\t48%\t\t\t\n3\t42%\t\t\t\n4\t\t10\t6.8\t68%';

const target = packagedExecutable ?? entry;
assert.ok((await fs.stat(target)).isFile(), '验收启动目标必须是文件');
await fs.mkdir(results, { recursive: true });
const report = { target, ai: '本机回环 HTTP 模拟 OpenAI 兼容接口', runs: [] };
let run;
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
const term = () => book().getByRole('region', { name: '学期回看', exact: true });
const termDetail = () => book().getByRole('region', { name: '考点回看', exact: true });
const historicalReader = () => book().getByRole('region', { name: '历史题面', exact: true });
const reader = () => book().getByRole('region', { name: '备课读题', exact: true });
const retestPage = () => book().getByRole('region', { name: '班级复测', exact: true });
const worksheet = () => book().getByRole('region', { name: '学生讲义', exact: true });
const scoresTable = () => book().getByRole('table', { name: '收录预览' });
const lessonTable = () => lesson().getByRole('table', { name: '整卷清单' });
const tableRow = number => lessonTable().getByRole('row').filter({ has: button(page, `第 ${number} 题`) });
const scoreRow = number => scoresTable().getByRole('row').filter({ has: button(page, `第 ${number} 题`) });
const passed = (group, description) => {
  run.checks.push({ group, description });
  console.log(`PASS ${run.size.width} × ${run.size.height} ${description}`);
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

async function openProject(paper) {
  const link = page.locator('.library-open').filter({ hasText: paper.title });
  if (await button(page, '课件库').isVisible()) await button(page, '课件库').click();
  await link.click();
}

async function openBook(label) {
  const menu = page.locator('.notebook-tools details.notebook-menu');
  await visible(menu);
  if (!await menu.evaluate(element => element.open)) await menu.locator('summary').click();
  await button(page, label).click();
  await visible(book());
}

async function openPaper(paper) {
  await openProject(paper);
  await openBook('录入班级成绩');
}

async function leave(location = '返回试卷') {
  await button(book(), location).click();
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

async function pasteScores(text) {
  await book().getByLabel('粘贴成绩').fill(text);
  await visible(scoresTable());
}

async function saveScores(measured, collected) {
  const message = `${measured} 题成绩，收录 ${collected} 题`;
  await button(book(), '保存 ' + message).click();
  await visible(lessonTable(), '保存后应直接进入这份试卷的整卷清单');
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
  await visible(reader());
  assert.equal(await lessonTable().isVisible(), false, '教师题面应独占工作区，清单留在来处');
  return reader();
}

async function returnToList() {
  await button(reader(), '返回清单').click();
  await visible(lessonTable());
}

async function onScreen(locator) {
  await visible(locator);
  const box = await locator.boundingBox();
  assert.ok(box && box.y >= 0 && box.y < run.size.height && box.x >= 0 && box.x < run.size.width,
    `预期内容应出现在此窗口的可视区域：${JSON.stringify(box)}`);
}

async function scrollPosition(locator) {
  return locator.evaluate(element => element.scrollTop);
}

async function scrollReadingPane(locator) {
  await locator.hover();
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(element => element?.scrollTop > 40, await locator.elementHandle());
  return scrollPosition(locator);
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

function requireStudentPrivacy(text, label, { classroom = false } = {}) {
  const content = compactText(text);
  const teacherFields = [teacherNote, variantOneAnswer, variantVocabularyAnswer, '教师备注', '典型错答', '参考答案', '教师版', fourth];
  const worksheetFields = [teacherQuestion, '答案', '依据', third, papers[0].title,
    '48%', '42%', papers[0].questions[1].stem, papers[0].questions[2].stem];
  for (const restricted of classroom ? teacherFields : [...teacherFields, ...worksheetFields]) {
    assert.ok(!content.includes(compactText(restricted)), `${label} 包含教师资料或场次：${restricted}`);
  }
}

async function verifyProjectionCover(projection) {
  const cover = await projection.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return {
      spansWidth: bounds.left <= 1 && bounds.right >= document.documentElement.clientWidth - 1,
      spansBottom: bounds.bottom >= innerHeight - 1,
      backdrop: getComputedStyle(element, '::backdrop').backgroundColor,
      coversWorkspace: [[1, 1], [innerWidth - 2, 1], [1, innerHeight - 2], [innerWidth - 2, innerHeight - 2]]
        .every(([x, y]) => {
          const node = document.elementFromPoint(x, y);
          return node === element || element.contains(node);
        }),
    };
  });
  assert.ok(cover.spansWidth && cover.spansBottom && cover.coversWorkspace && /^rgb\(/u.test(cover.backdrop),
    `投屏应以不透明背景覆盖教师工作区：${JSON.stringify(cover)}`);
  run.projectionCover = cover;
}

async function verifyEvidenceHighlights(scope) {
  await contains(scope.locator('mark'), evidence);
  assert.deepEqual(await scope.locator('mark strong').allTextContents(), evidencePhrases);
}

async function inspectPdf(data, sheetName) {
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
    assert.ok(compactText(text).includes(compactText(sheetName)), 'PDF 页首应印出工作区的题单编号');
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

function inspectPptx(data, sheetName) {
  assert.deepEqual([...data.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const archive = Object.entries(unzipSync(data)).filter(([name]) => name.endsWith('.xml'))
    .map(([name, bytes]) => [name, new DOMParser().parseFromString(strFromU8(bytes), 'application/xml')]);
  const slides = archive.filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/u.test(name));
  const slideText = slides.map(([, xml]) => {
    return Array.from(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 't'), cell => cell.textContent).join(' ');
  });
  assert.ok(slides.length && slideText.every(text => text.trim()), 'PPTX 缺少可编辑幻灯片文字');
  requireStudentContent(slideText.join('\n'), 'PPTX');
  assert.ok(compactText(slideText[0]).includes(compactText(sheetName)), 'PPTX 首张应写同一个题单编号');
  const xmlText = archive.map(([, xml]) => xml.documentElement.textContent);
  requireStudentPrivacy(xmlText.join('\n'), 'PPTX（含隐藏的备注与元数据）');
  return { slides: slides.length };
}

async function exportStudentWorksheet(scores) {
  await selectRetestRows(scores);
  await retestPage().getByRole('button', { name: /^核对学生题单/u }).click();
  const handout = worksheet();
  await visible(handout);
  const index = book().getByRole('navigation', { name: '题单目录' });
  for (const [number, expected] of [[2, variantOne], [3, variantVocabulary]]) {
    await index.getByRole('button', { name: new RegExp(`^第 ${number} 题.*变式.*第 1 版`, 'u') }).click();
    await onScreen(handout.getByText(expected, { exact: false }));
  }
  const studentText = await handout.innerText();
  requireStudentContent(studentText, '学生讲义预览');
  requireStudentPrivacy(studentText, '学生讲义预览');
  const formats = [{ extension: 'pdf', buttonName: '导出 PDF', inspect: inspectPdf },
    { extension: 'pptx', buttonName: '导出 PPT', inspect: inspectPptx }];
  for (const format of formats) assert.ok(await button(book(), format.buttonName).isDisabled());
  const confirm = book().getByRole('checkbox', { name: /已核对.*(?:题面|学生讲义)/u });
  await confirm.check();
  assert.equal(await confirm.evaluate(input => getComputedStyle(input.closest('label')).flexDirection), 'row');
  const sheetTitle = handout.getByRole('heading', { name: /^复测题单 \d+$/u });
  const sheetName = (await sheetTitle.innerText()).trim();
  await capture('07-student-worksheet', book());
  const directory = await fs.mkdtemp(path.join(run.output, 'worksheet-'));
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
    await button(book(), buttonName).click();
    await contains(retestPage().getByRole('status'), new RegExp(`已导出.*${extension === 'pdf' ? 'PDF' : 'PPT'}`, 'u'));
    await visible(sheetTitle);
    assert.equal((await sheetTitle.innerText()).trim(), sheetName);
    const data = await fs.readFile(file);
    assert.ok(data.length > 0, '导出的文件为空');
    run.exports.push({ extension, file, bytes: data.length, sheetName, ...await inspect(data, sheetName) });
  }
  await button(book(), '返回本场题单').click();
  await onScreen(sheetRow(sheetName));
  assert.equal(await sheetRow(sheetName).count(), 1, '相同内容的 PDF 和 PPT 应归同一编号');
  assert.equal(await retestPage().getByText('21.1%', { exact: false }).count(), 0, '导出题单不能生成实测记录');
  return sheetName;
}

function sheetRow(sheetName) {
  return retestPage().getByRole('listitem').filter({ hasText: sheetName }).filter({ has: button(page, '录入结果') });
}

function retestRow(number) {
  return book().getByRole('region', { name: `第 ${number} 题复测成绩`, exact: true });
}

async function openFrozenWorksheet(sheetName) {
  await button(sheetRow(sheetName), '录入结果').click();
  const form = book().getByRole('form', { name: '录入复测结果' });
  await contains(form, sheetName);
  await contains(form, third);
  const row = retestRow(2);
  await row.locator('summary').first().click();
  await visible(row.locator('.class-retest-question').getByText(variantOne, { exact: true }));
  assert.equal(await row.locator('.class-retest-question').getByText(variantTwo, { exact: true }).count(), 0,
    '冻结题单不能指向后来采用的新变式');
  await row.locator('summary').first().click();
  return form;
}

async function fillRetest(form, date, [firstCount, secondCount]) {
  await form.getByLabel('实测日期').fill(date);
  await form.getByLabel('共同参与人数').fill('38');
  const first = retestRow(2).getByLabel('错误人数', { exact: true });
  const second = retestRow(3).getByLabel('错误人数', { exact: true });
  await first.fill(String(firstCount));
  await first.press('Enter');
  assert.equal(await second.evaluate(element => document.activeElement === element), true, '回车应定位到下一题错误人数');
  await page.keyboard.insertText(String(secondCount));
  for (const [number, input, count] of [[2, first, firstCount], [3, second, secondCount]]) {
    const rate = ((count / 38) * 100).toFixed(1);
    await contains(retestRow(number).locator('output'), new RegExp(`${rate.replace('.', '\\.')}%.*${count}/38`, 'u'));
    await retestRow(number).locator('summary').first().click();
    await retestRow(number).locator('summary').first().click();
    assert.equal(await input.inputValue(), String(count), '展开和收起实际题面后保留这行输入');
  }
  await capture('08-retest-entry-' + date, book());
  await button(form, '保存 2 题复测结果').click();
  await contains(book().getByRole('status'), /已保存.*2.*(?:实测|复测)/u);
}

async function capture(name, scope, anchor) {
    const size = run.size;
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
    assert.deepEqual(geometry.viewport, [size.width, size.height]);
    assert.ok(geometry.documentOverflow <= 1 && geometry.dialogOverflow <= 1, JSON.stringify(geometry));
    assert.ok(geometry.dialog[0] >= 0 && geometry.dialog[1] >= 0 &&
      geometry.dialog[2] <= size.width && geometry.dialog[3] <= size.height, JSON.stringify(geometry));
    const filename = name + '.png';
    await page.screenshot({ path: path.join(run.output, filename), animations: 'disabled' });
    run.screenshots.push({ filename, ...geometry });
}

function respondToPreparation(prompt) {
  const marker = '\n输入：';
  const footer = '\n输出必须';
  assert.ok(prompt.includes(marker) && prompt.includes(footer), '模拟接口收到了未知请求');
  const data = JSON.parse(prompt.slice(prompt.indexOf(marker) + marker.length, prompt.indexOf(footer)));
  const kind = prompt.includes('班级错题本同考点变式') ? 'variant' : 'lesson';
  const first = !run.aiCalls.some(call => call.kind === kind && call.number === data.number);
  const basis = (text, block) => ({ evidenceKind: 'quote', evidence: text, evidenceBlock: block,
    warning: '', imageIndex: null, region: null });
  let response;
  if (kind === 'lesson' && data.number === '2') {
    assert.equal(data.teacherObservation, teacherNote, '缺少本班教师备注');
    response = { question: teacherQuestion, ...basis(evidence, 'M2'), evidencePhrases };
  } else if (kind === 'lesson' && data.number === '4') {
    response = { question: '收件人能从哪条信息判断请求能否实现？', ...basis('Your school library closes at 4 p.m.', 'S1') };
  } else if (kind === 'variant' && data.number === '2') {
    const material = first ? variantOneMaterial
      : 'The mayor praised the new bus route. The writer says two days are too few to judge the pilot.';
    response = { question: (first ? variantOne : variantTwo) + '\nA. Cautious.\nB. Certain.',
      material, answer: first ? variantOneAnswer : 'A', change: '保留作者态度判断，换成另一项试点。', ...basis(first ? variantOneEvidence : material, 'M1') };
  } else if (kind === 'variant' && data.number === '3') {
    response = { question: variantVocabulary + '\nA. Scant.\nB. Crowded.',
      material: variantVocabularyMaterial, answer: variantVocabularyAnswer, change: '保留词义推断，改用图书借阅语境。', ...basis(variantVocabularyMaterial, 'M1') };
  } else throw Error('验收收到未定义的生成任务');
  run.aiCalls.push({ kind, number: data.number, topic: data.topic });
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
    run.errors.push('模拟 AI 请求错误：' + error.message);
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
  const { profile, size } = run;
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
    run.app = details;
    window.setDefaultTimeout(6500);
    await window.setViewportSize(size);
    window.on('pageerror', error => run.errors.push(String(error)));
    window.on('dialog', async dialog => {
      run.errors.push('出现意外的界面确认：' + dialog.message());
      await dialog.dismiss();
    });
    return { instance, window };
  } catch (error) {
    await instance.close();
    throw error;
  }
}

const teacherArticle = name => reader().getByRole('article', { name, exact: true });
const lessonProgress = () => lesson().locator('.class-lesson-progress');
const timeline = () => termDetail().getByRole('list', { name: attitude + '成绩时间轴' });

async function openSummary(scope, text) {
  const summary = scope.locator('summary').filter({ hasText: text });
  if (!(await summary.evaluate(element => element.parentElement.open))) await summary.click();
}

async function rightFromResult(number, label) {
  await button(tableRow(number), label).click();
  await visible(reader());
  return teacherArticle('变式');
}

async function navRestored(locator) {
  await onScreen(locator);
  assert.equal(await locator.evaluate(element => element === document.activeElement), true, '返回后焦点应回到原来一行');
}

async function worksheetResults(sheetName, date, rating, copy, secondRating = /36\.8%.*14\/38/u) {
  if (!(await worksheet().isVisible())) await button(sheetRow(sheetName), '查看题单').click();
  await openSummary(book(), /^历史记录/u);
  const eventSummary = book().locator('summary').filter({ hasText: new RegExp(date + '.*2 题', 'u') });
  if (!(await eventSummary.evaluate(element => element.parentElement.open))) await eventSummary.click();
  const event = eventSummary.locator('..');
  for (const [metric, stem] of [[rating, copy], [secondRating, variantVocabulary]]) {
    const summary = event.locator('summary').filter({ hasText: metric });
    await summary.click();
    await visible(summary.locator('..').locator('.class-retest-question').getByText(stem, { exact: true }));
  }
}

async function exitWorksheet() {
  await button(book(), '返回本场题单').click();
  await visible(retestPage());
}

async function longListReturnsToRow() {
  await leave();
  await openPaper(longPaper);
  await newSession(octoberDate, { existing: third });
  const numbers = Array.from({ length: 22 }, (_, index) => 27 + index);
  await pasteScores('题号\t错误率\n' + numbers.map(number => number + '\t50%').join('\n'));
  await saveScores(numbers.length, numbers.length);
  await lesson().getByRole('combobox', { name: /^筛选/u }).selectOption({ label: '整卷' });
  const list = lesson().locator('[data-lesson-list]');
  const anchor = button(tableRow(33), '第 33 题');
  await anchor.scrollIntoViewIfNeeded();
  const topBefore = await scrollPosition(list);
  const yBefore = (await anchor.boundingBox()).y;
  assert.ok(topBefore > 100, '长清单目标行应需要真实的纵向滚动');
  await selectQuestion(33);
  await onScreen(teacherArticle('原题与追问').getByText('Which route is shown in section 33?', { exact: true }));
  await returnToList();
  await navRestored(anchor);
  assert.ok(Math.abs(await scrollPosition(list) - topBefore) < 4, '清单滚动位置未恢复');
  assert.ok(Math.abs((await anchor.boundingBox()).y - yBefore) < 4, '第 33 题相对位置未恢复');
  await capture('13-list-scroll-restored', book());
  passed('长清单', '48 题清单在非零滚动位置打开第 33 题，返回后焦点、滚动量和相对坐标均恢复');
  const mapTopic = '步行路线定位';
  for (const number of numbers) await topic(number, mapTopic);
  await tab('term');
  await button(term(), mapTopic).click();
  const late = termDetail().getByRole('list', { name: mapTopic + '成绩时间轴' })
    .getByRole('button', { name: /第 46 题.*50%/u });
  await late.scrollIntoViewIfNeeded();
  const timelineTop = await scrollPosition(termDetail());
  const timelineY = (await late.boundingBox()).y;
  assert.ok(timelineTop > 100, '长时间轴目标行应需要真实纵向滚动');
  await late.click();
  await onScreen(historicalReader().getByText('Which route is shown in section 46?', { exact: true }));
  await button(historicalReader(), '返回考点回看').click();
  await navRestored(late);
  assert.ok(Math.abs(await scrollPosition(termDetail()) - timelineTop) < 4, '时间轴纵向位置未恢复');
  assert.ok(Math.abs((await late.boundingBox()).y - timelineY) < 4, '第 46 题在时间轴中的相对位置未恢复');
  await capture('14-timeline-scroll-restored', book());
  await button(termDetail(), '返回考点清单').click();
  passed('长时间轴', '22 条成绩的时间轴在非零滚动处打开第 46 题，返回后仍在原行与原相对位置');
}

async function runChecks(baseUrl) {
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
  }, { syntheticPapers: [...papers, longPaper], baseUrl });
  await page.reload();
  await page.clock.setFixedTime(new Date('2026-10-12T12:00:00+08:00'));

  await openProject(papers[0]);
  const teach = button(page, '教学讲义');
  if (await teach.getAttribute('aria-current') !== 'page') await teach.click();
  await page.locator('.question-link').filter({ hasText: '第 2 题' }).click();
  const originalMaterial = page.locator('article.reading');
  const originalQuestion = page.locator('#q-oct-q2');
  await originalQuestion.scrollIntoViewIfNeeded();
  const sourceScroll = await scrollReadingPane(originalMaterial);
  const originalQuestionY = Math.round((await originalQuestion.boundingBox()).y);
  await openBook('录入班级成绩');
  await newSession(octoberDate, { name: third });
  await contains(book().getByRole('heading', { level: 2 }).first(), third);
  await book().getByLabel('平均失分率门槛 %').fill('30');
  await pasteScores(octoberScores);
  for (const [number, rate, collection] of [[1, '25%', '仅保存成绩'], [2, '48%', '将收录'],
    [3, '42%', '将收录'], [4, '平均失分率 32%', '将收录']]) {
    await contains(scoreRow(number).getByRole('cell').filter({ hasText: rate }), rate);
    await contains(scoreRow(number), collection);
  }
  const fullMark = book().getByLabel('第 4 题 满分', { exact: true });
  assert.equal(await fullMark.isVisible(), false);
  await button(scoreRow(4), '第 4 题').click();
  assert.equal(await fullMark.inputValue(), '10');
  assert.equal(await book().getByLabel('第 4 题 平均分', { exact: true }).inputValue(), '6.8');
  await button(scoreRow(4), '第 4 题').click();
  const decision = scoreRow(1).getByLabel('第 1 题收录方式');
  await decision.selectOption('include');
  await visible(button(book(), '保存 4 题成绩，收录 4 题'));
  await decision.selectOption('auto');
  await onScreen(button(book(), '保存 4 题成绩，收录 3 题'));
  await capture('01-score-preview', book());
  await saveScores(4, 3);
  await topic(2, attitude);
  await topic(3, vocabulary);
  await topic(4, request);
  await selectQuestion(2);
  const materialReader = teacherArticle('共用材料与原题图');
  const questionReader = teacherArticle('原题与追问');
  await onScreen(questionReader.getByText(papers[0].questions[1].stem, { exact: true }));
  await openSummary(questionReader, '本班备注');
  await questionReader.getByLabel('本班典型错答').fill(teacherNote);
  await button(questionReader, '保存教师备注').click();
  await button(questionReader, '保存教师备注').waitFor({ state: 'hidden' });
  const directory = reader().getByRole('navigation', { name: '题目目录' });
  if (!(await directory.isVisible())) await button(reader(), '切换题目目录').click();
  await button(reader(), '切换题目目录').click();
  assert.equal(await directory.isVisible(), false);
  await button(reader(), '切换题目目录').click();
  const font = reader().getByRole('slider', { name: '字号' });
  const originalFont = await font.inputValue();
  await font.press('ArrowRight');
  assert.equal(Number(await font.inputValue()), Number(originalFont) + 1);
  await font.press('ArrowLeft');
  const readingScroll = await scrollReadingPane(materialReader);
  await button(directory, '第 3 题').click();
  await onScreen(questionReader.getByText(papers[0].questions[2].stem, { exact: true }));
  assert.ok(Math.abs(await scrollPosition(materialReader) - readingScroll) < 4, '同篇切题应保留左页滚动位置');
  await returnToList();
  for (const name of ['第 2 题重点讲', '第 2 题出变式', '第 3 题出变式', '第 4 题重点讲']) {
    await lessonTable().getByRole('checkbox', { name, exact: true }).check();
  }
  await contains(lesson(), /2 份讲解\s*·\s*2 道变式/u);
  await button(lesson(), '准备所选内容').click();
  for (const [number, label] of [[2, '讲解待核对'], [2, '变式待核对'], [3, '变式待核对'], [4, '讲解待核对']]) {
    await visible(button(tableRow(number), label));
  }
  assert.deepEqual(run.aiCalls, [
    { kind: 'lesson', number: '2', topic: attitude }, { kind: 'variant', number: '2', topic: attitude },
    { kind: 'variant', number: '3', topic: vocabulary }, { kind: 'lesson', number: '4', topic: request },
  ]);
  await capture('02-lesson-list', book());
  passed(1, '整卷粘贴 4 成绩、3 入本，一次准备 2 讲解和 2 变式，题面首屏可读');

  const filter = lesson().getByRole('combobox', { name: /^筛选/u });
  const sort = lesson().getByRole('combobox', { name: /^排序/u });
  await filter.selectOption({ label: '待核对' });
  await sort.selectOption({ label: '错误率从高到低' });
  const list = lesson().locator('[data-lesson-list]');
  const listScroll = await scrollPosition(list);
  await selectQuestion(2);
  await contains(questionReader, /第 2 题.*作者态度判断.*本班错误率 48%/su);
  await button(questionReader, '显示依据').click();
  await onScreen(materialReader.locator('[data-evidence="true"]').filter({ hasText: evidence }));
  await verifyEvidenceHighlights(materialReader);
  await onScreen(questionReader.getByText(teacherQuestion, { exact: true }));
  await capture('03-original-reader', book());
  await button(questionReader, '采用这份讲解').click();
  await contains(questionReader.getByRole('status'), '已采用第 1 版');
  await returnToList();
  await visible(tableRow(2).and(page.locator('[data-selected="true"]')), '应恢复第 2 题的选择');
  await onScreen(button(tableRow(2), '第 2 题'));
  assert.ok(Math.abs(await scrollPosition(list) - listScroll) < 4);
  await selectedLabel(filter, /待核对/u);
  await selectedLabel(sort, /错误率从高到低/u);
  assert.equal(await tableRow(2).getByRole('checkbox', { name: '第 2 题重点讲' }).isChecked(), true);
  assert.equal(await tableRow(2).getByRole('checkbox', { name: '第 2 题出变式' }).isChecked(), true);
  await visible(button(tableRow(2), '讲解已采用'));
  const variant = await rightFromResult(2, '变式待核对');
  await onScreen(teacherArticle('原题').getByRole('heading', { name: '原题 · 第 2 题' }));
  await onScreen(variant.getByText(variantOne, { exact: true }));
  await contains(variant, variantOneAnswer);
  await variant.getByRole('button', { name: variantOneEvidence, exact: true }).click();
  await onScreen(variant.locator('[data-evidence="true"]').filter({ hasText: variantOneEvidence }));
  await capture('04-variant-reader', book());
  await button(variant, '采用这道变式').click();
  await contains(variant.getByRole('status'), '已采用第 1 版');
  await returnToList();
  assert.equal(await tableRow(2).count(), 0, '处理完的题应离开待核对筛选');
  await visible(tableRow(3).and(page.locator('[data-selected="true"]')), '应将选择恢复到下一道待核对题');
  await onScreen(button(tableRow(3), '第 3 题'));
  await visible(button(tableRow(3), '第 3 题').and(page.locator(':focus')), '下一题的按钮应获得键盘焦点');
  await selectedLabel(filter, /待核对/u);
  await selectedLabel(sort, /错误率从高到低/u);
  await rightFromResult(3, '变式待核对');
  await contains(variant, variantVocabularyAnswer);
  await button(variant, '采用这道变式').click();
  await contains(variant.getByRole('status'), '已采用第 1 版');
  await returnToList();
  await selectQuestion(4);
  assert.equal(await materialReader.count(), 0, '无共用材料的短题应独页阅读');
  await onScreen(questionReader.getByText(papers[0].questions[3].stem, { exact: true }));
  await capture('05-single-reader', book());
  await button(questionReader, '采用这份讲解').click();
  await contains(questionReader.getByRole('status'), '已采用第 1 版');
  await button(reader(), '返回清单').click();
  await contains(lesson(), '当前没有待核对的题目');
  await filter.selectOption({ label: '整卷' });
  passed(2, '返回清单保留筛选、排序、勾选和相对位置；处理完后下一行接续；变式直达新题并高亮右页依据');

  await selectQuestion(2);
  await questionReader.getByRole('button', { name: /^(显示|隐藏)依据$/u }).evaluate(element => element.getAttribute('aria-pressed'))
    .then(async expanded => { if (expanded !== 'true') await button(questionReader, '显示依据').click(); });
  await contains(materialReader.locator('[data-evidence="true"]'), evidence);
  await button(reader(), '开始课堂投屏').click();
  const projection = page.getByRole('dialog', { name: '班级课堂投屏' });
  await contains(projection, teacherQuestion);
  await verifyProjectionCover(projection);
  requireStudentPrivacy(await projection.innerText(), '初始投屏', { classroom: true });
  assert.equal((await projection.innerText()).includes(attitude), false);
  assert.equal((await projection.innerText()).includes('48%'), false);
  assert.equal(await projection.locator('[data-evidence="true"]').count(), 0);
  await capture('06-projection-initial', projection);
  await button(projection, '显示依据').click();
  await onScreen(projection.locator('[data-evidence="true"]').filter({ hasText: evidence }));
  await verifyEvidenceHighlights(projection);
  await button(projection, '展示本班数据').click();
  await contains(projection, /高一（3）班.*十月阅读与写作小测.*48%/su);
  await capture('06-projection-revealed', projection);
  await button(projection, '下一题').click();
  await visible(projection.getByRole('heading', { name: '第 4 题' }));
  assert.equal(await projection.locator('[data-evidence="true"]').count(), 0);
  assert.equal(await projection.locator('.class-lesson-data').count(), 0);
  await button(projection, '上一题').click();
  await visible(projection.getByRole('heading', { name: '第 2 题' }));
  assert.equal(await projection.locator('[data-evidence="true"]').count(), 0);
  assert.equal((await projection.innerText()).includes('48%'), false);
  await button(projection, '结束投屏').click();
  await visible(reader());
  await returnToList();
  await contains(lessonProgress(), /已讲 0 道/u);
  await selectQuestion(2);
  await button(reader(), '开始课堂投屏').click();
  await button(projection, '已讲，下一题').click();
  await visible(projection.getByRole('heading', { name: '第 4 题' }));
  await button(projection, '结束投屏').click();
  await returnToList();
  await contains(lessonProgress(), /已讲 1 道.*第 4 题待讲/u);
  await leave();
  assert.ok(Math.abs(await scrollPosition(originalMaterial) - sourceScroll) < 4, '返回试卷恢复原阅读位置');
  assert.ok(Math.abs(Math.round((await originalQuestion.boundingBox()).y) - originalQuestionY) < 4, '返回原试卷的同一道题');
  passed(3, '备课依据和教师信息不带入课堂；前后翻页重置展示，只有显式已讲动作改变进度；返回试卷位置复原');

  await openBook('录入班级成绩');
  await tab('retest');
  const sheetName = await exportStudentWorksheet([[2, attitude], [3, vocabulary]]);
  run.sheet = sheetName;
  await tab('lesson');
  await rightFromResult(2, '变式已采用');
  await button(variant, '重出').click();
  const previous = teacherArticle('本班当前采用');
  await visible(previous.getByText(variantOne, { exact: true }));
  await visible(variant.getByText(variantTwo, { exact: true }));
  await visible(variant.locator('[data-changed="true"]').first());
  await capture('09-variant-comparison', book());
  await button(reader(), '查看原题').click();
  await contains(teacherArticle('原题'), papers[0].questions[1].stem);
  await button(reader(), '返回版本对照').click();
  await visible(previous.getByText(variantOne, { exact: true }));
  await button(variant, '采用第 2 版').click();
  await contains(variant.getByRole('status'), '已采用第 2 版');
  await returnToList();

  await tab('retest');
  await page.clock.setFixedTime(new Date('2026-10-19T12:00:00+08:00'));
  await fillRetest(await openFrozenWorksheet(sheetName), retestDate, [8, 14]);
  await worksheetResults(sheetName, retestDate, /21\.1%.*8\/38/u, variantOne);
  await capture('08-retest-history', book());
  const originalSummary = retestPage().locator('summary').filter({ hasText: /^原卷成绩/u });
  await originalSummary.click();
  const originalScores = originalSummary.locator('..');
  await contains(originalScores, '48%');
  await contains(originalScores, '42%');
  await exitWorksheet();
  await newSession(octoberDate, { name: fourth });
  await pasteScores('题号\t错误率\n2\t61%');
  await saveScores(1, 1);
  await topic(2, attitude);
  await lesson().getByRole('checkbox', { name: '第 2 题重点讲', exact: true }).check();
  await contains(lessonProgress(), '已讲 0 道');
  await contains(tableRow(2), '61%');
  await selectQuestion(2);
  await openSummary(questionReader, '本班备注');
  assert.equal(await questionReader.getByLabel('本班典型错答').inputValue(), '');
  await button(reader(), '变式').click();
  await openSummary(variant, '查看其他班级已核对版本');
  const reusable = variant.getByLabel('版本来源');
  const oldVersion = reusable.locator('option').filter({ hasText: third }).first();
  await reusable.selectOption(await oldVersion.getAttribute('value'));
  await contains(variant, variantOne);
  await button(variant, '采用到本班').click();
  await contains(variant.getByRole('status'), '已采用第 1 版');
  await button(variant, '修改').click();
  const editor = variant.locator('.class-lesson-edit');
  const wording = editor.getByLabel('新题题面及选项');
  await wording.fill((await wording.inputValue()).replace('B. Certain.', 'B. Entirely certain.'));
  await contains(teacherArticle('原题'), papers[0].questions[1].stem);
  await button(editor, '保存草稿').click();
  await contains(variant, 'B. Entirely certain.');
  await contains(variant.getByRole('heading'), '第 2 版 · 待核对');
  await contains(teacherArticle('本班当前采用'), 'B. Certain.');
  await button(variant, '修改').click();
  await editor.getByLabel('新共用材料').fill('The librarian published a short report without a conclusion.');
  await contains(editor.getByRole('status'), '改动后的题面找不到原先的引文');
  await capture('09-draft-citation-warning', book());
  await button(editor, '取消修改').click();
  await returnToList();
  await tab('retest');
  assert.equal(await sheetRow(sheetName).count(), 0, '四班不能看到三班冻结的题单');
  await selectSession(third);
  await leave();

  await openPaper(papers[1]);
  await newSession('2026-11-16', { existing: third });
  await pasteScores('题号\t错误率\n7\t45%\n7（1）\t55%');
  await saveScores(2, 2);
  await topic(7, attitude);
  await topic('7(1)', attitude);
  await leave();
  await openPaper(papers[2]);
  await newSession('2026-12-10', { existing: third });
  await pasteScores('题号\t错误率\n5\t18%');
  await saveScores(1, 0);
  await leave();
  await button(page, '课件库').click();
  await openBook('班级错题本');
  await visible(term());
  const classFilter = term().getByRole('combobox', { name: /^班级/u });
  await classFilter.selectOption({ label: third + ' · 2026 级' });
  await term().getByRole('combobox', { name: /^学期/u }).selectOption({ label: '2026–2027学年上学期' });
  await term().getByRole('combobox', { name: /^学科/u }).selectOption({ label: '英语' });

  const pending = term().locator('details').filter({ has: page.locator('summary').filter({ hasText: /^补关联已录成绩的题目/u }) });
  await pending.locator(':scope > summary').click();
  await pending.getByLabel('未关联题目').selectOption({ label: '2026-12-10 · 十二月周测 · 第 5 题' });
  await pending.locator('summary').filter({ hasText: '查看原题' }).click();
  await visible(pending.getByText(decemberStem, { exact: false }));
  await pending.getByLabel('补关联主要考点').fill(attitude);
  await button(pending, '确认关联').click();

  const topicButton = button(term(), attitude);
  await topicButton.click();
  const highPapers = termDetail().getByRole('navigation', { name: '达线试卷' });
  await contains(highPapers, '2 份试卷高错');
  const octoberHigh = highPapers.getByRole('button', { name: /十月.*48%/u });
  const novemberHigh = highPapers.getByRole('button', { name: /十一月.*45%/u });
  await visible(octoberHigh);
  await visible(novemberHigh);
  await contains(termDetail(), /最近考试.*十二月周测.*18%/su);
  await contains(termDetail(), /最近变式复测.*2026-10-19.*21\.1%.*8\/38/su);
  await capture('10-term-timeline', book());
  const october = timeline().getByRole('button', { name: /2026-10-12.*第 2 题.*48%/u });
  await octoberHigh.click();
  await navRestored(october);
  await october.click();
  await openSummary(historicalReader(), '讲评依据');
  await verifyEvidenceHighlights(historicalReader());
  await button(historicalReader(), '返回考点回看').click();
  await navRestored(october);
  const november = timeline().getByRole('button', { name: /2026-11-16.*第 7 题.*45%/u });
  await novemberHigh.click();
  await navRestored(november);
  await button(timeline(), '展开第 7 题的 1 个相关小问').click();
  const child = timeline().getByRole('button', { name: /2026-11-16.*7\(1\).*55%/u });
  await child.click();
  await onScreen(historicalReader().getByText('Which words support your answer?', { exact: false }));
  await capture('11-term-subquestion', book());
  await button(historicalReader(), '返回考点回看').click();
  await navRestored(child);
  await visible(button(timeline(), '收起第 7 题的 1 个相关小问'));

  const december = timeline().getByRole('button', { name: /2026-12-10.*第 5 题.*18%/u });
  await december.click();
  await onScreen(historicalReader().getByText(decemberStem, { exact: true }));
  await capture('12-term-december', book());
  await button(historicalReader(), '返回考点回看').click();
  await navRestored(december);
  const oldRetest = timeline().getByRole('button', { name: /2026-10-19.*21\.1%/u });
  await oldRetest.click();
  await onScreen(historicalReader().getByText(variantOne, { exact: true }));
  await contains(historicalReader(), sheetName);
  await button(historicalReader(), '返回考点回看').click();
  await navRestored(oldRetest);
  await button(termDetail(), '返回考点清单').click();
  await navRestored(topicButton);
  await selectedLabel(classFilter, /高一（3）班/u);
  await leave('返回首页');
  await visible(page.getByRole('heading', { name: '我的课件' }));
  passed(5, '期末点名两份高错卷并去重小问，区分 18% 考试和 21.1% 旧版复测；三条历史题面返回各自原位');

  await openPaper(papers[0]);
  await selectedLabel(book().getByLabel('当前班级与场次'), /高一（3）班/u);
  await tab('retest');
  await page.clock.setFixedTime(new Date('2026-10-26T12:00:00+08:00'));
  const replacedForm = await openFrozenWorksheet(sheetName);
  const first = retestRow(2);
  await button(first, '更换实际用题').click();
  const actual = first.getByRole('region', { name: '第 2 题更换实际用题' }).getByRole('combobox', { name: /^实际用题/u });
  const replacement = actual.locator('option').filter({ hasText: /bus pilot/u });
  assert.equal(await replacement.count(), 1, '换题选项应提供公交试点第 2 版');
  await actual.selectOption(await replacement.getAttribute('value'));
  await first.getByRole('checkbox', { name: '已核对题面、版本和主要考点' }).check();
  await button(first, '确认用题与主要考点').click();
  await fillRetest(replacedForm, '2026-10-26', [7, 12]);
  await worksheetResults(sheetName, '2026-10-26', /18\.4%.*7\/38/u, variantTwo, /31\.6%.*12\/38/u);
  await exitWorksheet();
  await openFrozenWorksheet(sheetName);
  await button(book(), '返回题单').click();
  await exitWorksheet();
  passed(4, '同号学生 PDF/PPT 与冻结题单一致；新版采用后按旧版回填，临时换题只影响指定行，三四班隔离');

  await tab('scores');
  await pasteScores('题号\t错误率\n1\t\n2\t35%\n3\t');
  await contains(scoreRow(1), '25%');
  await contains(scoreRow(2), '35%');
  await contains(scoreRow(3), '42%');
  await button(scoreRow(2), '第 2 题').click();
  await contains(scoresTable(), '达线状态有变化，保留已讲评');
  await saveScores(4, 2);
  await contains(lessonProgress(), /已讲 1 道.*第 4 题待讲/u);
  assert.equal(run.aiCalls.length, 5);
  await longListReturnsToRow();

  await app.close();
  app = undefined;
  ({ instance: app, window: page } = await launch());
  await openPaper(papers[0]);
  await selectedLabel(book().getByLabel('当前班级与场次'), /高一（3）班/u);
  await tab('scores');
  await contains(scoreRow(2), '35%');
  await tab('retest');
  await openFrozenWorksheet(sheetName);
  await button(book(), '返回题单').click();
  await exitWorksheet();
  await selectSession(fourth);
  await tab('lesson');
  await contains(lessonProgress(), /已讲 0 道/u);
  await contains(tableRow(2), '61%');
  passed('兼容', '重贴空白保留成绩，修正降线保留讲评；冷重启仍能打开冻结版本和分班记录');
  assert.deepEqual(run.errors, []);
}

try {
  const baseUrl = await startService();
  for (const size of sizes) {
    const output = path.join(results, String(size.width));
    await fs.mkdir(output, { recursive: true });
    const profile = await fs.mkdtemp(path.join(output, 'profile-'));
    run = { size, output, profile, checks: [], screenshots: [], exports: [], errors: [], aiCalls: [] };
    report.runs.push(run);
    try {
      await runChecks(baseUrl);
    } catch (error) {
      run.failure = error.stack;
      if (page && !page.isClosed()) {
        run.screen = await page.locator('dialog[open]').last().innerText({ timeout: 1000 }).catch(() => undefined);
        run.failureScreenshot = 'failure-' + path.basename(profile) + '.png';
        await page.screenshot({ path: path.join(output, run.failureScreenshot), animations: 'disabled' }).catch(() => {});
      }
    } finally {
      if (app) await app.close();
      app = undefined;
      page = undefined;
      await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(run, null, 2) + '\n');
    }
  }
  if (report.runs.some(result => result.failure)) {
    for (const result of report.runs.filter(item => item.failure)) console.error(result.failure);
    process.exitCode = 1;
  } else console.log('CLASS NOTEBOOK UI QA PASS');
} finally {
  server.close();
  await fs.writeFile(path.join(results, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
