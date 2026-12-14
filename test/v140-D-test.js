// v0.14.0 workstream D: Workspace boards (persistence, placement, wrap-up layout, markdown plan),
// Artifacts (open, edit-in-place, user saves) and exports (PPTX/DOCX zips with the right parts,
// template colours/fonts/background, PDF passthrough), plus a full agent turn through the tools.
const http = require('http');
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { shell: { openExternal: async () => {}, openPath: async () => '' } };
  return origLoad.call(this, req, ...rest);
};
const JSZip = require('jszip');
const { Workspaces, sendFromBoard, buildWorkspaceTools, SCHEMAS: WS_SCHEMAS } = require('../src/workspace');
const art = require('../src/artifacts');
const { Artifacts, buildArtifactTools, readTemplate } = art;

let passed = 0;
const ok = (name) => { passed++; console.log('  ok -', name); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v140d-'));
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

(async () => {
  // ---------- boards ----------
  const events = [];
  const ws = new Workspaces({ dir: tmp, workDir: path.join(tmp, 'work'), emit: (e) => events.push(e) });
  ws.delay = 0;
  const b = ws.create('Study plan');
  const n1 = ws.add(b.id, { type: 'note', text: 'Physics: rotation is weak' });
  const n2 = ws.add(b.id, { type: 'checklist', title: 'This week', items: ['Revise torque', '[x] Mock test 3'] });
  const n3 = ws.add(b.id, { type: 'code', lang: 'py', text: 'for d in days:\n  plan(d)' });
  const n4 = ws.add(b.id, { type: 'link', url: 'https://ncert.nic.in/textbook.php', title: 'NCERT' });
  const n5 = ws.add(b.id, { type: 'image', src: 'C:\\pics\\a.png', title: 'Diagram', near: n1.id });
  const fr = ws.add(b.id, { type: 'frame', title: 'Ideas', w: 600, h: 400 });
  const inF = ws.add(b.id, { type: 'note', text: 'inside', frame: fr.id });
  const e1 = ws.connect(b.id, n1.id, n2.id, 'leads to');
  ws.update(b.id, n2.id, { check: 0 });
  ws.rename(b.id, 'JEE study plan');
  assert.deepStrictEqual(n2.items[1], { text: 'Mock test 3', done: true });
  const free = [n1, n2, n3, n4, n5, fr];
  for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) assert(!overlap(free[i], free[j]), `cards ${free[i].id} and ${free[j].id} overlap`);
  assert(inF.x >= fr.x && inF.y >= fr.y && inF.x + inF.w <= fr.x + fr.w && inF.y + inF.h <= fr.y + fr.h, 'card placed inside its frame');
  assert([[n1.x + n1.w + 60, n1.y], [n1.x, n1.y + n1.h + 60], [n1.x - n5.w - 60, n1.y], [n1.x, n1.y - n5.h - 60]].some(([x, y]) => n5.x === x && n5.y === y), 'near places it on a side of the card');
  assert.strictEqual(n4.y, n1.y, 'cards flow left to right in a row');
  ok('auto-placement: no overlaps, near and frame respected');

  // reload from disk in a fresh instance
  const ws2 = new Workspaces({ dir: tmp, workDir: path.join(tmp, 'work') });
  const r = ws2.get(b.id);
  assert.strictEqual(r.name, 'JEE study plan'); assert.strictEqual(r.cards.length, 7); assert.strictEqual(r.edges.length, 1);
  assert.strictEqual(r.edges[0].label, 'leads to'); assert.strictEqual(r.cards.find(c => c.id === n2.id).items[0].done, true);
  assert(fs.existsSync(path.join(tmp, 'workspaces', `${b.id}.json`)));
  ok('board persists to workspaces/<id>.json and reloads');

  // moving a frame moves what's inside
  ws.update(b.id, fr.id, { x: fr.x + 100, y: fr.y + 50 });
  assert.strictEqual(ws.get(b.id).cards.find(c => c.id === inF.id).x, inF.x);
  ok('moving a frame carries its cards');

  // user ops are saved but not echoed
  const before = events.length;
  const u = ws.userOp(b.id, { op: 'add', card: { type: 'note', text: 'mine', x: 900, y: 900 } });
  ws.userOp(b.id, { op: 'update', id: u.id, patch: { x: 950 } });
  ws.userOp(b.id, { op: 'view', view: { x: 10, y: 20, z: 0.8 } });
  assert.strictEqual(events.length, before); assert.strictEqual(u.by, 'user'); assert.strictEqual(ws.get(b.id).cards.find(c => c.id === u.id).x, 950);
  assert.deepStrictEqual(ws.get(b.id).view, { x: 10, y: 20, z: 0.8 });
  assert(/\(by user\)/.test(ws.contextText(ws.get(b.id))), 'context marks the user\'s cards');
  ok('user ops saved silently; context shows user cards');
  assert(events.some(e => e.op === 'add' && e.card.id === n1.id) && events.some(e => e.op === 'edge'));
  ok('Orbit\'s changes stream as workspace events');

  // list / new / delete
  const b2 = ws.create('Scratch');
  assert.strictEqual(ws.list().length, 2);
  ws.remove(b2.id); assert.strictEqual(ws.list().length, 1); assert(!fs.existsSync(path.join(tmp, 'workspaces', `${b2.id}.json`)));
  ok('list, new, delete boards');

  // ---------- wrap-up layout ----------
  const seq = Workspaces.layoutSteps(['A', 'B', 'C', 'D']);
  assert.strictEqual(seq.edges.length, 3); seq.nodes.reduce((p, n) => { assert(n.y > p, 'sequential steps go down'); return n.y; }, -1);
  const dag = Workspaces.layoutSteps([
    { id: 'plan', title: 'Plan the week' },
    { id: 'phy', title: 'Physics', after: ['plan'] },
    { id: 'chem', title: 'Chemistry', after: ['plan'] },
    { id: 'math', title: 'Maths', after: ['1'] },
    { id: 'mock', title: 'Mock test', after: ['phy', 'chem', 'Maths'] },
  ]);
  const L = Object.fromEntries(dag.nodes.map(n => [n.key, n]));
  assert.strictEqual(L.plan.layer, 0); assert.strictEqual(L.phy.layer, 1); assert.strictEqual(L.math.layer, 1); assert.strictEqual(L.mock.layer, 2);
  assert.strictEqual(dag.edges.length, 6);
  for (const e of dag.edges) assert(L[e.to].y > L[e.from].y, 'flow arrows point down');
  for (let i = 0; i < dag.nodes.length; i++) for (let j = i + 1; j < dag.nodes.length; j++) assert(!overlap(dag.nodes[i], dag.nodes[j]), 'flowchart nodes overlap');
  assert(Math.abs((L.plan.x + L.plan.w / 2) - dag.width / 2) < 1, 'single node centred');
  const cyc = Workspaces.layoutSteps([{ id: 'a', title: 'A', after: ['b'] }, { id: 'b', title: 'B', after: ['a'] }]);
  assert.strictEqual(cyc.nodes.length, 2); assert.notStrictEqual(cyc.nodes[0].y, cyc.nodes[1].y);
  ok('wrap-up layout: layered DAG, branches side by side, arrows down, cycles safe');

  const wr = await ws.wrapup(b.id, { title: 'JEE week plan', summary: 'Fix rotation first, then mocks.', checklist: ['Book a mock slot', 'Print formula sheet'], steps: [{ id: 'plan', title: 'Plan the week' }, { id: 'phy', title: 'Rotation drills', after: ['plan'] }, { id: 'chem', title: 'Organic revision', after: ['plan'] }, { id: 'mock', title: 'Mock test', after: ['phy', 'chem'] }] });
  const bd = ws.get(b.id); const frame = bd.cards.find(c => c.id === wr.frame.id);
  const kids = bd.cards.filter(c => c.frame === frame.id);
  assert.strictEqual(kids.filter(c => c.type === 'step').length, 4); assert.strictEqual(kids.filter(c => c.type === 'checklist').length, 1);
  for (const k of kids) assert(k.x >= frame.x && k.y >= frame.y && k.x + k.w <= frame.x + frame.w && k.y + k.h <= frame.y + frame.h, `${k.id} inside the plan frame`);
  for (const c of bd.cards.filter(c => !c.frame && c.id !== frame.id)) assert(!overlap(c, frame), 'plan frame does not cover existing cards');
  assert.strictEqual(bd.edges.filter(e => e.kind === 'flow').length, 4);
  const mdPlan = fs.readFileSync(wr.file, 'utf8');
  assert(wr.file.startsWith(path.join(tmp, 'work', 'workspaces')));
  assert(/^# JEE week plan/.test(mdPlan) && /- \[ \] Book a mock slot/.test(mdPlan) && /```mermaid\nflowchart TD/.test(mdPlan) && /plan --> phy/.test(mdPlan) && /_\(after 2, 3\)_/.test(mdPlan));
  await ws.wrapup(b.id, { title: 'Again', checklist: ['x'], steps: ['one', 'two'] });
  assert.strictEqual(ws.get(b.id).cards.filter(c => c.group === 'plan' && c.type === 'frame').length, 1, 'second wrap-up replaces the first');
  ok('wrap-up: frame with checklist + flowchart, markdown plan with mermaid, re-run replaces');

  // ---------- tools ----------
  const fakeAgent = { workspaces: ws, artifacts: null, queue: [], mainBusy: false, _drain() { this.drained = true; }, forwardToMain(t) { this.fwd = t; } };
  const T = buildWorkspaceTools(fakeAgent);
  const out = await T.workspace_add({ cards: [{ type: 'note', text: 'x' }, { type: 'text', title: 'T', text: 'y' }] });
  assert(/Added to "JEE study plan": c\d+ \(note/.test(out));
  const ids = out.match(/c\d+/g); assert(/Arrow e\d+/.test(await T.workspace_connect({ from: ids[0], to: ids[1] })));
  assert(/Updated/.test(await T.workspace_update({ id: ids[0], text: 'z', color: 'sage' })));
  assert(/Removed/.test(await T.workspace_update({ id: ids[1], remove: true })));
  assert(/Board "JEE study plan"/.test(await T.workspace_read({})));
  await assert.rejects(() => T.workspace_update({ id: 'nope' }), /No card nope/);
  assert(WS_SCHEMAS.map(s => s.function.name).join() === 'workspace_add,workspace_update,workspace_connect,workspace_clear,workspace_read,workspace_wrapup');
  sendFromBoard(fakeAgent, ws, b.id, 'map my week');
  assert(fakeAgent.queue[0].display === 'map my week' && /\[Workspace: the user is on the board "JEE study plan"/.test(fakeAgent.queue[0].text) && fakeAgent.drained);
  sendFromBoard(fakeAgent, ws, b.id, '', { wrapup: true }); assert(/workspace_wrapup/.test(fakeAgent.queue[1].text) && fakeAgent.queue[1].display === 'Wrap up this session');
  const nc = await T.workspace_clear({}); assert(/Cleared/.test(nc)); assert.strictEqual(ws.get(b.id).cards.length, 0);
  ok('workspace tools + board composer context');

  // ---------- artifacts ----------
  const aev = [];
  const store = { dir: tmp, getSettings: () => ({ pptTemplate: '' }) };
  const arts = new Artifacts({ dir: tmp, store, emit: (e) => aev.push(e) });
  const doc = arts.open({ kind: 'doc', title: 'Essay', content: '# Essay\n\nThe **mitochondria** is the powerhouse of the cell.\n\n- point one\n- point two\n' });
  // the user selected rendered text (no ** marks)
  const ed = arts.edit(doc.id, { find: 'The mitochondria is the powerhouse', replace: 'Mitochondria are the powerhouses' });
  assert(/Mitochondria are the powerhouses of the cell\./.test(arts.get(doc.id).content)); assert.strictEqual(ed.applied.text, 'Mitochondria are the powerhouses');
  arts.edit(doc.id, { find: 'point one\npoint two', replace: '- first\n- second' });
  assert(/- first\n- second/.test(arts.get(doc.id).content), 'selection across list items');
  assert.throws(() => arts.edit(doc.id, { find: 'not there at all', replace: 'x' }), /Couldn't find/);
  assert(aev.some(e => e.op === 'open') && aev.filter(e => e.op === 'edit').length === 2);
  arts.save(doc.id, '# Essay\n\nUser rewrote this.'); assert.strictEqual(new Artifacts({ dir: tmp, store }).get(doc.id).content, '# Essay\n\nUser rewrote this.');
  ok('doc artifact: open, edit in place through markdown marks, user save persists');

  const deck = arts.open({ kind: 'slides', title: 'Orbit pitch', content: JSON.stringify({ title: 'Orbit pitch', subtitle: 'Your desktop agent', slides: [{ layout: 'title', title: 'Orbit' }, { title: 'Why', bullets: ['Acts, not chats', 'Remembers you'] }, { layout: 'two', title: 'Then vs now', leftTitle: 'Then', left: ['Copy paste'], rightTitle: 'Now', right: ['Orbit does it'] }, { layout: 'quote', title: 'Users', quote: 'It just works', by: 'Affan' }] }) });
  assert.strictEqual(deck.content.slides.length, 4);
  const se = arts.edit(deck.id, { find: 'Remembers you', replace: 'Remembers what matters' });
  assert.strictEqual(se.applied.slide, 2); assert.deepStrictEqual(arts.get(deck.id).content.slides[1].bullets, ['Acts, not chats', 'Remembers what matters']);
  arts.edit(deck.id, { slide: 3, field: 'title', replace: 'Before and after' }); assert.strictEqual(arts.get(deck.id).content.slides[2].title, 'Before and after');
  const mdDeck = art.normSlides('## One\n- a\n- b\n## Two\n> quoted', 'Deck'); assert.strictEqual(mdDeck.slides.length, 3); assert.strictEqual(mdDeck.slides[2].layout, 'quote');
  ok('slides artifact: JSON and markdown specs, edit by text and by slide/field');

  const AT = buildArtifactTools({ artifacts: arts });
  assert(/Opened "Notes"/.test(await AT.artifact_open({ kind: 'doc', title: 'Notes', content: 'Hello **world**' })));
  assert(/Edited "Notes"/.test(await AT.artifact_edit({ find: 'Hello world', replace: 'Hi there' })));
  assert(/Hi there/.test(await AT.artifact_read({})));
  ok('artifact tools act on the open artifact');

  // ---------- exports ----------
  const outDir = path.join(tmp, 'out');
  const zipHas = async (file, parts) => { const buf = fs.readFileSync(file); assert.strictEqual(buf.slice(0, 2).toString(), 'PK', `${file} is a zip`); const z = await JSZip.loadAsync(buf); for (const p of parts) assert(z.file(p), `${path.basename(file)} has ${p}`); return z; };
  const px = await arts.export(deck.id, 'pptx', outDir);
  const pz = await zipHas(px.path, ['[Content_Types].xml', 'ppt/presentation.xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide4.xml']);
  assert(/Remembers what matters/.test(await pz.file('ppt/slides/slide2.xml').async('string')));
  assert.strictEqual(px.template, null);
  const dx = await arts.export(deck.id, 'docx', outDir);
  const dz = await zipHas(dx.path, ['[Content_Types].xml', 'word/document.xml', 'word/styles.xml']);
  assert(/Before and after/.test(await dz.file('word/document.xml').async('string')));
  const dd = await arts.export(doc.id, 'docx', outDir); await zipHas(dd.path, ['word/document.xml']);
  const dp = await arts.export(doc.id, 'pptx', outDir); await zipHas(dp.path, ['ppt/slides/slide1.xml']);
  ok('PPTX and DOCX exports are valid zips with the expected parts');

  // a PowerPoint template: background colour + fonts flow into the export
  const PptxGen = require('pptxgenjs'); const t = new PptxGen(); t.theme = { headFontFace: 'Trebuchet MS', bodyFontFace: 'Verdana' };
  t.defineSlideMaster({ title: 'M', background: { color: '0B3D5C' }, objects: [] }); t.addSlide({ masterName: 'M' }).addText('Template', { x: 1, y: 1, w: 4, h: 1 });
  const tplFile = path.join(tmp, 'Brand.pptx'); fs.writeFileSync(tplFile, await t.write({ outputType: 'nodebuffer' }));
  const tp = await readTemplate(tplFile);
  assert.strictEqual(tp.headFont, 'Trebuchet MS'); assert.strictEqual(tp.bodyFont, 'Verdana'); assert.strictEqual(tp.bgColor, '0B3D5C');
  store.getSettings = () => ({ pptTemplate: tplFile });
  const pt = await arts.export(deck.id, 'pptx', outDir); assert.strictEqual(pt.template, 'Brand.pptx');
  const tz = await JSZip.loadAsync(fs.readFileSync(pt.path)); const allXml = (await Promise.all(Object.keys(tz.files).filter(f => /slide(Layout)?\d+\.xml$/.test(f)).map(f => tz.file(f).async('string')))).join('');
  assert(/0B3D5C/.test(allXml) && /Trebuchet MS/.test(allXml) && /Verdana/.test(allXml), 'template colour and fonts used');
  // no setting: a template in <userData>/templates is found
  store.getSettings = () => ({}); fs.mkdirSync(path.join(tmp, 'templates'), { recursive: true }); fs.copyFileSync(tplFile, path.join(tmp, 'templates', 'House.pptx'));
  assert.strictEqual(art.findTemplate(store), path.join(tmp, 'templates', 'House.pptx'));
  ok('PPT template: colours, fonts, background read and applied; found in templates folder when unset');

  const pdfSrc = path.join(tmp, 'tiny.pdf');
  fs.writeFileSync(pdfSrc, '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  const pa = arts.open({ kind: 'pdf', path: pdfSrc });
  const pe = await arts.export(pa.id, 'pdf', outDir); assert.strictEqual(fs.readFileSync(pe.path).slice(0, 5).toString(), '%PDF-');
  await assert.rejects(() => arts.export(pa.id, 'pptx', outDir), /PDF only/);
  assert.throws(() => arts.open({ kind: 'pdf', path: '/nope.pdf' }), /\.pdf file/);
  ok('PDF artifact opens from a file and exports as %PDF (printToPDF exports are checked in v140-D-shots.js)');

  // ---------- a real agent turn: the model calls workspace_add, then artifact_open ----------
  const { Store } = require('../src/store'); const { Agent } = require('../src/agent');
  let call = 0; let firstReq = null;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', d => (body += d)); req.on('end', () => {
      const j = JSON.parse(body); call++; if (call === 1) firstReq = j;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); const sse = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
      if (call === 1) {
        sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'workspace_add', arguments: JSON.stringify({ cards: [{ type: 'note', text: 'Idea A' }, { type: 'checklist', title: 'Todo', items: ['x'] }] }) } }] } }] });
        sse({ choices: [{ delta: { tool_calls: [{ index: 1, id: 't2', function: { name: 'artifact_open', arguments: JSON.stringify({ kind: 'doc', title: 'Draft', content: '# Draft\n\nHello' }) } }] } }] });
      } else sse({ choices: [{ delta: { content: 'On the board.' } }], usage: { total_tokens: 50 } });
      res.write('data: [DONE]\n\n'); res.end();
    });
  });
  await new Promise(r => server.listen(0, r));
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140d-agent-'));
  const st = new Store(ud, null); st.saveSettings({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'fake', apiKey: 'k', approvalMode: 'never' });
  const evs = []; const agent = new Agent({ store: st, emit: (e) => evs.push(e), reachOut: () => {} });
  agent.workspaces = new Workspaces({ dir: ud, workDir: st.workDir, emit: (e) => agent.emit(e) }); agent.workspaces.delay = 0;
  agent.artifacts = new Artifacts({ dir: ud, store: st, emit: (e) => agent.emit(e) });
  const done = new Promise(r => { const iv = setInterval(() => { if (evs.some(e => e.type === 'assistant_end')) { clearInterval(iv); r(); } }, 50); });
  const bid = agent.workspaces.create('Live').id;
  sendFromBoard(agent, agent.workspaces, bid, 'brainstorm');
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error('agent turn timed out')), 15000))]);
  server.close();
  const names = firstReq.tools.map(t => t.function.name);
  assert(['workspace_add', 'workspace_wrapup', 'artifact_open', 'artifact_edit'].every(n => names.includes(n)), 'tools offered to the model');
  assert(/# Workspace/.test(firstReq.messages[0].content) && /# Artifacts/.test(firstReq.messages[0].content), 'system prompt explains them');
  assert(firstReq.messages.some(m => /\[Workspace: the user is on the board "Live"/.test(typeof m.content === "string" ? m.content : JSON.stringify(m.content))));
  assert.strictEqual(agent.workspaces.get(bid).cards.length, 2);
  assert(evs.filter(e => e.type === 'workspace' && e.op === 'add').length === 2 && evs.some(e => e.type === 'artifact' && e.op === 'open'));
  const um = evs.find(e => e.type === 'user_message'); assert.strictEqual(um.text, 'brainstorm', 'chat shows only what the user typed');
  ok('agent turn: board context in, workspace_add + artifact_open run and stream events');

  console.log(`\nv140-D: ${passed} checks passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
