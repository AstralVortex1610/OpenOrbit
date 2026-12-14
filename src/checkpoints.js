// Orbit — undo for file actions (v0.14). Before a tool changes, overwrites, moves or deletes a file on
// the user's PC, a copy of what was there is kept under %APPDATA%\Orbit\checkpoints\<id>\ with a
// meta.json (original path, action, time, a fingerprint of the result). Restoring puts things back:
// recreate a deleted file, move a moved file back, restore the old content, or remove a file the tool
// created. If the file was changed again since, restore reports a conflict and only overwrites when
// told to (force), and even then the newer version is checkpointed first, so nothing is ever lost.
// Checkpoints older than 7 days go, and the folder is capped (500 MB by default, oldest first).
// Files over 50 MB are not copied; the action still happens and the tool says there is no undo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 24 * 3600e3;
const MB = 1024 * 1024;
const VERBS = { write: 'Overwrote', create: 'Created', edit: 'Edited', delete: 'Deleted', move: 'Moved', copy: 'Copied over', restore: 'Replaced while undoing' };

function walk(p) { // every file under p (or p itself), sorted, with sizes
  const out = [];
  const go = (f, rel) => {
    let st; try { st = fs.lstatSync(f); } catch { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(f).sort()) go(path.join(f, n), rel ? rel + '/' + n : n); }
    else if (st.isFile()) out.push({ f, rel, size: st.size, mtime: st.mtimeMs });
  };
  go(p, '');
  return out;
}
function sizeOf(p) { return walk(p).reduce((a, x) => a + x.size, 0); }
// Fingerprint of what is at p now: null when nothing is there. Big files use size+mtime, not content.
function fingerprint(p, bigFile = 50 * MB) {
  if (!fs.existsSync(p)) return null;
  const h = crypto.createHash('sha1');
  const isDir = fs.statSync(p).isDirectory();
  h.update(isDir ? 'dir\0' : 'file\0');
  for (const x of walk(p)) {
    h.update(x.rel + '\0' + x.size + '\0');
    if (x.size > bigFile) h.update(String(x.mtime)); else h.update(fs.readFileSync(x.f));
  }
  return h.digest('hex');
}
function removePath(p) { fs.rmSync(p, { recursive: true, force: true }); }
function movePath(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
    fs.cpSync(from, to, { recursive: true, force: true }); removePath(from); // another drive
  }
}

class Checkpoints {
  constructor({ dir, emit, maxBytes = 500 * MB, maxAgeMs = 7 * DAY, maxFileBytes = 50 * MB, now } = {}) {
    this.dir = dir; this.emit = emit || (() => {});
    this.maxBytes = maxBytes; this.maxAgeMs = maxAgeMs; this.maxFileBytes = maxFileBytes;
    this.now = now || (() => Date.now());
    fs.mkdirSync(dir, { recursive: true });
    this.prune();
  }

