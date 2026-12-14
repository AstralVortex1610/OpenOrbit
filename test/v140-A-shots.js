// v0.14.0 workstream A screenshots: the backup-model toast (main chat, project, Orbiter wording) and
// the Memory page listing glossary.md and corrections.md as normal files.
// Run: xvfb-run -a npx electron --no-sandbox test/v140-A-shots.js
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140Ashot-')); app.setPath('userData', ud);
const out = '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.coarena.ai/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, userName: 'Affan' }));
fs.mkdirSync(path.join(ud, 'memory'), { recursive: true });
fs.writeFileSync(path.join(ud, 'memory', 'glossary.md'), '# Glossary\n\nShort forms and abbreviations the user uses, and what they mean.\n- **TS 2**: Test Series 2, the second mock test series\n- **RD**: rotational dynamics\n');
fs.writeFileSync(path.join(ud, 'memory', 'corrections.md'), '# Corrections\n\nLessons from times the user corrected Orbit. Each line: what was wrong, what is right, and when it applies.\n- Wrong: Read RD as a person | Right: RD means rotational dynamics | When: study chats (2026-12-14)\n');
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(out, name), img.toPNG()); console.log('saved', path.join(out, name)); };
require('../src/main.js');
app.whenReady().then(async () => {
  await wait(3000);
  const main = BrowserWindow.getAllWindows()[0];
  main.setSize(1360, 860); await wait(300);
  const js = (c) => main.webContents.executeJavaScript(c);
  await js(`document.querySelector('.rail-btn[data-view="chat"]').click()`); await wait(500);
  main.webContents.send('agent:event', { type: 'model_switch', model: 'gemini-3.5-flash', from: 'deepseek-v4.1-flash', reason: 'fallback', lane: 'main' });
  await wait(400); await shot(main, 'A-1-fallback-toast.png');
  await wait(2600);
  main.webContents.send('agent:event', { type: 'model_switch', model: 'gemini-3.5-flash', from: 'deepseek-v4.1-flash', reason: 'cooldown', lane: 'main' });
  await wait(400); await shot(main, 'A-2-cooldown-toast.png');
  await wait(2600);
  main.webContents.send('agent:event', { type: 'model_switch', model: 'gemini-3.5-flash', from: 'deepseek-v4.1-flash', reason: 'fallback', orbiter: true, session: 's1' });
  await wait(400); await shot(main, 'A-3-orbiter-toast.png');
  // the same switch again within a minute: no second toast
  await wait(2600);
  main.webContents.send('agent:event', { type: 'model_switch', model: 'gemini-3.5-flash', from: 'deepseek-v4.1-flash', reason: 'fallback', lane: 'main' });
  await wait(300);
  const shown = await js(`document.getElementById('toast').classList.contains('show')`);
  console.log(shown ? 'FAIL repeated toast shown' : 'ok repeated toast suppressed');
  await js(`document.querySelector('.rail-btn[data-view="memory"]').click()`); await wait(1200);
  await shot(main, 'A-4-memory-page.png');
  app.exit(0);
});
