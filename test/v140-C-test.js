// v0.14 Study Mode (workstream C): notebook, math_check (SymPy and mathjs, with and without Python),
// whiteboard/canvas spec validation, and the Study flag through the agent (prompt, thinking, cards).
// Run: node test/v140-C-test.js
const http = require('http'); const Module = require('module'); const path = require('path'); const fs = require('fs'); const os = require('os');
const origLoad = Module._load;
Module._load = function (req, ...rest) { if (req === 'electron') return { shell: { openExternal: async () => {}, openPath: async () => '' } }; return origLoad.call(this, req, ...rest); };
const S = require('../src/study');
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok ', m); };
const wait = (fn, ms = 8000) => new Promise((r, x) => { const t0 = Date.now(); const t = setInterval(() => { if (fn()) { clearInterval(t); r(); } else if (Date.now() - t0 > ms) { clearInterval(t); x(new Error('timeout')); } }, 30); });

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-140C-'));

  // ---------------- notebook ----------------
  const nb = new S.Notebook(path.join(dir, 'memory'));
  assert(/empty/.test(nb.read({})), 'empty notebook says so');
  nb.update({ subject: 'Physics', chapter: 'Kinematics', concepts: [{ name: 'Velocity', summary: 'rate of change of position, $v = dx/dt$' }], notation: [{ symbol: 'v_0', meaning: 'initial velocity', units: 'm/s' }, { symbol: 'g', meaning: 'acceleration due to gravity', units: 'm/s^2' }], colors: [{ color: 'blue', meaning: 'formulas' }, { color: 'green', meaning: 'velocity' }], layout: 'title top-left, diagram left, formulas right in blue', links: ['Maths / Calculus: derivative'] });
  const f1 = path.join(dir, 'memory', 'study', 'physics', 'kinematics.md');
  assert(fs.existsSync(f1), 'saved to memory/study/<subject>/<chapter>.md');
  const md1 = fs.readFileSync(f1, 'utf8');
  assert(/## Notation[\s\S]*\| v_0 \| initial velocity \| m\/s \|/.test(md1) && /## Colour key[\s\S]*- blue: formulas/.test(md1), 'markdown has notation table and colour key');
  // merge: same concept updated, new ones appended, no duplicates
  nb.update({ subject: 'physics', chapter: 'kinematics', concepts: [{ name: 'velocity', summary: 'updated summary' }, { name: 'Acceleration', summary: '$a = dv/dt$' }], notation: [{ symbol: 'g', meaning: 'gravity', units: '9.8 m/s^2' }], colors: [{ color: 'Blue', meaning: 'formulas and results' }], links: ['Maths / Calculus: derivative'] });
  const b = nb.get('Physics', 'Kinematics');
  assert(b.concepts.length === 2 && b.concepts[0].summary === 'updated summary', 'concepts merged by name');
  assert(b.notation.length === 2 && b.notation.find(n => n.symbol === 'g').units === '9.8 m/s^2', 'notation merged by symbol');
  assert(b.colors.length === 2 && b.colors[0].meaning === 'formulas and results', 'colours merged by colour');
  assert(b.links.length === 1 && b.layout.startsWith('title top-left'), 'links not duplicated, layout kept');
  const rt = S.parseBook(S.formatBook(b), 'Physics', 'Kinematics');
  assert(JSON.stringify(rt.notation) === JSON.stringify(b.notation) && JSON.stringify(rt.concepts) === JSON.stringify(b.concepts), 'format/parse round-trip');
  nb.update({ subject: 'Physics', chapter: 'Laws of Motion', concepts: [{ name: 'Newton\'s second law', summary: '$F = ma$' }], notation: [{ symbol: 'F', meaning: 'net force', units: 'N' }] });
  const r1 = nb.read({ subject: 'Physics', chapter: 'Laws of Motion' });
  assert(/Used elsewhere in Physics[\s\S]*\$v_0\$: initial velocity/.test(r1) && /Other chapters covered[\s\S]*Kinematics: velocity, Acceleration/.test(r1), 'chapter read shows symbols and concepts from other chapters');
  const r2 = nb.read({ subject: 'Physics' });
  assert(/## Kinematics/.test(r2) && /## Laws of Motion/.test(r2) && /Notation and colours in Physics/.test(r2), 'subject read lists chapters and the subject-wide key');
  assert(/Physics: /.test(nb.read({})) || /physics: /.test(nb.read({})), 'no subject: lists subjects');
  assert(/No notebook yet for Chemistry \/ Atoms/.test(nb.read({ subject: 'Chemistry', chapter: 'Atoms' })), 'missing chapter: says so');
  let threw = false; try { nb.update({ subject: '', chapter: 'x' }); } catch { threw = true; }
  assert(threw, 'subject required');
  assert(!fs.existsSync(path.join(dir, 'memory', 'study', '..', '..', 'evil.md')) && S.Notebook.prototype._file.call(nb, '../../x', '../y').startsWith(nb.root), 'names cannot escape the study folder');

  // ---------------- math_check ----------------
  const js = (a) => S.mathCheck(a, { engine: 'js' });
  let m = await js({ op: 'evaluate', expr: '9.8 * 2.5', claimed: '24.5' }); assert(m.engine === 'mathjs' && m.agree === true, 'js: evaluate agrees');
  m = await js({ op: 'evaluate', expr: '20/9.8', claimed: '2.1' }); assert(m.agree === false, 'js: wrong number flagged');
  m = await js({ op: 'equal', expr: 'sin(x)^2 + cos(x)^2', claimed: '1' }); assert(m.agree === true, 'js: identity holds');
  m = await js({ op: 'diff', expr: 'x^3*sin(x)', claimed: '3x^2 sin(x) + x^3 cos(x)' }); assert(m.agree === true, 'js: derivative checked');
  m = await js({ op: 'solve', expr: 'x^2 - 5x + 6 = 0', claimed: 'x=2, x=3' }); assert(m.agree === true, 'js: quadratic roots');
  m = await js({ op: 'solve', expr: 'x^2 - 5x + 6 = 0', claimed: 'x=2' }); assert(m.agree === false, 'js: missing root flagged');
  m = await js({ op: 'integrate', expr: 'x^2', lower: '0', upper: '3', claimed: '9' }); assert(m.agree === true, 'js: definite integral numerically');
  m = await js({ op: 'integrate', expr: '2x', claimed: 'x^2 + 7' }); assert(m.agree === true, 'js: antiderivative checked by differentiating');
  m = await js({ op: 'limit', expr: 'sin(x)/x', point: '0', claimed: '1' }); assert(m.agree === true, 'js: limit estimated');
  m = await js({ op: 'solve', expr: 'x + y = 3; x - y = 1', claimed: 'x=2, y=1' }); assert(m.agree === true, 'js: system checked by substitution');
  m = await js({ op: 'python', expr: 'print(1)' }); assert(!m.ok, 'js: python op needs Python');
  m = await js({ op: 'evaluate', expr: '√(16) × 3 − 2²', claimed: '8' }); assert(m.agree === true, 'friendly symbols (√ × − ²) normalised');
  // No Python at all
  m = await S.mathCheck({ op: 'evaluate', expr: '2+2', claimed: '4' }, { python: null });
  assert(m.engine === 'mathjs' && /No Python found/.test(m.note) && m.agree === true, 'no Python: falls back to mathjs and says so');
  m = await S.mathCheck({ op: 'evaluate', expr: '2+2' }, { python: { cmd: 'python3', pre: [], sympy: null } });
  assert(/no SymPy/.test(m.note), 'Python without SymPy: falls back and says so');
  // findPython with an empty PATH finds nothing
  const savedPath = process.env.PATH; process.env.PATH = path.join(dir, 'nobin'); S._resetPython();
  assert((await S.findPython({ refresh: true })) === null, 'findPython: nothing on PATH -> null');
  assert((await S.findPython({ platform: 'win32', refresh: true })) === null, 'findPython (Windows order py -3, python, python3): nothing -> null');
  process.env.PATH = savedPath; S._resetPython();
  const py = await S.findPython({ refresh: true });
  if (py && py.sympy) {
    const sp = (a) => S.mathCheck(a, { python: py });
    m = await sp({ op: 'solve', expr: 'x^2 - 5x + 6 = 0', claimed: 'x=2, x=3' }); assert(m.engine === 'sympy' && m.agree === true, `sympy ${py.sympy}: solve agrees`);
    m = await sp({ op: 'integrate', expr: 'x*exp(x)', claimed: '(x-1)*exp(x)' }); assert(m.agree === true && /constant/.test(m.note), 'sympy: indefinite integral up to a constant');
    m = await sp({ op: 'simplify', expr: '(x^2-1)/(x-1)', claimed: 'x+1' }); assert(m.agree === true && m.latex, 'sympy: simplify with LaTeX');
    m = await sp({ op: 'evaluate', expr: '20/9.8', claimed: '2.1' }); assert(m.agree === false, 'sympy: wrong number flagged');
    m = await sp({ op: 'limit', expr: '(1+1/x)^x', point: 'oo', claimed: 'e' }); assert(m.agree === true, 'sympy: limit to infinity');
    m = await sp({ op: 'python', expr: 'x = symbols("x")\nprint(factor(x**2 - 5*x + 6))', claimed: '(x - 3)*(x - 2)' }); assert(m.ok && m.agree === true, 'sympy: python op runs code');
    m = await sp({ op: 'evaluate', expr: '2 +* 3' }); assert(!m.ok || m.engine === 'mathjs' || m.error, 'sympy: bad input reported, not crashed');
    const txt = S.mathText(await sp({ op: 'diff', expr: 'x^2', claimed: '3x' }), { claimed: '3x' });
    assert(/DOES NOT AGREE/.test(txt), 'tool text says plainly when it disagrees');
  } else console.log('skip SymPy checks: no Python with sympy here');

  // ---------------- whiteboard spec ----------------
  let v = S.validateWhiteboard({ title: 'T', steps: [] });
  assert(!v.ok && /steps/.test(v.errors[0]), 'whiteboard: empty steps rejected');
  v = S.validateWhiteboard({ title: 'T', steps: [{ caption: 'one', ops: [{ type: 'box', x: 10, y: 10, w: 50, h: 40, color: 'chartreuse' }, { type: 'latex', x: 100, y: 100, tex: 'E=mc^2' }, { type: 'arrow', from: [0, 0] }, { type: 'sparkle' }, { type: 'text', x: 5000, y: -50, text: 'far' }] }] });
  assert(v.ok && v.spec.steps[0].ops.length === 3, 'whiteboard: aliases kept, broken ops dropped');
  assert(v.spec.steps[0].ops[0].type === 'rect' && v.spec.steps[0].ops[0].color === 'ink', 'alias box->rect, unknown colour -> ink');
  assert(v.spec.steps[0].ops[1].type === 'math', 'alias latex->math');
  assert(v.spec.steps[0].ops[2].x === 1000 && v.spec.steps[0].ops[2].y === 0, 'coordinates clamped to the board');
  assert(v.warnings.some(w => /sparkle/.test(w)) && v.warnings.some(w => /from and to/.test(w)), 'warnings name what was dropped');
  v = S.validateWhiteboard({ title: 'T', steps: Array.from({ length: 15 }, (_, i) => ({ caption: 's' + i, ops: [{ type: 'circle', x: 1, y: 1, r: 5 }] })) });
  assert(v.spec.steps.length === 12 && v.warnings.some(w => /12/.test(w)), 'whiteboard: at most 12 steps');

  // ---------------- canvas spec ----------------
  let c = await S.validateCanvas({ kind: 'graph', functions: [{ fn: 'y = sin(x)' }, { fn: '1/x' }], x: [-5, 5] });
  assert(c.ok && c.spec.functions.length === 2 && c.spec.functions[0].ys.length === 401, 'graph: sampled in the main process');
  assert(c.spec.functions[1].ys.some(y => y === null) || c.spec.functions[1].ys.some(y => Math.abs(y) > 1e6), 'graph: 1/x has a gap or spike at 0');
  assert(c.spec.y[0] < -0.9 && c.spec.y[1] > 0.9, 'graph: y range picked automatically');
  c = await S.validateCanvas({ kind: 'graph', functions: [{ fn: 'sin(' }] });
  assert(!c.ok, 'graph: broken function rejected');
  c = await S.validateCanvas({ kind: 'animation', functions: [{ fn: 'a*sin(x)' }], x: [0, 6.28], param: { name: 'a', from: 0, to: 2, frames: 10 } });
  assert(c.ok && c.spec.functions[0].frames.length === 10 && c.spec.param.name === 'a', 'animation: frames for a parameter sweep');
  c = await S.validateCanvas({ kind: 'chart', chart: 'bar', labels: ['a', 'b', 'c'], series: [{ name: 's', values: [1, '2', 'x'] }] });
  assert(c.ok && c.spec.series[0].values[1] === 2 && c.spec.series[0].values[2] === null, 'chart: numbers coerced, junk -> null');
  c = await S.validateCanvas({ kind: 'chart', chart: 'pie', labels: ['a', 'b'], series: [{ values: [3, -1] }] });
  assert(!c.ok, 'pie: negative values rejected');
  c = await S.validateCanvas({ kind: 'flow', nodes: [{ id: 'a', label: 'Start' }, { id: 'b', label: 'End', shape: 'round' }, { id: 'a' }], edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'zzz' }] });
  assert(c.ok && c.spec.nodes.length === 2 && c.spec.edges.length === 1 && c.warnings.length === 2, 'flow: duplicate node and dangling edge dropped');
  const png = path.join(dir, 'dot.png'); fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  c = await S.validateCanvas({ kind: 'image', src: png }, { loadImage: (s) => S.loadImage(s) });
  assert(c.ok && /^data:image\/png;base64,/.test(c.spec.src), 'image: local file becomes a data URL');
  c = await S.validateCanvas({ kind: 'image', src: path.join(dir, 'nope.png') }, { loadImage: (s) => S.loadImage(s) });
  assert(!c.ok, 'image: missing file rejected');
  c = await S.validateCanvas({ kind: 'video' });
  assert(!c.ok, 'unknown kind rejected');

  // ---------------- through the agent ----------------
  let script = []; const bodies = [];
  const sse = (res, d) => res.write('data: ' + JSON.stringify({ choices: [{ delta: d }] }) + '\n\n');
  const srv = http.createServer((req, res) => { let body = ''; req.on('data', d => (body += d)); req.on('end', () => {
    bodies.push(JSON.parse(body)); const next = script.shift() || { text: 'ok' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (next.tool) sse(res, { tool_calls: [{ index: 0, id: 'c' + bodies.length, type: 'function', function: { name: next.tool, arguments: JSON.stringify(next.args || {}) } }] });
    else sse(res, { content: next.text });
    res.write('data: [DONE]\n\n'); res.end();
  }); });
  await new Promise(r => srv.listen(0, r));
  const { Store } = require('../src/store'); const { Agent } = require('../src/agent'); const { TOOL_SCHEMAS } = require('../src/tools');
  const store = new Store(path.join(dir, 'app'), null);
  store.saveSettings({ baseUrl: `http://127.0.0.1:${srv.address().port}/v1`, model: 'm', apiKey: 'sk', backupModels: [], chatThinking: 'quick' });
  const events = []; const agent = new Agent({ store, emit: (e) => events.push(e), reachOut: () => {} });
  for (const n of ['notebook_read', 'notebook_update', 'math_check', 'whiteboard_show', 'canvas_show']) assert(TOOL_SCHEMAS.some(t => t.function.name === n) && typeof agent.tools[n] === 'function', `tool ${n} registered`);
  const done = () => events.some(e => e.type === 'busy' && !e.busy);

  // Work mode: no Study block, the user's thinking setting
  script = [{ text: 'Hi.' }];
  agent.handleUser('hello', []);
  await wait(done);
  let sys = bodies[0].messages[0].content;
  assert(!/STUDY MODE/.test(sys) && /whiteboard_show draws/.test(sys), 'work turn: no Study block (visual tools still mentioned)');
  assert(bodies[0].reasoning_effort === 'low', 'work turn: quick thinking as set');

  // Study mode: strict block, deep thinking, flag saved on the message, card saved on the tool record
  events.length = 0; bodies.length = 0;
  script = [
    { tool: 'whiteboard_show', args: { title: 'Ball', steps: [{ caption: 'Throw it up', ops: [{ type: 'circle', x: 100, y: 100, r: 20 }] }] } },
    { text: 'The top is where $v = 0$.' },
  ];
  agent.handleUser('explain projectile motion', [], 'app', { study: true });
  await wait(done);
  sys = bodies[0].messages[0].content;
  assert(/STUDY MODE/.test(sys) && /computed with math_check/.test(sys) && /notebook_read/.test(sys) && /I'm not sure/.test(sys), 'study turn: strict, verified, notebook-first block');
  assert(!/NCERT|JEE|exam tip|class 1[12]/i.test(S.STUDY_PROMPT.replace(/no exam tips/i, '')), 'study prompt has no persona / exam / syllabus hardcoding');
  assert(bodies.every(b => b.reasoning_effort === 'high'), 'study turn: full thinking depth on every step');
  const t = store.getThread();
  assert(t.find(m => m.role === 'user' && m.content === 'explain projectile motion').study === true, 'user message remembers it was a Study message');
  const tm = t.find(m => m.role === 'tool' && m.name === 'whiteboard_show');
  assert(tm && tm.ui && tm.card && tm.card.kind === 'whiteboard' && tm.card.spec.steps.length === 1, 'tool record keeps the card for history');
  assert(!/"steps"/.test(tm.content), 'the model sees a short tool result, not the whole spec');
  const sent = JSON.stringify(bodies[1].messages);
  assert(!/"card"/.test(sent), 'card field never sent to the model');
  assert(events.some(e => e.type === 'tool_end' && e.card && e.card.kind === 'whiteboard'), 'tool_end carries the card to the renderer');
  assert(events.some(e => e.type === 'tool_start' && /Drawing on the whiteboard/.test(e.label)), 'friendly step label');

  // Study message while main is busy waits for main (needs the full toolset), work message goes to the side lane
  agent.mainBusy = true; const q0 = agent.queue.length; let sided = 0; const side = agent._side; agent._side = () => { sided++; };
  agent.handleUser('quick q', []); agent.handleUser('study q', [], 'app', { study: true });
  assert(sided === 1 && agent.queue.length === q0 + 1 && agent.queue[agent.queue.length - 1].study, 'busy: study message queued for main, work message to side lane');
  agent.queue.pop(); agent.mainBusy = false; agent._side = side;

  // Editing a Study message keeps Study Mode
  events.length = 0; bodies.length = 0; script = [{ text: 'Edited answer.' }];
  const um = store.getThread().find(m => m.role === 'user' && m.study);
  await agent.editMessage('main', um.id, 'explain projectile motion again');
  await wait(done);
  assert(/STUDY MODE/.test(bodies[0].messages[0].content), 'edited Study message is answered in Study Mode');

  // Project chats: same flag
  const p = agent.hub.createProject({ name: 'Physics' });
  events.length = 0; bodies.length = 0; script = [{ text: 'Project answer.' }];
  agent.projectSend(p.id, 'what is g?', [], { study: true });
  await wait(() => events.some(e => e.type === 'busy' && !e.busy && e.project === p.id));
  assert(/STUDY MODE/.test(bodies[0].messages[0].content) && bodies[0].reasoning_effort === 'high', 'project chat: Study flag reaches the project lane');
  assert(agent.hub.thread(p.id).find(m => m.role === 'user').study === true, 'project message remembers Study');

  // notebook tools through the agent write under the app's memory folder
  await agent.tools.notebook_update({ subject: 'Maths', chapter: 'Calculus', concepts: [{ name: 'Derivative' }] });
  assert(fs.existsSync(path.join(store.memoryDir, 'study', 'maths', 'calculus.md')), 'notebook_update writes memory/study/maths/calculus.md');
  assert(/Derivative/.test(await agent.tools.notebook_read({ subject: 'Maths', chapter: 'Calculus' })), 'notebook_read reads it back');
  assert(/AGREES/.test(await agent.tools.math_check({ op: 'evaluate', expr: '2^10', claimed: '1024' })), 'math_check tool text');
  assert(/^Error: canvas spec/.test(await agent.tools.canvas_show({ kind: 'nope' })), 'canvas_show reports bad specs to the model');

  srv.close();
  console.log('\nv140-C-test: all passed');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
