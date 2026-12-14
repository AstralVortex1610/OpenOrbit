// v0.14 workstream E: file checkpoints (undo for write / edit / move / delete / copy to the PC),
// conflicts, cleanup by age, the size cap, big files skipped with a note, and the agent tools.
const path = require('path'); const fs = require('fs'); const os = require('os');
const Module = require('module'); const orig = Module._load;
Module._load = function (r, ...a) { if (r === 'electron') return { shell: {}, nativeImage: null }; return orig.call(this, r, ...a); };
const { Checkpoints, FILE_SCHEMAS } = require('../src/checkpoints');
const { Store } = require('../src/store'); const { buildTools, allSchemas } = require('../src/tools');
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok ', m); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ck-'));
const user = path.join(tmp, 'Documents'); fs.mkdirSync(user);
const read = (f) => fs.readFileSync(f, 'utf8');

(async () => {
  let clock = Date.now();
  const events = [];
  const ck = new Checkpoints({ dir: path.join(tmp, 'data', 'checkpoints'), emit: (e) => events.push(e), now: () => clock, maxFileBytes: 1024 * 1024 });
  const store = new Store(path.join(tmp, 'data'), null);
  store.saveSettings({ approvalMode: 'never' });
  const asks = []; let answer = true;
  const agent = { store, checkpoints: ck, hub: null, emit: () => {}, requestApproval: async (lane, title, detail) => { asks.push(title + ' | ' + detail); return answer; } };
  const T = buildTools(agent, { id: 'main' });
  assert(FILE_SCHEMAS.every(f => allSchemas(agent).some(t => t.function.name === f.function.name)), 'edit_file, move_file, delete_file and undo_last are agent tools');

  // write_file over an existing file -> undo restores the old content
  const notes = path.join(user, 'notes.txt'); fs.writeFileSync(notes, 'version 1');
  let r = await T.write_file({ path: notes, content: 'version 2' });
  assert(r.checkpoint && r.checkpoint.action === 'write' && read(notes) === 'version 2', 'write_file keeps a checkpoint: ' + r.checkpoint.label);
  assert(events.some(e => e.type === 'checkpoints_changed'), 'a checkpoint event is emitted (the chat shows an Undo chip)');
  let u = ck.restore(r.checkpoint.id);
  assert(u.ok && read(notes) === 'version 1', 'undo puts the old content back');
  assert(!ck.restore(r.checkpoint.id).ok, 'the same checkpoint can\'t be undone twice');

  // write_file creating a new file -> undo removes it
  const fresh = path.join(user, 'new', 'plan.md');
  r = await T.write_file({ path: fresh, content: '# plan' });
  assert(r.checkpoint.action === 'create', 'creating a file is recorded as create');
  assert(ck.restore(r.checkpoint.id).ok && !fs.existsSync(fresh), 'undo of a created file removes it');

  // edit_file -> undo
  fs.writeFileSync(notes, 'alpha beta gamma');
  r = await T.edit_file({ path: notes, old_text: 'beta', new_text: 'BETA' });
  assert(read(notes) === 'alpha BETA gamma' && r.checkpoint.action === 'edit', 'edit_file edits and keeps a checkpoint');
  assert(ck.restore(r.checkpoint.id).ok && read(notes) === 'alpha beta gamma', 'undo of an edit restores the file');
  let err = ''; try { await T.edit_file({ path: notes, old_text: 'a', new_text: 'b' }); } catch (e) { err = e.message; }
  assert(/appears \d+ times/.test(err), 'edit_file refuses an ambiguous match');

  // delete_file -> undo recreates it (file and folder)
  const doc = path.join(user, 'essay.docx'); fs.writeFileSync(doc, Buffer.from([1, 2, 3, 4]));
  store.saveSettings({ approvalMode: 'risky' }); asks.length = 0; answer = true;
  r = await T.delete_file({ path: doc });
  assert(asks.length === 1 && /Delete this file/.test(asks[0]) && !fs.existsSync(doc) && /can be undone/.test(r.text), 'delete_file asks first, deletes, says it can be undone');
  assert(ck.restore(r.checkpoint.id).ok && Buffer.compare(fs.readFileSync(doc), Buffer.from([1, 2, 3, 4])) === 0, 'undo of a delete brings the file back byte for byte');
  const folder = path.join(user, 'Project'); fs.mkdirSync(path.join(folder, 'src'), { recursive: true }); fs.writeFileSync(path.join(folder, 'src', 'a.js'), 'x'); fs.writeFileSync(path.join(folder, 'README'), 'y');
  r = await T.delete_file({ path: folder });
  assert(!fs.existsSync(folder) && ck.restore(r.checkpoint.id).ok && read(path.join(folder, 'src', 'a.js')) === 'x' && read(path.join(folder, 'README')) === 'y', 'undo of a folder delete restores the whole folder');
  answer = false; asks.length = 0;
  r = await T.delete_file({ path: doc });
  assert(/declined/.test(r) && fs.existsSync(doc), 'a declined delete deletes nothing');
  store.saveSettings({ approvalMode: 'never' }); answer = true;

  // move_file -> undo moves it back; a replaced file at the destination comes back too
  const a = path.join(user, 'a.txt'); const b = path.join(user, 'sub', 'b.txt');
  fs.writeFileSync(a, 'AAA');
  r = await T.move_file({ from: a, to: b });
  assert(!fs.existsSync(a) && read(b) === 'AAA' && /Moved a.txt to sub as b.txt/.test(r.checkpoint.label), 'move_file moves: ' + r.checkpoint.label);
  assert(ck.restore(r.checkpoint.id).ok && read(a) === 'AAA' && !fs.existsSync(b), 'undo moves it back');
  fs.writeFileSync(b, 'old B');
  r = await T.move_file({ from: a, to: b });
  assert(read(b) === 'AAA', 'move over an existing file replaces it');
  assert(ck.restore(r.checkpoint.id).ok && read(a) === 'AAA' && read(b) === 'old B', 'undo restores both the moved file and the one it replaced');

  // conflicts: the file changed after Orbit's change -> asks, and keeps the newer version as a checkpoint
  fs.writeFileSync(notes, 'mine');
  r = await T.write_file({ path: notes, content: 'orbit wrote this' });
  fs.writeFileSync(notes, 'user typed more after Orbit');
  u = ck.restore(r.checkpoint.id);
  assert(!u.ok && /changed again/.test(u.conflict) && read(notes) === 'user typed more after Orbit', 'a changed file is a conflict; nothing is overwritten without OK');
  u = ck.restore(r.checkpoint.id, { force: true });
  assert(u.ok && read(notes) === 'mine', 'with OK it restores');
  const saved = ck.list().find(c => c.action === 'restore' && c.path === notes);
  assert(saved && ck.restore(saved.id).ok && read(notes) === 'user typed more after Orbit', 'the newer version was checkpointed first, so the undo can be undone');
  // conflict on delete: something new sits at the path
  fs.writeFileSync(doc, 'v1'); r = await T.delete_file({ path: doc }); fs.writeFileSync(doc, 'a new essay');
  u = ck.restore(r.checkpoint.id);
  assert(!u.ok && /new essay.docx|new essay/.test(u.conflict), 'restoring a deleted file over a new one is a conflict');
  // conflict on move: the moved file was edited at its new place
  const m1 = path.join(user, 'm1.txt'); const m2 = path.join(user, 'm2.txt'); fs.writeFileSync(m1, 'one');
  r = await T.move_file({ from: m1, to: m2 }); fs.writeFileSync(m2, 'one, edited');
  u = ck.restore(r.checkpoint.id);
  assert(!u.ok && /changed after the move/.test(u.conflict), 'moving back an edited file is a conflict');
  assert(ck.restore(r.checkpoint.id, { force: true }).ok && read(m1) === 'one, edited' && !fs.existsSync(m2), 'forced: it moves back with the edits');

  // undo_last tool: newest first; conflict asks the user
  fs.writeFileSync(notes, 'n1');
  await T.write_file({ path: notes, content: 'n2' });
  let t = await T.undo_last({});
  assert(/Undone/.test(t) && read(notes) === 'n1', 'undo_last undoes the newest change: ' + t);
  await T.write_file({ path: notes, content: 'n3' }); fs.writeFileSync(notes, 'n4 by user');
  answer = false; asks.length = 0;
  t = await T.undo_last({});
  assert(asks.length === 1 && /Undo anyway/.test(asks[0]) && /Not undone/.test(t) && read(notes) === 'n4 by user', 'undo_last on a changed file asks, and no keeps it');
  answer = true;

  // sandbox_apply-style copy onto the PC (folder) -> undo
  const dest = path.join(user, 'site'); fs.mkdirSync(dest); fs.writeFileSync(path.join(dest, 'index.html'), 'old site');
  const g = await ck.guard('copy', dest, { tool: 'sandbox_apply' }, () => { fs.writeFileSync(path.join(dest, 'index.html'), 'new site'); fs.writeFileSync(path.join(dest, 'extra.css'), 'x'); });
  assert(ck.restore(g.checkpoint.id).ok && read(path.join(dest, 'index.html')) === 'old site' && !fs.existsSync(path.join(dest, 'extra.css')), 'a folder copied over is put back exactly');

  // big files: skipped with a note, the action still happens
  const big = path.join(user, 'video.bin'); fs.writeFileSync(big, Buffer.alloc(2 * 1024 * 1024, 1));
  r = await T.delete_file({ path: big });
  assert(!fs.existsSync(big) && r.checkpoint.skipped && /No undo: file is 2 MB/.test(r.text), 'a file over the limit is deleted without a copy, and the tool says so: ' + r.text);

  // cleanup: older than 7 days go; total size capped, oldest first
  const ck2 = new Checkpoints({ dir: path.join(tmp, 'ck2'), now: () => clock, maxBytes: 250 * 1024 });
  const f = path.join(user, 'blob.bin');
  const ids = [];
  for (let i = 0; i < 4; i++) { fs.writeFileSync(f, Buffer.alloc(100 * 1024, i)); const c = await ck2.guard('write', f, {}, () => fs.writeFileSync(f, 'x')); ids.push(c.checkpoint.id); clock += 1000; }
  const left = ck2.list().map(c => c.id);
  assert(left.length === 2 && left.includes(ids[3]) && left.includes(ids[2]) && !left.includes(ids[0]), 'size cap: the oldest are removed first (' + left.length + ' of 4 kept under 250 KB)');
  clock += 8 * 24 * 3600e3;
  const pr = ck2.prune();
  assert(pr.removed === 2 && ck2.list().length === 0, 'checkpoints older than 7 days are cleaned up');
  // and on start-up
  fs.writeFileSync(f, 'z'); await ck2.guard('write', f, {}, () => fs.writeFileSync(f, 'w'));
  clock += 8 * 24 * 3600e3;
  const ck3 = new Checkpoints({ dir: path.join(tmp, 'ck2'), now: () => clock });
  assert(ck3.list().length === 0, 'old checkpoints are also cleaned when Orbit starts');

  // list for Settings
  const list = ck.list();
  assert(list.length > 5 && list[0].at >= list[list.length - 1].at && list.every(c => c.label && c.path), 'Settings list: newest first, each with a label and path');
  console.log('\nPASS v140-E-test'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
