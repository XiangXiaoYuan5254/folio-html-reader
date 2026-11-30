// Files and folders moved or renamed outside Folio (electron/moved-files.cjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Workspace } = require('../electron/workspace.cjs');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
async function setup(t, files) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'folio-moved-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (file, text = `<h1>${file}</h1>`) => {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), text);
  };
  for (const file of files) await write(file);
  const move = async (from, to) => {
    await fs.mkdir(path.dirname(path.join(root, to)), { recursive: true });
    await fs.rename(path.join(root, from), path.join(root, to));
  };
  const reopen = async () => {
    const w = new Workspace();
    const info = await w.open(root);
    return { w, info };
  };
  return { root, write, move, reopen, w: (await reopen()).w };
}
const save = (w, d, note) => w.saveData({ id: d.id, path: d.path, data: { ...d.data, note } });
const follow = async (w, ...docs) =>
  (await w.followDocuments({ docs: docs.map(({ id, path }) => ({ id, path })) })).map(
    ({ path, likely }) => ({ path, likely }),
  );
const exists = (file) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

for (const [title, from, to, moves] of [
  ['移到别的文件夹', '笔记/甲.html', '归档/甲.html'],
  ['移到项目根目录', '笔记/甲.html', '甲.html'],
  ['从项目根目录移走', '甲.html', '归档/甲.html'],
  ['移走并改名', '笔记/甲.html', '归档/乙.html'],
  ['在子文件夹里改名', '笔记/甲.html', '笔记/乙.html'],
  ['在根目录改名', '甲.html', '乙.html'],
  ['所在文件夹改名', '笔记/甲.html', '资料/甲.html', ['笔记', '资料']],
  ['所在文件夹移到更深处', '笔记/甲.html', '归档/笔记/甲.html', ['笔记', '归档/笔记']],
]) {
  test(`${title}：已打开的文档跟过去，批注照常保存，重启后还在`, async (t) => {
    const { w, root, move, reopen } = await setup(t, [from, '别的.html']);
    const d = await w.document(from);
    await save(w, d, '移动前');
    await w.saveAiHistory({ key: d.id, data: { version: 1, threads: [{ id: 't' }] } });
    await w.saveSession({ paths: [from], active: from });
    await move(...(moves || [from, to]));
    // Saved in the moment before the move is noticed.
    await save(w, d, '移动后马上写的');
    assert.deepEqual(await follow(w, d), [{ path: to, likely: [] }]);
    const now = { ...d, path: to };
    await save(w, now, '跟过去以后写的');
    assert.deepEqual(await follow(w, now), [{ path: to, likely: [] }]);
    assert.equal((await w.aiHistory({ key: d.id })).threads.length, 1);
    const again = (await reopen()).w;
    const reopened = await again.document(to);
    assert.equal(reopened.id, d.id);
    assert.equal(reopened.data.note, '跟过去以后写的');
    assert.equal((await again.aiHistory({ key: d.id })).threads.length, 1);
    await save(again, reopened, '重启后写的');
    assert.equal((await again.document(to)).data.note, '重启后写的');
    assert.deepEqual(
      Object.keys(again.index.files).filter((p) => p === from),
      [],
    );
    if (moves) assert.equal(await exists(path.join(root, moves[0])), false, '旧文件夹没有被重建');
  });
  test(`${title}：没打开时移动，再打开能找回批注`, async (t) => {
    const { w, move, reopen } = await setup(t, [from, '别的.html']);
    const d = await w.document(from);
    await save(w, d, '移动前');
    await move(...(moves || [from, to]));
    const again = (await reopen()).w;
    const moved = await again.document(to);
    assert.equal(moved.id, d.id);
    assert.equal(moved.data.note, '移动前');
    await save(again, moved, '移动后');
    assert.equal((await (await reopen()).w.document(to)).data.note, '移动后');
  });
}

