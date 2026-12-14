// v0.14.0 workstream D screenshots: Workspace (cards + arrows + live cursor, wrap-up flowchart) and the
// Artifacts panel (doc, slides, PDF, highlight-to-edit), dark and light. Also checks printToPDF exports.
// Run: xvfb-run -a npx electron --no-sandbox test/v140-D-shots.js
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140D-')); app.setPath('userData', ud);
const out = process.env.SHOTS_DIR || '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.coarena.ai/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, theme: 'dark', userName: 'Affan' }));
const t0 = Date.now() - 600000;
fs.writeFileSync(path.join(ud, 'thread.json'), JSON.stringify([
  { role: 'user', content: 'Draft my science fair report intro on the water filter, I want to edit it with you', ui: true, id: 'u1', at: t0 },
  { role: 'assistant', content: 'Opened a first draft on the right. Edit anything, or highlight a line and ask me to change it.', ui: true, at: t0 + 4000 },
]));
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(out, name), img.toPNG()); console.log('saved', name); };
const fails = []; const check = (c, m) => { if (!c) { fails.push(m); console.log('FAIL', m); } else console.log('ok ', m); };
require('../src/main.js');

app.whenReady().then(async () => {
  await wait(2800);
  const main = BrowserWindow.getAllWindows()[0];
  main.setSize(1440, 900); await wait(300);
  const js = (c) => main.webContents.executeJavaScript(c);
  const consoleErrors = []; main.webContents.on('console-message', (e, level, message) => { const lv = typeof e === 'object' && e.level ? e.level : level; const msg = (e && e.message) || message; if (lv === 3 || lv === 'error') consoleErrors.push(msg); });
  const { Workspaces } = require('../src/workspace'); const { Artifacts } = require('../src/artifacts');
  const ws = Workspaces.instance; const arts = Artifacts.instance;
  ws.delay = 140;
  const theme = async (t) => { await js(`document.documentElement.dataset.theme = '${t}'`); await wait(400); };

  // a picture for the image card
  const pic = new BrowserWindow({ show: false, width: 640, height: 460, webPreferences: { offscreen: true } });
  await pic.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:linear-gradient(#cfe3ef,#9cc3d8);font-family:Arial"><svg width="640" height="460" viewBox="0 0 640 460"><rect x="230" y="40" width="180" height="380" rx="16" fill="#f7f4ee" stroke="#555" stroke-width="4"/><rect x="236" y="90" width="168" height="70" fill="#8a6b4d"/><rect x="236" y="160" width="168" height="80" fill="#d9c79a"/><rect x="236" y="240" width="168" height="90" fill="#3d3a36"/><rect x="236" y="330" width="168" height="84" fill="#bfbab2"/><text x="430" y="130" font-size="22" fill="#222">gravel</text><text x="430" y="205" font-size="22" fill="#222">sand</text><text x="430" y="290" font-size="22" fill="#222">charcoal</text><text x="430" y="375" font-size="22" fill="#222">cotton</text><path d="M320 10v28" stroke="#2a6fb0" stroke-width="8"/><path d="M320 420v30" stroke="#2a6fb0" stroke-width="8"/></svg></body>`));
  await wait(500); const picFile = path.join(ud, 'filter-layers.png'); fs.writeFileSync(picFile, (await pic.webContents.capturePage()).toPNG()); pic.destroy();

  // ---------- Workspace: Orbit builds the board live ----------
  await js(`document.querySelector('.rail-btn[data-view="workspace"]').click()`); await wait(900);
  const b = ws.create('Science fair: water filter');
  await js(`OrbitWorkspace.open('${b.id}')`); await wait(500);
  main.webContents.send('agent:event', { type: 'busy', busy: true });
  const [goal, , layers] = await ws.addMany(b.id, [
    { type: 'note', title: 'Goal', text: 'Show a 3-layer DIY filter cuts muddy-water turbidity by 80%+', color: 'sand' },
    { type: 'image', src: picFile, title: 'Layer order (top → bottom)', w: 300, h: 216 },
    { type: 'checklist', title: 'Materials', items: ['2 L plastic bottle', '[x] Gravel and sand', 'Activated charcoal', 'Cotton wool', 'Turbidity tube (borrow from lab)'] },
  ]);
  const [code] = await ws.addMany(b.id, [
    { type: 'code', lang: 'python', title: 'turbidity.py', text: 'before = [212, 198, 230]  # NTU\nafter  = [31, 27, 40]\nfor b, a in zip(before, after):\n    print(f"{(b - a) / b:.0%} clearer")', x: 0, y: 330 },
    { type: 'link', url: 'https://www.who.int/publications/i/item/9789240045064', title: 'WHO drinking-water guidelines', text: 'turbidity < 5 NTU' },
    { type: 'note', text: 'Ask Peeyen ma\'am if we can use the chem lab on Friday', color: 'sage' },
  ]);
  const nodes = ws.get(b.id).cards;
  ws.connect(b.id, goal.id, nodes[1].id, 'design');
  ws.connect(b.id, nodes[1].id, layers.id, 'needs');
  ws.connect(b.id, goal.id, code.id, 'measure');
  ws.userOp(b.id, { op: 'add', card: { type: 'note', text: 'Try coconut husk instead of charcoal?', color: 'clay', x: 1120, y: 360 } });
  await js(`OrbitWorkspace.open('${b.id}')`); await wait(300);
  await ws.add(b.id, { type: 'text', title: 'Hypothesis', text: 'If water passes through **gravel, sand and charcoal**, then turbidity drops because each layer traps smaller particles.', near: nodes[5].id });
  await wait(700);
  await js(`OrbitWorkspace.fit()`); await wait(900);
  main.webContents.send('agent:event', { type: 'busy', busy: true });
  await wait(200);
  const cardCount = await js(`document.querySelectorAll('#view-workspace .wcard').length`); const edgeCount = await js(`document.querySelectorAll('#view-workspace .ws-edge').length`);
  check(cardCount === 8 && edgeCount === 3, `workspace shows 8 cards and 3 arrows (got ${cardCount}, ${edgeCount})`);
  check(await js(`document.getElementById('wsCursor').classList.contains('on')`), 'Orbit cursor shows while working');
  check(await js(`(() => { const i = document.querySelector('.wc-image img'); return !!(i && i.naturalWidth > 0); })()`), 'image card loads a local file');
  await js(`document.getElementById('wsInput').value = 'Turn this into a plan for the next two weeks'`);
  await shot(main, 'D-workspace-dark.png');
  await theme('light'); await shot(main, 'D-workspace-light.png'); await theme('dark');

  // ---------- wrap-up ----------
  await js(`document.getElementById('wsInput').value = ''`);
  const wr = await ws.wrapup(b.id, {
    title: 'Water filter: 2-week plan', summary: 'Build it this weekend, test Friday in the chem lab, poster by the 26th.',
    checklist: ['Buy activated charcoal', 'Book the chem lab for Friday', 'Borrow the turbidity tube', 'Print the poster (A1)'],
    steps: [{ id: 'build', title: 'Build the 3-layer filter', detail: 'Sat · 2 L bottle' }, { id: 'muddy', title: 'Make 3 muddy samples', detail: 'same soil, 1 L each', after: ['build'] }, { id: 'coco', title: 'Coconut husk variant', detail: 'optional comparison', after: ['build'] }, { id: 'test', title: 'Measure turbidity', detail: 'Fri · before / after', after: ['muddy', 'coco'] }, { id: 'analyse', title: 'Run turbidity.py', detail: '% clearer per sample', after: ['test'] }, { id: 'poster', title: 'Poster + 2-min pitch', detail: 'due 26 Dec', after: ['analyse'] }],
  });
  main.webContents.send('agent:event', { type: 'assistant_end', id: 'x', text: 'Done. The plan is on the board and saved as markdown.' });
  main.webContents.send('agent:event', { type: 'busy', busy: false });
  await wait(3200);
  check(fs.readFileSync(wr.file, 'utf8').includes('```mermaid'), 'wrap-up markdown saved: ' + wr.file);
  check(await js(`document.querySelectorAll('#view-workspace .ws-edge.flow').length`) === 6, 'flowchart arrows drawn');
  await shot(main, 'D-wrapup-dark.png');
  await theme('light'); await wait(200); await shot(main, 'D-wrapup-light.png'); await theme('dark');

  // ---------- Artifacts: doc ----------
  await js(`document.querySelector('.rail-btn[data-view="chat"]').click()`); await wait(700);
  arts.open({ kind: 'doc', title: 'Water filter report: intro', content: '# Can a bottle clean muddy water?\n\nAround the world, **2 billion people** drink water that is not safe. Our project asks a simple question: can a filter made from things at home make muddy water clear enough to see through?\n\n## What we built\n\nA three-layer filter in a 2 L bottle: gravel on top, then sand, then activated charcoal, with cotton at the neck.\n\n- Gravel stops leaves and big grit\n- Sand traps fine silt\n- Charcoal removes colour and smell\n\n## How we will test it\n\nWe measure **turbidity** (in NTU) before and after, three times, and compare with the WHO guideline of under 5 NTU.\n\n> Clear water is not always safe water: our filter does not kill germs.\n' });
  await wait(900);
  check(await js(`document.body.classList.contains('art-open') && !!document.querySelector('.art-doc h1, .art-doc h2')`), 'doc artifact opens next to chat');
  await shot(main, 'D-artifact-doc-dark.png');
  // highlight a sentence → popup → type an instruction
  await js(`(() => { const p = [...document.querySelectorAll('.art-doc p')][0]; const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.lastChild, p.lastChild.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`);
  await wait(300);
  check(await js(`document.getElementById('artAsk').classList.contains('show')`), 'highlight shows "Ask Orbit to edit this"');
  await shot(main, 'D-artifact-highlight-dark.png');
  await js(`document.getElementById('artAskBtn').click()`); await wait(150);
  await js(`document.getElementById('artAskIn').value = 'make this punchier, one sentence'`); await wait(100);
  await shot(main, 'D-artifact-ask-dark.png');
  await theme('light'); await shot(main, 'D-artifact-ask-light.png'); await theme('dark');
  // Orbit's edit lands in place
  const a = arts.get(); arts.edit(a.id, { find: 'Around the world, 2 billion people drink water that is not safe.', replace: '**Two billion people** drink unsafe water every day.' });
  await js(`document.getElementById('artAsk').classList.remove('show','typing')`);
  await wait(400);
  check(await js(`document.querySelector('.art-doc').innerText.includes('drink unsafe water every day') && !!document.querySelector('mark.art-flash')`), 'artifact_edit applied in place and highlighted');
  await shot(main, 'D-artifact-edited-dark.png');
  await theme('light'); await shot(main, 'D-artifact-doc-light.png'); await theme('dark');
  // a user edit round-trips to markdown
  await js(`(() => { const h = document.querySelector('.art-doc h2'); h.textContent = 'What we made'; h.dispatchEvent(new InputEvent('input', { bubbles: true })); })()`); await wait(900);
  check(/## What we made/.test(arts.get(a.id).content) && /\*\*Two billion people\*\*/.test(arts.get(a.id).content), 'user edit saved back as markdown');

  // ---------- slides ----------
  arts.open({ kind: 'slides', title: 'Water filter pitch', content: JSON.stringify({ title: 'Can a bottle clean muddy water?', subtitle: 'Science fair 2026 · Class 11A', slides: [{ layout: 'title', title: 'Can a bottle clean muddy water?' }, { title: 'The problem', bullets: ['2 billion people drink unsafe water', 'Mud carries germs and metals', 'Filters cost money many families don\'t have'] }, { layout: 'two', title: 'Our filter', leftTitle: 'Layers', left: ['Gravel', 'Sand', 'Activated charcoal', 'Cotton'], rightTitle: 'Cost', right: ['₹0 bottle', '₹40 charcoal', 'Everything else from home'] }, { title: 'Results', subtitle: 'Turbidity before vs after (NTU)', bullets: ['Sample 1: 212 → 31 (85% clearer)', 'Sample 2: 198 → 27 (86% clearer)', 'Sample 3: 230 → 40 (83% clearer)'], notes: 'Pause here and hold up the two jars.' }, { layout: 'quote', title: 'What we learned', quote: 'Clear water is not always safe water.', by: 'Our biggest takeaway' }] }) });
  await wait(700);
  await js(`document.querySelectorAll('.art-thumb')[3].click()`); await wait(400);
  check(await js(`document.querySelectorAll('.art-thumb').length === 5 && !!document.querySelector('#artStage .slide')`), 'slides: strip + big slide');
  await shot(main, 'D-artifact-slides-dark.png');
  await js(`(() => { const li = document.querySelector('#artStage li'); const r = document.createRange(); r.selectNodeContents(li); const s = getSelection(); s.removeAllRanges(); s.addRange(r); li.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); })()`); await wait(300);
  await theme('light'); await shot(main, 'D-artifact-slides-light.png'); await theme('dark');
  await js(`document.getElementById('artAsk').classList.remove('show')`);

  // ---------- exports through Electron (printToPDF) ----------
  const sp = await arts.export(arts.currentId, 'pdf', path.join(ud, 'exports'));
  check(fs.readFileSync(sp.path).slice(0, 5).toString() === '%PDF-', 'slides → PDF starts with %PDF-');
  const dp = await arts.export(a.id, 'pdf', path.join(ud, 'exports'));
  check(fs.readFileSync(dp.path).slice(0, 5).toString() === '%PDF-', 'doc → PDF starts with %PDF-');
  try { const info = require('child_process').execFileSync('pdfinfo', [sp.path]).toString(); check(/Pages:\s+5/.test(info) && /960 x 540|959.\d+ x 539|x 540/.test(info), 'slides PDF has 5 16:9 pages: ' + (info.match(/Page size:.*$/m) || [''])[0]); } catch (e) { console.log('pdfinfo not available'); }
  const px = await arts.export(arts.currentId, 'pptx', path.join(ud, 'exports'));
  check(fs.readFileSync(px.path).slice(0, 2).toString() === 'PK', 'slides → PPTX zip');
  if (process.env.KEEP_EXPORTS) for (const f of [sp, dp, px]) fs.copyFileSync(f.path, path.join(out, 'D-export-' + f.name.replace(/\s+/g, '-')));

  // ---------- PDF viewer ----------
  arts.open({ kind: 'pdf', path: dp.path, title: 'Water filter report (PDF)' });
  await wait(2500);
  check(await js(`document.querySelectorAll('.art-page').length >= 1`), 'PDF renders with pdf.js');
  await shot(main, 'D-artifact-pdf-dark.png');
  // export button appears and the export bar works (doc)
  arts.open({ kind: 'doc', title: 'Water filter report: intro', content: arts.get(a.id).content });
  await wait(600);
  await js(`document.querySelector('.art-fmt[data-f="docx"]').click()`); await wait(1200);
  check(await js(`document.getElementById('artSaved') && document.getElementById('artSaved').classList.contains('show')`), 'export bar shows the saved file');
  await shot(main, 'D-artifact-export-dark.png');
  await js(`document.querySelector('.rail-btn[data-view="settings"]').click()`); await wait(900);
  check(await js(`!!document.getElementById('s-pptTemplate') && !!document.getElementById('pptTemplatePick')`), 'Settings has the PPT template field');
  await js(`document.getElementById('s-pptTemplate').closest('label').scrollIntoView({ block: 'center' })`); await wait(400);
  await shot(main, 'D-settings-template-dark.png');
  check(!consoleErrors.filter(m => !/Autofill|net::ERR|favicon|Electron Security/i.test(m)).length, 'no renderer errors: ' + consoleErrors.join(' | ').slice(0, 300));
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nall v140-D shot checks passed');
  app.exit(fails.length ? 1 : 0);
});
