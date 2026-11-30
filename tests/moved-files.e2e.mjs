// Files moved, renamed and deleted outside Folio while they are open, in the real Electron
// app: tabs follow them and notes keep saving, and what can't be told for certain is asked.
import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve('.');
const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'folio-moved-')));
const project = path.join(temp, '项目');
const evidence = process.env.FOLIO_QA_DIR || path.join(os.tmpdir(), 'folio-moved-qa');
await fs.mkdir(evidence, { recursive: true });
const html = (title) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>${title}</title></head><body><h1>${title}</h1><p>正文</p></body></html>`;
async function write(file, text = html(path.basename(file, '.html'))) {
  await fs.mkdir(path.dirname(path.join(project, file)), { recursive: true });
  await fs.writeFile(path.join(project, file), text);
}
async function move(from, to) {
  await fs.mkdir(path.dirname(path.join(project, to)), { recursive: true });
  await fs.rename(path.join(project, from), path.join(project, to));
}
await write('面经/甲.html');
await write('首页.html');

let app, page;
const errors = [];
async function waitFor(fn, label, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error('Timeout: ' + label);
}
const tab = (file) => page.locator(`[role="tab"][title="${file}"]`);
const bar = () => page.locator('.moved-bar');
const heading = () => page.frameLocator('.document-frame').locator('h1').innerText();
async function shot(name) {
  const png = await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
  );
  await fs.writeFile(path.join(evidence, name), Buffer.from(png, 'base64'));
}
async function openFile(file) {
  await app.evaluate(
    ({ app }, full) => app.emit('open-file', { preventDefault() {} }, full),
    path.join(project, file),
  );
}
// The notes kept beside a file.
async function noteOf(file) {
  const dir = path.join(project, path.dirname(file), '.html-reader');
  const index = JSON.parse(await fs.readFile(path.join(dir, 'workspace.json'), 'utf8'));
  const { id } = index.files[path.basename(file)];
  const data = JSON.parse(await fs.readFile(path.join(dir, 'documents', `${id}.json`), 'utf8'));
  return JSON.stringify(data.note) + JSON.stringify(data.annotations);
}
// Writes on the open document with a highlight, like a reader would.
async function highlight(pick = 'p') {
  const frame = page.frameLocator('.document-frame');
  await frame.locator(pick).first().waitFor();
  await waitFor(async () => {
    await frame.locator(pick).first().click({ clickCount: 3 });
    return page.getByRole('button', { name: '高亮', exact: true }).last().isVisible();
  }, 'selection toolbar');
  await page.locator('.selection-toolbar').getByRole('button', { name: '高亮' }).click();
}
const noErrors = async () =>
  assert.deepEqual(await page.locator('.toast.error').allInnerTexts(), []);

try {
  app = await electron.launch({
    args: [root],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: undefined,
      FOLIO_USER_DATA: path.join(temp, 'user-data'),
      FOLIO_WORKSPACE: project,
    },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.waitForSelector('.document-frame');

  // A file moved to another folder, then its folder renamed.
  await openFile('面经/甲.html');
  await tab('面经/甲.html').waitFor();
  await waitFor(async () => (await heading()) === '甲', 'document shown');
  await highlight('p');
  await waitFor(async () => (await noteOf('面经/甲.html')).includes('正文'), 'highlight saved');
  await move('面经/甲.html', '归档/甲.html');
  await tab('归档/甲.html').waitFor();
  assert.equal(await tab('面经/甲.html').count(), 0);
  await waitFor(async () => (await heading()) === '甲', 'shown at its new place');
  await highlight('h1');
  await waitFor(async () => (await noteOf('归档/甲.html')).includes('"甲"'), 'saved there');
  assert.ok((await noteOf('归档/甲.html')).includes('正文'), 'with the earlier highlight');
  await move('归档', '资料/归档');
  await tab('资料/归档/甲.html').waitFor();
  await waitFor(async () => (await heading()) === '甲', 'shown in the renamed folder');
  assert.equal(await bar().count(), 0);
  await noErrors();
  assert.equal(
    await fs.stat(path.join(project, '归档')).catch(() => null),
    null,
    'the old folder stays gone',
  );
  console.log('PASS: tabs follow moved files and folders, and notes keep saving');

  // Source edits go where the file is now.
  await page.getByRole('button', { name: '源码', exact: true }).click();
  await page.locator('.cm-content').waitFor();
  await move('资料/归档/甲.html', '资料/改名.html');
  await tab('资料/改名.html').waitFor();
  await page.locator('.cm-line', { hasText: '正文' }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('<!-- 移动后的编辑 -->');
  await page.keyboard.press('ControlOrMeta+s');
  await waitFor(
    async () =>
      (await fs.readFile(path.join(project, '资料/改名.html'), 'utf8')).includes('移动后的编辑'),
    'source saved at the new place',
  );
  assert.equal(await fs.stat(path.join(project, '资料/归档/甲.html')).catch(() => null), null);
  await page.getByRole('button', { name: '阅读', exact: true }).click();
  await noErrors();
  console.log('PASS: source edits are saved to the moved file');

  // Two files it may be: the reader picks one, and its notes go there.
  const text = await fs.readFile(path.join(project, '资料/改名.html'), 'utf8');
  await write('备份/改名.html', text);
  await move('资料/改名.html', '新位置/改名.html');
  await bar().filter({ hasText: '文件已被移动或删除' }).waitFor();
  await waitFor(async () => (await heading()) === '甲', 'still readable');
  await shot('missing.png');
  await bar().getByRole('button', { name: '选择现在的位置' }).click();
  const menu = page.getByRole('menu', { name: '文件现在的位置' });
  await menu.getByRole('menuitem', { name: '备份/改名.html' }).waitFor();
  await shot('missing-menu.png');
  await menu.getByRole('menuitem', { name: '新位置/改名.html' }).click();
  await tab('新位置/改名.html').waitFor();
  await bar().waitFor({ state: 'detached' });
  await waitFor(async () => (await noteOf('新位置/改名.html')).includes('正文'), 'notes moved');
  await noErrors();
  console.log('PASS: the reader picks between identical files');

  // Gone with its folder: one clear message, and closing the tab asks even after another
  // document was saved.
  await fs.rm(path.join(project, '新位置'), { recursive: true });
  await fs.rm(path.join(project, '备份'), { recursive: true });
  await bar().filter({ hasText: '文件已被移动或删除' }).waitFor();
  await waitFor(async () => (await heading()) === '甲', 'still readable without its file');
  await highlight('p');
  await bar().filter({ hasText: '新的改动还没保存' }).waitFor();
  const toast = await page.locator('.toast.error').innerText();
  assert.match(toast, /找不到「新位置\/改名\.html」，它可能已被移动或删除/);
  assert.doesNotMatch(toast, /ENOENT|realpath/);
  await shot('unsaved.png');
  await page.getByRole('button', { name: '关闭提示' }).click();
  await openFile('首页.html');
  await waitFor(async () => (await heading()) === '首页', 'another document');
  await highlight('p');
  await waitFor(async () => (await noteOf('首页.html')).includes('正文'), 'another one saved');
  await tab('新位置/改名.html').click();
  await waitFor(async () => (await heading()) === '甲', 'readable after switching tabs');
  await page.keyboard.press('ControlOrMeta+w').catch(() => {});
  const ask = page.getByRole('dialog', { name: '有修改未能保存' });
  if (!(await ask.isVisible().catch(() => false)))
    await tab('新位置/改名.html')
      .locator('xpath=..')
      .getByRole('button', { name: /关闭/ })
      .first()
      .click();
  await ask.waitFor();
  await ask.getByRole('button', { name: '取消' }).last().click();
  assert.equal(await fs.stat(path.join(project, '新位置')).catch(() => null), null);
  console.log('PASS: unsaved notes of a missing file are said plainly and not dropped');

  // Picked in the system dialog: outside the project is refused; a file inside takes the notes.
  const pick = (file) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
  await write('../外面.html');
  await write('找回.html', html('找回'));
  await pick(path.join(temp, '外面.html'));
  await bar().getByRole('button', { name: '选择现在的位置' }).click();
  await page.locator('.toast.error', { hasText: '请选择当前项目里的文件' }).waitFor();
  await page.getByRole('button', { name: '关闭提示' }).click();
  await pick(path.join(project, '找回.html'));
  await bar().getByRole('button', { name: '选择现在的位置' }).click();
  await tab('找回.html').waitFor();
  await waitFor(async () => (await heading()) === '找回', 'the chosen file is shown');
  await waitFor(async () => (await noteOf('找回.html')).includes('正文'), 'unsaved notes kept');
  await bar().waitFor({ state: 'detached' });
  console.log('PASS: a file picked in the dialog gets the notes not saved before');

  // Moved and rewritten while its tab was closed: asked when it's opened, beside another
  // document, which stays beside it.
  await write('旧/面试.html');
  await openFile('旧/面试.html');
  await waitFor(async () => (await heading()) === '面试', 'another document to move');
  await highlight('p');
  await waitFor(async () => (await noteOf('旧/面试.html')).includes('正文'), 'saved');
  await tab('旧/面试.html')
    .locator('xpath=..')
    .getByRole('button', { name: /关闭/ })
    .first()
    .click();
  await tab('旧/面试.html').waitFor({ state: 'detached' });
  await fs.rm(path.join(project, '旧/面试.html'));
  await write('新/面试.html', html('面试').replace('正文', '正文，后来重写过'));
  await openFile('新/面试.html');
  await bar().filter({ hasText: '这是原来的「旧/面试.html」吗？' }).waitFor();
  await shot('asked.png');
  // 首页.html goes in the right column.
  const row = await page.locator('.tree-row[data-file-path="首页.html"]').boundingBox();
  const bench = await page.locator('.document-workbench').boundingBox();
  await page.mouse.move(row.x + 80, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 105, row.y + row.height / 2 + 5, { steps: 5 });
  await page.mouse.move(bench.x + bench.width * 0.8, bench.y + 230, { steps: 20 });
  await page.locator('.reading-drop-preview.hovered').waitFor();
  await page.mouse.up();
  const column = async (side) =>
    (await page.locator(`[data-pane=${side}] .pane-document-title`).innerText()).trim();
  const columns = async () => [await column('left'), await column('right')].join();
  await waitFor(async () => (await columns()) === '面试.html,首页.html', 'side by side');
  await bar().getByRole('button', { name: '是，接上批注' }).click();
  await bar().waitFor({ state: 'detached' });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await columns(), '面试.html,首页.html', 'still side by side');
  await waitFor(async () => (await noteOf('新/面试.html')).includes('正文'), 'notes linked');
  assert.equal(await tab('新/面试.html').count(), 1);
  await tab('新/面试.html').and(page.locator('[aria-selected="true"]')).waitFor();
  console.log('PASS: a rewritten file asks whether it is the missing one');

  assert.deepEqual(errors, []);
} catch (e) {
  if (page) await shot('failure.png').catch(() => {});
  console.error('Evidence:', evidence);
  throw e;
} finally {
  const exited = app && new Promise((resolve) => app.process().once('exit', resolve));
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await exited;
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
