// v0.14 Study Mode screenshots: KaTeX in chat, the Study switch on, a whiteboard mid-animation
// (3 frames) and finished, a function graph, a bar chart and a flowchart, in dark and light.
// Run: xvfb-run -a npx electron --no-sandbox test/v140-C-shots.js  -> /workspace/work/v14-shots/C-*.png
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140C-')); app.setPath('userData', ud);
const out = process.env.SHOTS_DIR || '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
const S = require('../src/study');
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(out, name), img.toPNG()); console.log('saved', name); };

const board = S.validateWhiteboard({
  title: 'Why a ball thrown up comes back down', subtitle: 'Velocity, gravity and the top of the path', subject: 'Physics', chapter: 'Kinematics',
  steps: [
    { caption: 'Throw a ball straight up at twenty metres per second. Gravity pulls it down the whole time, even on the way up.', ops: [
      { type: 'text', x: 60, y: 80, text: 'Ball thrown up', color: 'ink', size: 44 },
      { type: 'underline', x: 60, y: 94, w: 250, color: 'accent' },
      { type: 'line', from: [60, 545], to: [940, 545], color: 'muted' },
      { type: 'circle', x: 180, y: 515, r: 26, color: 'orange', fill: 'orange' },
      { type: 'arrow', from: [180, 478], to: [180, 330], color: 'green' },
      { type: 'label', x: 70, y: 300, text: 'v0 = 20 m/s', color: 'green', size: 30 },
    ] },
    { caption: 'Gravity is like a tired friend tugging the ball back: it removes about ten metres per second of speed every second.', ops: [
      { type: 'arrow', from: [300, 300], to: [300, 430], color: 'red' },
      { type: 'label', x: 318, y: 380, text: 'g', color: 'red', size: 34 },
      { type: 'highlight', x: 575, y: 140, w: 260, h: 52, color: 'yellow' },
      { type: 'math', x: 590, y: 180, tex: 'v = v_0 - g\\,t', color: 'blue', size: 40 },
      { type: 'label', x: 590, y: 280, text: 'speed drops 9.8 m/s every second', color: 'pink', size: 30, at: [320, 330] },
    ] },
    { caption: 'At the very top the velocity is exactly zero for an instant. Set v to zero and solve for the time.', ops: [
      { type: 'curve', points: [[180, 490], [250, 260], [340, 170], [430, 260], [500, 490]], color: 'teal' },
      { type: 'dots', points: [[340, 170]], r: 8, color: 'yellow' },
      { type: 'label', x: 370, y: 135, text: 'top: v = 0', color: 'yellow', size: 32, at: [350, 164] },
      { type: 'math', x: 590, y: 430, tex: 't = \\frac{v_0}{g} \\approx 2.04\\,\\text{s}', color: 'green', size: 40 },
      { type: 'check', x: 900, y: 415, color: 'green', size: 40 },
    ] },
  ],
}).spec;
const graph = (async () => (await S.validateCanvas({ kind: 'graph', title: 'Height of the ball over time', functions: [{ fn: '20*x - 4.9*x^2', label: 'h(t) = 20t − 4.9t²', color: 'accent' }, { fn: '20 - 9.8*x', label: 'v(t) = 20 − 9.8t', color: 'blue' }], x: [0, 4.2], points: [{ x: 2.04, y: 20.41, label: 'top (2.04 s, 20.4 m)' }], xlabel: 't (s)', ylabel: 'h, v' })).spec)();
const bars = (async () => (await S.validateCanvas({ kind: 'chart', chart: 'bar', title: 'Speed at each second', labels: ['0 s', '1 s', '2 s', '3 s', '4 s'], series: [{ name: 'speed (m/s)', values: [20, 10.2, 0.4, 9.4, 19.2], color: 'green' }], ylabel: 'm/s' })).spec)();
const flowS = (async () => (await S.validateCanvas({ kind: 'flow', title: 'Solving a kinematics question', direction: 'TB', nodes: [
  { id: 'a', label: 'Read the question', shape: 'round', color: 'blue' }, { id: 'b', label: 'List known values (u, a, t, s)', color: 'accent' },
  { id: 'c', label: 'Is time given?', shape: 'diamond', color: 'yellow' }, { id: 'd', label: 'Use v = u + at', color: 'green' }, { id: 'e', label: 'Use v² = u² + 2as', color: 'green' },
  { id: 'f', label: 'Check units and sign', shape: 'round', color: 'purple' }],
  edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd', label: 'yes' }, { from: 'c', to: 'e', label: 'no' }, { from: 'd', to: 'f' }, { from: 'e', to: 'f' }] })).spec)();

const now = Date.now(); let k = 0; const id = () => 'm' + (k++);
async function thread() {
  const [g, b, f] = await Promise.all([graph, bars, flowS]);
  return [
    { role: 'user', content: 'A ball is thrown straight up at 20 m/s. When does it stop rising?', ui: true, id: id(), at: now, study: true },
    { role: 'assistant', content: 'It stops rising when its velocity reaches zero:\n\n$$v = v_0 - g t = 0 \\;\\Rightarrow\\; t = \\frac{v_0}{g} = \\frac{20}{9.8} \\approx 2.04\\ \\text{s}$$\n\nThe maximum height is $h = \\dfrac{v_0^2}{2g} \\approx 20.4\\ \\text{m}$ (checked with SymPy). Code stays code: `price = $5`.', ui: true, id: id(), at: now },
    { role: 'user', content: 'Explain it on the whiteboard', ui: true, id: id(), at: now, study: true },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'whiteboard_show', arguments: '{}' } }], at: now, id: id() },
    { role: 'tool', tool_call_id: 'c1', name: 'whiteboard_show', content: 'Shown.', ui: true, card: { kind: 'whiteboard', spec: board }, at: now },
    { role: 'assistant', content: 'Key idea: the top is where $v = 0$, at $t \\approx 2.04\\,\\text{s}$.', ui: true, id: id(), at: now },
    { role: 'user', content: 'Graph height and speed, a bar chart of speed, and a flowchart for these questions', ui: true, id: id(), at: now, study: true },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'canvas_show', arguments: '{}' } }, { id: 'c3', type: 'function', function: { name: 'canvas_show', arguments: '{}' } }, { id: 'c4', type: 'function', function: { name: 'canvas_show', arguments: '{}' } }], at: now, id: id() },
    { role: 'tool', tool_call_id: 'c2', name: 'canvas_show', content: 'Shown.', ui: true, card: { kind: 'canvas', spec: g }, at: now },
    { role: 'tool', tool_call_id: 'c3', name: 'canvas_show', content: 'Shown.', ui: true, card: { kind: 'canvas', spec: b }, at: now },
    { role: 'tool', tool_call_id: 'c4', name: 'canvas_show', content: 'Shown.', ui: true, card: { kind: 'canvas', spec: f }, at: now },
    { role: 'assistant', content: 'Height peaks at $t \\approx 2.04$ s exactly where $v(t)$ crosses zero.', ui: true, id: id(), at: now },
  ];
}