test('之前改名后一直存不了的文档（索引里还留着旧路径）恢复正常', async (t) => {
  const { w, root, reopen } = await setup(t, ['笔记/新名.html']);
  const d = await w.document('笔记/新名.html');
  // As versions before this one left it: the old path first, without sizes.
  const file = path.join(root, '.html-reader', 'workspace.json');
  const entry = { id: d.id, hash: d.version, storage: 'adjacent' };
  await fs.writeFile(
    file,
    JSON.stringify({ version: 1, files: { '笔记/旧名.html': entry, '笔记/新名.html': entry } }),
  );
  const again = (await reopen()).w;
  await save(again, d, '能存了');
  const now = await again.document('笔记/新名.html');
  assert.equal(now.data.note, '能存了');
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(file, 'utf8')).files), [
    '笔记/新名.html',
  ]);
});

test('改过内容再移动也能跟上：在页间里改的、打开时在外面改的', async (t) => {
  const { w, write, move, reopen } = await setup(t, ['笔记/甲.html', '笔记/乙.html']);
  const a = await w.document('笔记/甲.html');
  await save(w, a, '甲的笔记');
  await w.saveSource({ path: a.path, id: a.id, source: '<p>页间里改的</p>', version: a.version });
  await move('笔记/甲.html', '归档/改名.html');
  const moved = await (await reopen()).w.document('归档/改名.html');
  assert.equal(moved.id, a.id);
  assert.equal(moved.data.note, '甲的笔记');

  const b = await w.document('笔记/乙.html');
  await save(w, b, '乙的笔记');
  await write('笔记/乙.html', '<p>别的程序改的，长度也不一样</p>');
  await follow(w, b);
  await move('笔记/乙.html', '归档/乙二.html');
  assert.deepEqual(await follow(w, b), [{ path: '归档/乙二.html', likely: [] }]);
  assert.equal((await w.document('归档/乙二.html')).data.note, '乙的笔记');
});

test('源码在文件刚移走时保存，写到新位置，不重建旧文件', async (t) => {
  const { w, root, move } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await move('笔记/甲.html', '归档/甲.html');
  const saved = await w.saveSource({
    path: d.path,
    id: d.id,
    source: '<p>新内容</p>',
    version: d.version,
  });
  assert.equal(saved.path, '归档/甲.html');
  assert.equal(await fs.readFile(path.join(root, '归档/甲.html'), 'utf8'), '<p>新内容</p>');
  assert.equal(await exists(path.join(root, '笔记/甲.html')), false);
});

test('拿不准时不自动猜：几个内容相同的文件让读者选，选过的带走批注', async (t) => {
  const { w, write, move, reopen } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '原来的');
  await write('备份/甲.html', d.source);
  await move('笔记/甲.html', '归档/甲.html');
  const [found] = await follow(w, d);
  assert.equal(found.path, null);
  assert.deepEqual(found.likely.sort(), ['备份/甲.html', '归档/甲.html'].sort());
  // Nothing is lost meanwhile, whichever is opened.
  await save(w, d, '找不到时写的');
  const other = await w.document('备份/甲.html');
  assert.notEqual(other.id, d.id);
  assert.equal(other.data.note, '');
  assert.deepEqual(other.was, [{ id: d.id, path: '笔记/甲.html' }]);
  assert.equal((await follow(w, d))[0].path, null, '打开其中一个不会让另一个变成“唯一”');
  const linked = await w.relinkDocument({ id: d.id, from: d.path, path: '归档/甲.html' });
  assert.equal(linked.id, d.id);
  assert.equal(linked.path, '归档/甲.html');
  assert.equal(linked.data.note, '找不到时写的');
  assert.equal((await (await reopen()).w.document('归档/甲.html')).data.note, '找不到时写的');
});

