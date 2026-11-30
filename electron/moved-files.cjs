const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const documentStore = require('./document-store.cjs');
const { kindOf, isDocument } = require('./formats.cjs');

// Documents moved or renamed outside Folio. A document is known by its id, and its notes are
// kept beside its file, so a file that moved leaves them behind. It is followed without asking
// only when that's certain: its folder moved with Folio's records in it, or exactly one file
// Folio doesn't know yet has its content. Anything less sure is for the reader to say.

const missingCode = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';
const nameOf = (relative) => path.posix.basename(relative);

// What a file is known by once it's somewhere else. Reading it again is only needed once it
// has changed.
const stamps = new Map();
async function stampOf(full) {
  const { size, mtimeMs } = await fs.stat(full);
  const seen = stamps.get(full);
  if (seen?.mtimeMs === mtimeMs && seen.stamp.size === size) return seen.stamp;
  const digest = crypto.createHash('sha256');
  for await (const chunk of createReadStream(full)) digest.update(chunk);
  const stamp = { hash: digest.digest('hex'), size };
  if (stamps.size > 5000) stamps.clear();
  stamps.set(full, { mtimeMs, stamp });
  return stamp;
}
// Records from before sizes were kept have only the hash to go by. `seen` keeps what was
// read of the file, for comparing it with many records.
async function sameContent(full, { hash, size }, seen = {}) {
  try {
    seen.size ??= (await fs.stat(full)).size;
    if (size !== undefined && seen.size !== size) return false;
    seen.hash ??= (await stampOf(full)).hash;
    return seen.hash === hash;
  } catch {
    return false;
  }
}

// Whether a file is still at its path. Only one that's certainly not there is missing, not one
// that can't be read just now. On a disk that ignores case, a file renamed only in case still
// answers to its old name.
async function present(workspace, relative) {
  let real;
  try {
    real = await fs.realpath(await workspace.resolve(relative));
  } catch (e) {
    return !missingCode(e);
  }
  const now = path.relative(workspace.root, real).split(path.sep).join('/').normalize();
  const then = relative.normalize();
  return now === then || now.toLowerCase() !== then.toLowerCase();
}
// The folder a path is in, checked like any other path; null when it's gone.
async function folderOf(workspace, relative) {
  try {
    return await workspace.resolve(path.posix.dirname(relative));
  } catch (e) {
    if (missingCode(e)) return null;
    throw e;
  }
}
// The record Folio has of the file at a path.
function recordIn(workspace, index, relative) {
  const alias = workspace.index.files[relative];
  return (
    index.files[nameOf(relative)] || (alias && alias.storage !== 'adjacent' ? alias : null) || null
  );
}
async function recordAt(workspace, relative) {
  const dir = await folderOf(workspace, relative);
  return dir ? recordIn(workspace, await documentStore.readIndex(dir, workspace), relative) : null;
}

const pathsOf = (workspace, id) =>
  Object.keys(workspace.index.files).filter((p) => workspace.index.files[p].id === id);
// Where a document's file is, `preferred` first; null when it's missing.
async function pathOf(workspace, id, preferred) {
  const paths = pathsOf(workspace, id);
  if (paths.includes(preferred)) paths.unshift(preferred);
  let unclaimed = null;
  for (const relative of paths) {
    if (!(await present(workspace, relative))) continue;
    const record = await recordAt(workspace, relative);
    if (record?.id === id) return relative;
    // Its folder's records were deleted, and no other document has taken the file.
    if (!record) unclaimed ??= relative;
  }
  return unclaimed;
}

// The project's documents, with the record of each one Folio knows.
async function survey(workspace) {
  const files = [];
  const walk = (nodes) => {
    for (const n of nodes)
      if (n.kind === 'folder') walk(n.children || []);
      else if (isDocument(n.path)) files.push(n.path);
  };
  walk(await workspace.tree());
  const indexes = new Map();
  const found = [];
  for (const relative of files) {
    const dir = path.posix.dirname(relative);
    if (!indexes.has(dir))
      indexes.set(
        dir,
        await workspace
          .resolve(dir)
          .then((full) => documentStore.readIndex(full, workspace))
          .catch(() => null),
      );
    // With its folder's records unreadable, whose a file is can't be told.
    const index = indexes.get(dir);
    if (index)
      found.push({
        path: relative,
        full: path.join(workspace.root, ...relative.split('/')),
        kind: kindOf(relative),
        record: recordIn(workspace, index, relative),
      });
  }
  return found;
}

// Nothing of the reader's is kept for a document: no notes, conversations or backups.
async function blank(workspace, dir, id) {
  const { data } = await documentStore.readData(dir, id);
  if (data.annotations.length || data.note.trim()) return false;
  if (await fs.stat(path.join(workspace.meta, 'backups', id)).catch(() => null)) return false;
  // A conversation about two documents sits beside either of them.
  const dirs = new Set(Object.keys(workspace.index.files).map((p) => path.posix.dirname(p)));
  for (const relative of dirs) {
    const folder = await workspace.resolve(relative).catch(() => null);
    if (!folder) continue;
    const chats = await fs.readdir(path.join(folder, '.html-reader', 'ai')).catch(() => []);
    if (chats.some((name) => name.includes(id))) return false;
  }
  return true;
}