(async () => {
  const t = await thread();
  fs.writeFileSync(path.join(ud, 'thread.json'), JSON.stringify(t));
  const theme = process.env.THEME || 'dark';
  fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.example.com/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, theme }));
  require('../src/main.js');
  app.whenReady().then(async () => {
    await wait(3000);
    const main = BrowserWindow.getAllWindows()[0];
    main.setSize(1360, 900); await wait(400);
    const js = (c) => main.webContents.executeJavaScript(c);
    const errs = []; main.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errs.push(msg); });
    await js(`localStorage.setItem('orbit.study.main','1'); window.OrbitStudy.setScope('main'); document.querySelector('.rail-btn[data-view="chat"]').click()`); await wait(1500);
    const T = theme === 'light' ? 'light' : 'dark';
    const scrollTo = (sel, block = 'start') => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e && e.scrollIntoView({ block: '${block}' }); return !!e; })()`);
    // 1: KaTeX answer + Study switch
    await js(`document.getElementById('messages').parentElement.scrollTop = 0; document.querySelector('.msg').scrollIntoView({block:'start'})`); await wait(500);
    await shot(main, `C-${T}-1-katex-study.png`);
    // whiteboard frames
    await scrollTo('.wb-card', 'center'); await wait(1200);
    const frames = [[0, 1500], [1, 1600], [2, 1400]];
    for (let i = 0; i < frames.length; i++) { await js(`document.querySelector('.wb-card')._wb.seek(${frames[i][0]}, ${frames[i][1]})`); await wait(250); await shot(main, `C-${T}-2-whiteboard-frame${i + 1}.png`); }
    await js(`document.querySelector('.wb-card')._wb.finish()`); await wait(300);
    await shot(main, `C-${T}-3-whiteboard-done.png`);
    await scrollTo('.cv-graph'); await wait(400); await shot(main, `C-${T}-4-graph.png`);
    await scrollTo('.cv-chart'); await wait(400); await shot(main, `C-${T}-5-bar-chart.png`);
    await scrollTo('.cv-flow'); await wait(400); await shot(main, `C-${T}-6-flowchart.png`);
    // expanded whiteboard
    await js(`document.querySelector('.wb-card .wb-expand').click()`); await wait(500);
    await shot(main, `C-${T}-7-whiteboard-expanded.png`);
    await js(`document.querySelector('.wb-card .wb-expand').click()`); await wait(200);
    // live path: a tool_end with a card adds a whiteboard that plays by itself
    main.webContents.send('agent:event', { type: 'busy', busy: true, lane: 'main' });
    main.webContents.send('agent:event', { type: 'tool_start', id: 'live1', name: 'whiteboard_show', args: {}, label: 'Drawing on the whiteboard', lane: 'main' });
    main.webContents.send('agent:event', { type: 'tool_end', id: 'live1', ok: true, preview: 'Shown', card: { kind: 'whiteboard', spec: board }, lane: 'main' });
    await wait(2500);
    const live = await js(`(() => { const c = [...document.querySelectorAll('.wb-card')].pop(); return c && c._wb ? c._wb.state : null; })()`);
    console.log('live', JSON.stringify(live));
    if (!live || !live.playing || live.t <= 0) { console.log('FAIL live whiteboard did not autoplay'); }
    else console.log('ok live whiteboard autoplays');
    const st = await js(`({ katex: document.querySelectorAll('.md .katex').length, sw: document.getElementById('studySwitch')?.classList.contains('on'), cards: document.querySelectorAll('.cv-card').length, wb: document.querySelectorAll('.wb-card').length, raw: document.querySelectorAll('.math-raw').length, code: [...document.querySelectorAll('.md code')].map(c=>c.textContent).join('|') })`);
    console.log('state', JSON.stringify(st));
    if (errs.length) console.log('console errors:', errs.slice(0, 10).join('\n'));
    app.exit(0);
  });
})();