test('移动时内容也改了：同名文件作为候选；说了“不是”就不再问', async (t) => {
  const { w, root, write, reopen } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '原来的');
  await fs.rm(path.join(root, '笔记/甲.html'));
  await write('归档/甲.html', '<p>完全不同的内容</p>');
  assert.deepEqual(await follow(w, d), [{ path: null, likely: ['归档/甲.html'] }]);
  const asked = await w.document('归档/甲.html');
  assert.notEqual(asked.id, d.id);
  assert.deepEqual(asked.was, [{ id: d.id, path: '笔记/甲.html' }]);
  await w.notMoved({ path: '归档/甲.html', id: d.id });
  const again = (await reopen()).w;
  assert.equal((await again.document('归档/甲.html')).was, undefined);
  assert.deepEqual(await follow(again, d), [{ path: null, likely: [] }]);
});

test('同名文件不止一个时，不拿名字去问', async (t) => {
  const { w, root, write } = await setup(t, ['笔记/index.html']);
  const d = await w.document('笔记/index.html');
  await save(w, d, '原来的');
  await fs.rm(path.join(root, '笔记/index.html'));
  await write('甲/index.html', '<p>甲</p>');
  await write('乙/index.html', '<p>乙</p>');
  assert.equal((await w.document('甲/index.html')).was, undefined);
});

test('以前移动后在新位置打开过、没写批注的，询问后能接上原来的', async (t) => {
  const { w, root, reopen } = await setup(t, ['归档/甲.html']);
  const now = await w.document('归档/甲.html');
  // What the older version left: the notes in the old folder, a new document in the new one.
  const id = crypto.randomUUID();
  const meta = path.join(root, '笔记', '.html-reader');
  await fs.mkdir(path.join(meta, 'documents'), { recursive: true });
  const entry = { id, hash: now.version, storage: 'adjacent' };
  await fs.writeFile(
    path.join(meta, 'workspace.json'),
    JSON.stringify({ version: 1, files: { '甲.html': entry } }),
  );
  await fs.writeFile(
    path.join(meta, 'documents', `${id}.json`),
    JSON.stringify({ ...now.data, note: '以前的批注' }),
  );
  const file = path.join(root, '.html-reader', 'workspace.json');
  const index = JSON.parse(await fs.readFile(file, 'utf8'));
  index.files = { '笔记/甲.html': entry, ...index.files };
  await fs.writeFile(file, JSON.stringify(index));

  const again = (await reopen()).w;
  assert.deepEqual((await again.unused()).documents, [], '还能找回的批注不算无用数据');
  const opened = await again.document('归档/甲.html');
  assert.equal(opened.id, now.id);
  assert.deepEqual(opened.was, [{ id, path: '笔记/甲.html' }]);
  const linked = await again.relinkDocument({ id, from: '笔记/甲.html', path: '归档/甲.html' });
  assert.equal(linked.id, id);
  assert.equal(linked.data.note, '以前的批注');
  assert.equal(linked.was, undefined);
});

test('不会接到已有批注、对话或历史版本的文件上，也不能换类型', async (t) => {
  const { w, root, write } = await setup(t, [
    '笔记/甲.html',
    '有批注.html',
    '有对话.html',
    '改过.html',
  ]);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '原来的');
  const noted = await w.document('有批注.html');
  await save(w, noted, '自己的');
  const talked = await w.document('有对话.html');
  // A conversation about two documents, beside the other one.
  await w.saveAiHistory({
    key: `pair:${[noted.id, talked.id].sort().join('+')}`,
    data: { version: 1, threads: [] },
  });
  const edited = await w.document('改过.html');
  await w.saveSource({ path: edited.path, source: '<p>改过</p>', version: edited.version });
  await write('笔记.md', '# 笔记');
  await fs.rm(path.join(root, '笔记/甲.html'));
  const link = (to) => w.relinkDocument({ id: d.id, from: d.path, path: to });
  for (const name of ['有批注.html', '有对话.html', '改过.html'])
    await assert.rejects(link(name), /已有自己的/);
  await assert.rejects(link('笔记.md'), /同一类型/);
  await assert.rejects(link('../外面.html'), /项目内/);
  assert.equal((await w.document('有批注.html')).data.note, '自己的');
  // Back where it was, it just goes on there.
  await write('笔记/甲.html');
  assert.equal((await link('有批注.html')).path, '笔记/甲.html');
});