  _meta(id) { try { return JSON.parse(fs.readFileSync(path.join(this.dir, id, 'meta.json'), 'utf8')); } catch { return null; } }
  _saveMeta(m) { fs.writeFileSync(path.join(this.dir, m.id, 'meta.json'), JSON.stringify(m, null, 1)); }
  _stamp() { const t = this.now(); this._lastAt = Math.max(t, (this._lastAt || 0) + 1); return this._lastAt; } // strictly increasing
  _id() { return new Date(this.now()).toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex'); }

  // Call before acting. action: write | edit | delete | move | copy | restore. For move, to = destination.
  // Returns a pending checkpoint; pass it to commit() after the action worked, or drop() if it failed.
  before(action, target, { to, lane, tool } = {}) {
    const full = path.resolve(String(target));
    const existed = fs.existsSync(full);
    const isDir = existed && fs.statSync(full).isDirectory();
    const size = existed ? sizeOf(full) : 0;
    const id = this._id();
    const m = { id, at: this._stamp(), action: action === 'write' && !existed ? 'create' : action, path: full, to: to ? path.resolve(String(to)) : null, existed, isDir, size, lane: lane || null, tool: tool || null, skipped: false };
    // a copy that would replace something at the destination also keeps what was there
    if (action === 'move' && m.to && fs.existsSync(m.to)) { m.replaced = true; m.replacedSize = sizeOf(m.to); }
    const keep = action === 'move' ? (m.replaced ? m.replacedSize : 0) : (existed ? size : 0);
    if (keep > this.maxFileBytes) { m.skipped = true; m.note = `No undo: ${isDir ? 'folder' : 'file'} is ${Math.round(keep / MB)} MB (over ${Math.round(this.maxFileBytes / MB)} MB).`; return { m, pending: true }; }
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    if (existed && action !== 'move') fs.cpSync(full, path.join(this.dir, id, 'data'), { recursive: true });
    if (m.replaced) fs.cpSync(m.to, path.join(this.dir, id, 'replaced'), { recursive: true });
    return { m, pending: true };
  }

  commit(cp) {
    if (!cp || !cp.pending) return null;
    cp.pending = false;
    const m = cp.m;
    if (m.skipped) return this.view(m);
    m.after = fingerprint(m.action === 'move' ? m.to : m.path, this.maxFileBytes);
    m.stored = sizeOf(path.join(this.dir, m.id));
    this._saveMeta(m);
    this.prune(m.id);
    const v = this.view(m);
    this.emit({ type: 'checkpoints_changed', checkpoint: v });
    return v;
  }
  drop(cp) { if (cp && cp.pending) { cp.pending = false; if (!cp.m.skipped) removePath(path.join(this.dir, cp.m.id)); } }

  // Run fn() with a checkpoint around it. Returns { value, checkpoint } (checkpoint is the public view).
  async guard(action, target, opts, fn) {
    const cp = this.before(action, target, opts);
    let value; try { value = await fn(); } catch (e) { this.drop(cp); throw e; }
    return { value, checkpoint: this.commit(cp) };
  }

  view(m) {
    const name = path.basename(m.path);
    let label = `${VERBS[m.action] || m.action} ${name}`;
    if (m.action === 'move') {
      const to = path.basename(m.to);
      label = path.dirname(m.to) === path.dirname(m.path) ? `Renamed ${name} to ${to}` : `Moved ${name} to ${path.basename(path.dirname(m.to))}${to !== name ? ` as ${to}` : ''}`;
    }
    return { id: m.id, at: m.at, action: m.action, path: m.path, to: m.to, isDir: !!m.isDir, size: m.size, stored: m.stored || 0, label, skipped: !!m.skipped, note: m.note || null, restoredAt: m.restoredAt || null, lane: m.lane };
  }
  list() {
    let ids = []; try { ids = fs.readdirSync(this.dir); } catch {}
    return ids.map(id => this._meta(id)).filter(Boolean).sort((a, b) => b.at - a.at).map(m => this.view(m));
  }
  get(id) { const m = this._meta(String(id || '').replace(/[^\w-]/g, '')); return m ? this.view(m) : null; }

  // What restoring would do, and whether something changed since (a conflict needs the user's OK).
  check(id) {
    const m = this._meta(String(id || '').replace(/[^\w-]/g, ''));
    if (!m) return { ok: false, error: 'That checkpoint is gone (checkpoints are kept for 7 days).' };
    if (m.restoredAt) return { ok: false, error: 'Already undone.' };
    const now = (p) => fingerprint(p, this.maxFileBytes);
    const name = path.basename(m.path);
    switch (m.action) {
      case 'create': { const cur = now(m.path); if (cur === null) return { ok: true, nothing: true, plan: `${name} is already gone.` }; return { ok: true, plan: `Remove ${name}, which Orbit created.`, conflict: cur !== m.after ? `${name} was changed after Orbit created it. Undoing removes those changes too.` : null }; }
      case 'delete': return { ok: true, plan: `Bring back ${name}.`, conflict: fs.existsSync(m.path) ? `There is a new ${name} at that spot now. Undoing replaces it with the old one.` : null };
      case 'move': {
        const cur = now(m.to); if (cur === null) return { ok: false, error: `${path.basename(m.to)} isn't at ${m.to} any more, so it can't be moved back.` };
        const why = [];
        if (cur !== m.after) why.push(`${path.basename(m.to)} was changed after the move.`);
        if (fs.existsSync(m.path)) why.push(`There is a new ${name} where it used to be. Undoing replaces it.`);
        return { ok: true, plan: `Move ${path.basename(m.to)} back to ${m.path}.`, conflict: why.length ? why.join(' ') : null };
      }
      default: { // write, edit, copy, restore: put the old content back
        const cur = now(m.path);
        return { ok: true, plan: `Put back the earlier ${name}.`, conflict: cur !== null && cur !== m.after ? `${name} was changed again after Orbit ${m.action === 'edit' ? 'edited' : 'wrote'} it. Undoing replaces those changes.` : null };
      }
    }
  }

  // Undo one checkpoint. Without force, a conflict is reported back and nothing changes.
  restore(id, { force = false } = {}) {
    const c = this.check(id);
    if (!c.ok) return c;
    const m = this._meta(String(id).replace(/[^\w-]/g, ''));
    if (m.skipped) return { ok: false, error: m.note || 'No copy was kept for this one.' };
    if (c.conflict && !force) return { ok: false, conflict: c.conflict, plan: c.plan, id: m.id };
    const data = path.join(this.dir, m.id, 'data');
    // whatever gets replaced or removed now is checkpointed first, so an undo can itself be undone
    const held = []; const save = (p) => { if (fs.existsSync(p)) held.push(this.before('restore', p, { tool: 'undo' })); };
    switch (m.action) {
      case 'create': if (!c.nothing) { if (c.conflict) save(m.path); removePath(m.path); } break;
      case 'delete': if (fs.existsSync(m.path)) { save(m.path); removePath(m.path); } fs.mkdirSync(path.dirname(m.path), { recursive: true }); fs.cpSync(data, m.path, { recursive: true }); break;
      case 'move': {
        if (fs.existsSync(m.path)) { save(m.path); removePath(m.path); }
        movePath(m.to, m.path);
        const rep = path.join(this.dir, m.id, 'replaced'); if (m.replaced && fs.existsSync(rep)) fs.cpSync(rep, m.to, { recursive: true });
        break;
      }
      default:
        if (c.conflict) save(m.path);
        if (fs.existsSync(m.path)) removePath(m.path);
        fs.mkdirSync(path.dirname(m.path), { recursive: true });
        if (m.existed) fs.cpSync(data, m.path, { recursive: true });
    }
    held.forEach(cp => this.commit(cp)); // fingerprinted after the undo, so undoing the undo works cleanly
    m.restoredAt = this.now(); this._saveMeta(m);
    const v = this.view(m);
    this.emit({ type: 'checkpoints_changed', checkpoint: v, restored: true });
    return { ok: true, restored: v, message: `Undone: ${c.plan}` };
  }

  // The newest checkpoint not yet undone (optionally from one lane).
  last(lane) { return this.list().find(c => !c.restoredAt && !c.skipped && (!lane || c.lane === lane)) || null; }

  // Drop checkpoints older than maxAge, then the oldest ones until the folder fits maxBytes.
  prune(keepId) {
    let ids = []; try { ids = fs.readdirSync(this.dir); } catch { return { removed: 0 }; }
    const all = ids.map(id => { const m = this._meta(id); return { id, at: m ? m.at : 0, size: m && m.stored != null ? m.stored : sizeOf(path.join(this.dir, id)) }; });
    let removed = 0; const cut = this.now() - this.maxAgeMs;
    const keep = [];
    for (const x of all) { if (x.at < cut && x.id !== keepId) { removePath(path.join(this.dir, x.id)); removed++; } else keep.push(x); }
    keep.sort((a, b) => a.at - b.at);
    let total = keep.reduce((a, x) => a + x.size, 0);
    for (const x of keep) { if (total <= this.maxBytes) break; if (x.id === keepId) continue; removePath(path.join(this.dir, x.id)); total -= x.size; removed++; }
    return { removed, total };
  }
}

// Agent tools that change files on the PC, all with a checkpoint: edit_file, move_file, delete_file, undo_last.
const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const FILE_SCHEMAS = [
  fn('edit_file', 'Change part of a text file: replaces old_text with new_text (old_text must match exactly once, unless all=true). Undo is kept.', { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, all: { type: 'boolean' } }, ['path', 'old_text', 'new_text']),
  fn('move_file', 'Move or rename a file or folder on this computer. Undo is kept.', { from: { type: 'string' }, to: { type: 'string' } }, ['from', 'to']),
  fn('delete_file', 'Delete a file or folder on this computer (the user approves it). A copy is kept for 7 days so it can be undone.', { path: { type: 'string' } }, ['path']),
  fn('undo_last', 'Undo your most recent file change (write, edit, move, delete or copy to the PC), or a specific one by checkpoint id. Use when the user asks to undo or revert what you did to a file.', { id: { type: 'string', description: 'Checkpoint id; omit for the latest.' } }),
];

function fileTools({ agent, lane, resolvePath, needApproval }) {
  const ck = () => agent.checkpoints || null;
  const guard = async (action, target, opts, fn) => {
    const c = ck(); if (!c) return { value: await fn(), checkpoint: null };
    return c.guard(action, target, { lane: lane.id, ...opts }, fn);
  };
  const out = (text, checkpoint) => ({ text: checkpoint && checkpoint.skipped ? `${text} (${checkpoint.note})` : text, checkpoint });
  return {
    async edit_file({ path: p, old_text, new_text, all }) {
      const rp = await resolvePath(p, agent.store.workDir, true); const full = rp.full;
      if (!fs.existsSync(full)) throw new Error(`${full} doesn't exist. Use write_file to create it.`);
      const text = fs.readFileSync(full, 'utf8'); const old = String(old_text ?? '');
      if (!old) throw new Error('old_text is empty.');
      const n = text.split(old).length - 1;
      if (!n) throw new Error(`old_text wasn't found in ${path.basename(full)}. Read the file and copy the text exactly.`);
      if (n > 1 && !all) throw new Error(`old_text appears ${n} times in ${path.basename(full)}. Give more surrounding text, or set all=true.`);
      const next = all ? text.split(old).join(String(new_text ?? '')) : text.replace(old, () => String(new_text ?? ''));
      const { checkpoint } = await guard('edit', full, { tool: 'edit_file' }, () => fs.writeFileSync(full, next));
      return out(`Edited ${full} (${n > 1 ? n + ' places' : '1 place'}).`, checkpoint);
    },
    async move_file({ from, to }) {
      const a = (await resolvePath(from, agent.store.workDir, true)).full;
      let b = (await resolvePath(to, agent.store.workDir, true)).full;
      if (!fs.existsSync(a)) throw new Error(`${a} doesn't exist.`);
      if (fs.existsSync(b) && fs.statSync(b).isDirectory() && !fs.statSync(a).isDirectory()) b = path.join(b, path.basename(a));
      if (path.resolve(a) === path.resolve(b)) return 'Nothing to do: same place.';
      if (fs.existsSync(b) && needApproval(true)) {
        const ok = await agent.requestApproval(lane.id, 'Replace this file?', `${a}\n→ ${b}\n\nSomething with that name is already there.`);
        if (!ok) return 'The user declined. Nothing was moved.';
      }
      const { checkpoint } = await guard('move', a, { to: b, tool: 'move_file' }, () => { if (fs.existsSync(b)) removePath(b); movePath(a, b); });
      return out(`Moved to ${b}.`, checkpoint);
    },
    async delete_file({ path: p }) {
      const full = (await resolvePath(p, agent.store.workDir, true)).full;
      if (!fs.existsSync(full)) return `${full} doesn't exist.`;
      const st = fs.statSync(full);
      if (needApproval(true)) {
        const ok = await agent.requestApproval(lane.id, st.isDirectory() ? 'Delete this folder?' : 'Delete this file?', `${full}\n\n${st.isDirectory() ? 'The whole folder goes. ' : ''}You can undo it for 7 days.`);
        if (!ok) return 'The user declined. Nothing was deleted.';
      }
      const { checkpoint } = await guard('delete', full, { tool: 'delete_file' }, () => removePath(full));
      return out(`Deleted ${full}.${checkpoint && !checkpoint.skipped ? ' It can be undone.' : ''}`, checkpoint);
    },
    async undo_last({ id }) {
      const c = ck(); if (!c) return 'Undo is not available.';
      const cp = id ? c.get(id) : c.last();
      if (!cp) return 'There is nothing to undo.';
      let r = c.restore(cp.id);
      if (!r.ok && r.conflict) {
        const ok = await agent.requestApproval(lane.id, 'Undo anyway?', `${cp.label}\n\n${r.conflict}\n\nThe current version is kept as a checkpoint, so this can be reversed too.`);
        if (!ok) return `Not undone: ${r.conflict} The user said to leave it.`;
        r = c.restore(cp.id, { force: true });
      }
      return r.ok ? `${r.message} (${cp.label}, ${new Date(cp.at).toLocaleString()})` : `Couldn't undo: ${r.error || r.conflict}`;
    },
  };
}

module.exports = { Checkpoints, FILE_SCHEMAS, fileTools, fingerprint };