// What became of a missing document's file: `path` when that's certain, otherwise the files
// it may be, which are free for its notes to move to.
async function find(workspace, id, { was, entry } = {}, files) {
  was ??= pathsOf(workspace, id).at(-1);
  entry ??= workspace.index.files[was];
  if (!entry) return { was: null, path: null, likely: [] };
  // While its old folder still has its record, only the file moved, and another file with the
  // same record is in a copy of that folder.
  const left =
    (await present(workspace, path.posix.dirname(was))) &&
    (await recordAt(workspace, was).catch(() => null))?.id === id;
  const kind = kindOf(was);
  const own = [];
  const same = [];
  const maybe = [];
  // Files with its content that were opened already: they could be it just as well.
  let opened = false;
  for (const file of files || (await survey(workspace))) {
    const { path: relative, full, record } = file;
    if (file.kind !== kind || record?.not?.includes(id)) continue;
    if (record?.id === id) {
      (left ? maybe : own).push(relative);
      continue;
    }
    const matches = await sameContent(full, entry, file);
    if (!matches && nameOf(relative) !== nameOf(was)) continue;
    if (record && !(await blank(workspace, path.dirname(full), record.id).catch(() => false)))
      continue;
    (matches ? same : maybe).push(relative);
    if (matches && record) opened = true;
  }
  const sure = own.length ? own : opened ? [] : same;
  return sure.length === 1
    ? { was, path: sure[0], likely: [] }
    : { was, path: null, likely: [...own, ...same, ...maybe] };
}

// Makes a file the document's that was at `was`, with its notes and conversations beside it.
// They are copied before any record changes, and what they were copied from stays.
async function adopt(workspace, id, was, to, atomicWrite) {
  const full = await workspace.resolve(to);
  const dir = path.dirname(full);
  const index = await documentStore.readIndex(dir, workspace);
  const name = path.basename(full);
  const stamp = await stampOf(full);
  if (index.files[name]?.id !== id) {
    const from = await folderOf(workspace, was);
    const old = from && (await documentStore.readIndex(from, workspace));
    const record = old?.files[nameOf(was)];
    const { trashed, ...entry } = record?.id === id ? record : workspace.index.files[was];
    if (from && from !== dir) await documentStore.carry(from, dir, id, atomicWrite);
    if (from === dir && record?.id === id && nameOf(was) !== name) delete index.files[nameOf(was)];
    index.files[name] = { ...entry, ...stamp, storage: 'adjacent' };
    await documentStore.writeIndex(dir, index, atomicWrite);
    if (from && from !== dir && record?.id === id) {
      delete old.files[nameOf(was)];
      await documentStore.writeIndex(from, old, atomicWrite);
    }
  }
  if (dir !== workspace.root) workspace.index.files[to] = { id, ...stamp, storage: 'adjacent' };
  await forget(workspace, id, to);
  await workspace.persistIndex();
  if (was !== to) workspace.onMoved?.(was, to);
}
// Drops the paths a document is no longer at. Returns whether there were any.
async function forget(workspace, id, at) {
  let dropped = false;
  for (const relative of pathsOf(workspace, id)) {
    if (relative === at) continue;
    const here = await present(workspace, relative);
    if (here && (await recordAt(workspace, relative).catch(() => ({ id })))?.id === id) continue;
    delete workspace.index.files[relative];
    dropped = true;
  }
  return dropped;
}

// The missing documents of a file's kind that pass `test`. Ones the reader moved to the Trash
// in Folio aren't looked for: their notes wait for them to be put back.
async function missing(workspace, relative, test) {
  const ids = new Set();
  for (const [was, entry] of Object.entries(workspace.index.files))
    if (
      !ids.has(entry.id) &&
      !entry.trashed &&
      kindOf(was) === kindOf(relative) &&
      test(was, entry) &&
      !(await pathOf(workspace, entry.id).catch(() => was))
    )
      ids.add(entry.id);
  return [...ids];
}
// A file opened for the first time may be a missing document's, which then goes on here.
async function reclaim(workspace, relative, stamp, atomicWrite) {
  const dir = await folderOf(workspace, relative);
  const index = await documentStore.readIndex(dir, workspace);
  // The folder's documents, some of them perhaps only opened in another project so far.
  if (dir !== workspace.root)
    for (const [name, { id, hash, size }] of Object.entries(index.files))
      if (!name.includes('/'))
        workspace.index.files[path.posix.join(path.posix.dirname(relative), name)] ??= {
          id,
          hash,
          ...(size === undefined ? {} : { size }),
          storage: 'adjacent',
        };
  if (recordIn(workspace, index, relative)) return;
  const here = [];
  for (const id of await missing(workspace, relative, (_, entry) => entry.hash === stamp.hash)) {
    const found = await find(workspace, id);
    if (found.path === relative) here.push({ id, was: found.was });
  }
  if (here.length === 1) await adopt(workspace, here[0].id, here[0].was, relative, atomicWrite);
}
// The missing documents with notes that a file without any may be, for the reader to say.
// A name alone only counts while no other file has it, or every index.html would be asked about.
async function maybeWas(workspace, relative, entry) {
  const ids = await missing(
    workspace,
    relative,
    (was, other) =>
      other.id !== entry.id &&
      !entry.not?.includes(other.id) &&
      (other.hash === entry.hash || nameOf(was) === nameOf(relative)),
  );
  if (!ids.length) return [];
  const dir = path.dirname(await workspace.resolve(relative));
  if (!(await blank(workspace, dir, entry.id))) return [];
  const found = [];
  const files = await survey(workspace);
  const named = files.filter((f) => nameOf(f.path) === nameOf(relative)).length;
  for (const id of ids) {
    const { was, likely } = await find(workspace, id, {}, files);
    if (!likely.includes(relative)) continue;
    if (named > 1 && workspace.index.files[was].hash !== entry.hash) continue;
    const from = await folderOf(workspace, was);
    if (from && !(await blank(workspace, from, id))) found.push({ id, path: was });
  }
  return found;
}

module.exports = {
  stampOf,
  sameContent,
  present,
  folderOf,
  recordAt,
  pathsOf,
  pathOf,
  survey,
  blank,
  find,
  adopt,
  forget,
  reclaim,
  maybeWas,
};