test('已有别的批注的相同文件不会被当成移走的文件', async (t) => {
  const { w, root, write } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '甲的');
  await write('副本/甲.html', d.source);
  const copy = await w.document('副本/甲.html');
  await save(w, copy, '副本的');
  await fs.rm(path.join(root, '笔记/甲.html'));
  assert.deepEqual(await follow(w, d), [{ path: null, likely: [] }]);
  assert.equal((await w.document('副本/甲.html')).data.note, '副本的');
  await save(w, d, '文件没了也存得下');
  await write('笔记/甲.html', d.source);
  assert.deepEqual(await follow(w, d), [{ path: '笔记/甲.html', likely: [] }]);
  assert.equal((await w.document('笔记/甲.html')).data.note, '文件没了也存得下');
});

test('在访达里复制过文件夹：原文件移走时跟着原文件，不跳到副本', async (t) => {
  const { w, root, move } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '原来的');
  await fs.cp(path.join(root, '笔记'), path.join(root, '笔记 副本'), { recursive: true });
  await w.document('笔记 副本/甲.html');
  await move('笔记/甲.html', '归档/甲.html');
  await save(w, d, '移动后写的');
  assert.deepEqual(await follow(w, d), [{ path: '归档/甲.html', likely: [] }]);
  const data = JSON.parse(
    await fs.readFile(
      path.join(root, '笔记 副本', '.html-reader', 'documents', `${d.id}.json`),
      'utf8',
    ),
  );
  assert.equal(data.note, '原来的', '副本的批注没有被改');
});

test('在页间里删除的文件，不会把批注转给内容相同的另一个文件', async (t) => {
  const { w, root, write } = await setup(t, ['笔记/甲.html']);
  const d = await w.document('笔记/甲.html');
  await save(w, d, '甲的');
  await write('另一份.html', d.source);
  const trash = path.join(root, '.trash-test');
  await w.trash({ path: '笔记' }, (full) => fs.rename(full, trash));
  const other = await w.document('另一份.html');
  assert.notEqual(other.id, d.id);
  assert.equal(other.was, undefined);
  await fs.rename(trash, path.join(root, '笔记'));
  const back = await w.document('笔记/甲.html');
  assert.equal(back.id, d.id);
  assert.equal(back.data.note, '甲的');
  assert.equal(w.index.files['笔记/甲.html'].trashed, undefined);
});

test('文件夹整个没了：给出看得懂的提示，不重建文件夹；项目本身不在时不当成文件丢失', async (t) => {
  const { w, root } = await setup(t, ['笔记/甲.html', '乙.html']);
  const d = await w.document('笔记/甲.html');
  await fs.rm(path.join(root, '笔记'), { recursive: true });
  await assert.rejects(save(w, d, '存不下'), (e) => {
    assert.match(e.message, /找不到「笔记\/甲\.html」，它可能已被移动或删除/);
    assert.doesNotMatch(e.message, /ENOENT|realpath/);
    return true;
  });
  await assert.rejects(w.document('笔记/甲.html'), /找不到「笔记\/甲\.html」/);
  assert.equal(await exists(path.join(root, '笔记')), false);

  const b = await w.document('乙.html');
  await fs.rename(root, root + '-away');
  t.after(() => fs.rm(root + '-away', { recursive: true, force: true }));
  assert.deepEqual(await follow(w, b), []);
  await assert.rejects(save(w, b, '没有项目'), /项目文件夹已被移动或删除/);
  assert.equal(await exists(root), false, '没有重建项目文件夹');
  await fs.rename(root + '-away', root);
  await save(w, b, '项目回来了');
  assert.equal((await w.document('乙.html')).data.note, '项目回来了');
});

test('启动时，上次打开、之后被移动的文档在新位置打开', async (t) => {
  const { w, move, reopen } = await setup(t, ['笔记/甲.html', '乙.html']);
  const a = await w.document('笔记/甲.html');
  await w.document('乙.html');
  await save(w, a, '甲的');
  await w.saveSession({
    paths: ['笔记/甲.html', '乙.html'],
    active: '笔记/甲.html',
    split: { left: '乙.html', right: '笔记/甲.html' },
  });
  await move('笔记/甲.html', '归档/新名.html');
  const { w: again, info } = await reopen();
  assert.deepEqual(info.session, {
    paths: ['归档/新名.html', '乙.html'],
    active: '归档/新名.html',
    split: { left: '乙.html', right: '归档/新名.html' },
  });
  assert.equal((await again.document('归档/新名.html')).data.note, '甲的');
});

test('只改大小写的改名也能跟上', async (t) => {
  const { w, root, move } = await setup(t, ['Notes/Paper.html']);
  if (!(await exists(path.join(root, 'notes/paper.html')))) return t.skip('磁盘区分大小写');
  const d = await w.document('Notes/Paper.html');
  await save(w, d, '原来的');
  await move('Notes/Paper.html', 'Notes/paper.html');
  assert.deepEqual(await follow(w, d), [{ path: 'Notes/paper.html', likely: [] }]);
  await fs.rename(path.join(root, 'Notes'), path.join(root, 'notes'));
  const now = { ...d, path: 'Notes/paper.html' };
  assert.deepEqual(await follow(w, now), [{ path: 'notes/paper.html', likely: [] }]);
  assert.equal((await w.document('notes/paper.html')).data.note, '原来的');
});

test('在页间里移动到别的文件夹，AI 对话也跟着走', async (t) => {
  const { w } = await setup(t, ['笔记/甲.html', '归档/乙.html']);
  const d = await w.document('笔记/甲.html');
  const data = { version: 1, threads: [{ id: 't' }] };
  await w.saveAiHistory({ key: d.id, data });
  await w.saveAiHistory({ key: `edit:${d.id}`, data });
  await w.move({ from: '笔记/甲.html', to: '归档/甲.html' });
  assert.deepEqual(await w.aiHistory({ key: d.id }), data);
  assert.deepEqual(await w.aiHistory({ key: `edit:${d.id}` }), data);
});

test('跟到新位置时通知一次（文献库据此更新论文的文件）', async (t) => {
  const { w, move } = await setup(t, ['笔记/甲.html']);
  const moved = [];
  w.onMoved = (from, to) => moved.push([from, to]);
  const d = await w.document('笔记/甲.html');
  await move('笔记/甲.html', '归档/乙.html');
  await follow(w, d);
  await follow(w, { ...d, path: '归档/乙.html' });
  assert.deepEqual(moved, [['笔记/甲.html', '归档/乙.html']]);
});

test('索引里指到项目外的路径不会被读写', async (t) => {
  const { w, root, reopen } = await setup(t, ['甲.html']);
  const outside = `${root}-outside`;
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.mkdir(path.join(outside, '.html-reader'), { recursive: true });
  const id = crypto.randomUUID();
  await w.document('甲.html');
  const file = path.join(root, '.html-reader', 'workspace.json');
  const index = JSON.parse(await fs.readFile(file, 'utf8'));
  const bad = `../${path.basename(outside)}/外.html`;
  index.files[bad] = { id, hash: sha('x'), storage: 'adjacent' };
  await fs.writeFile(file, JSON.stringify(index));
  const again = (await reopen()).w;
  const data = { version: 1, annotations: [], note: '外', scroll: 0, zoom: 0 };
  await assert.rejects(again.saveData({ id, path: bad, data }), /项目内/);
  assert.equal(await exists(path.join(outside, '.html-reader', 'documents')), false);
  assert.equal((await again.document('甲.html')).path, '甲.html');
});
