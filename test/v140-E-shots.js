// v0.14 E screenshots: Undo chips on chat steps (incl. the "changed since" prompt), Settings > File checkpoints,
// and Settings > Sandbox > Clean up duplicates.   xvfb-run -a npx electron --no-sandbox test/v140-E-shots.js
// Saves /workspace/work/v14-shots/E-*.png
process.env.ORBIT_SANDBOX_TEST = '1';
process.env.PATH = require('./_fake-wsl').install('/tmp/fakewsl') + ':' + process.env.PATH;
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140e-')); app.setPath('userData', ud); app.disableHardwareAcceleration();
process.env.FAKE_LOG = path.join(ud, 'wsl.log');
process.env.FAKE_WSL_STATE = path.join(ud, 'wsl-state.json');
const out = '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
const docs = path.join(ud, 'Users', 'Affan', 'Documents'); fs.mkdirSync(path.join(docs, 'Physics'), { recursive: true });
const sbDir = path.join(ud, 'sandbox');
fs.writeFileSync(process.env.FAKE_WSL_STATE, JSON.stringify({ utf16: true, distros: {
  Ubuntu: { ready: false },
  orbit: { ready: true, user: true, marker: { id: 'current01' }, basePath: path.join(sbDir, 'disk') },
  'orbit-1': { ready: true, user: true, marker: { id: 'old0001' }, basePath: path.join(sbDir, 'disk-1') },
  'orbit-2': { ready: true, user: true, basePath: 'C:\\Users\\Affan\\AppData\\Local\\Programs\\Orbit\\sandbox\\disk' },
  'Orbit-Sandbox': { ready: false, user: false, basePath: 'D:\\WSL\\Orbit-Sandbox' },
} }));
fs.mkdirSync(sbDir, { recursive: true }); fs.writeFileSync(path.join(sbDir, 'install.json'), JSON.stringify({ distro: 'orbit', id: 'current01' }));
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.coarena.ai/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, sandboxOn: true }));
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { fs.writeFileSync(path.join(out, name), (await w.webContents.capturePage()).toPNG()); console.log('saved', name); };
require('../src/main.js');
const { Checkpoints } = require('../src/checkpoints');
app.whenReady().then(async () => {
  await wait(3000);
  const win = BrowserWindow.getAllWindows()[0]; win.setSize(1360, 880); await wait(300);
  const js = (c) => win.webContents.executeJavaScript(c);
  // real checkpoints on disk (the app's own store lists them), made the way the tools make them
  const ck = new Checkpoints({ dir: path.join(ud, 'checkpoints') });
  const notes = path.join(docs, 'Physics', 'rotational-motion-notes.md'); fs.writeFileSync(notes, '# Rotational motion\n- torque = r x F\n');
  const c1 = (await ck.guard('edit', notes, { lane: 'main', tool: 'edit_file' }, () => fs.writeFileSync(notes, '# Rotational motion\n- torque = r × F\n- τ = Iα\n'))).checkpoint;
  const plan = path.join(docs, 'study-plan.md');
  const c2 = (await ck.guard('write', plan, { lane: 'main', tool: 'write_file' }, () => fs.writeFileSync(plan, '# Week plan\n'))).checkpoint;
  const old = path.join(docs, 'Physics', 'old-draft.txt'); fs.writeFileSync(old, 'draft');
  const c3 = (await ck.guard('delete', old, { lane: 'main', tool: 'delete_file' }, () => fs.unlinkSync(old))).checkpoint;
  const shotPng = path.join(docs, 'Screenshot 2026-12-14.png'); fs.writeFileSync(shotPng, 'png');
  const c4 = (await ck.guard('move', shotPng, { to: path.join(docs, 'Physics', 'torque-diagram.png'), lane: 'main', tool: 'move_file' }, () => fs.renameSync(shotPng, path.join(docs, 'Physics', 'torque-diagram.png')))).checkpoint;
  fs.writeFileSync(plan, '# Week plan\n- Mon: maths\n'); // the user edited the plan after Orbit wrote it -> conflict on undo

  await js(`document.querySelector('.rail-btn[data-view="chat"]').click()`); await wait(500);
  const ev = (e) => win.webContents.send('agent:event', e);
  ev({ type: 'busy', busy: true });
  ev({ type: 'user_message', id: 'u1', text: 'Tidy my physics notes: add τ = Iα, make a study plan, delete the old draft and file that screenshot' });
  const steps = [['t1', 'edit_file', `Editing ${notes}`, c1], ['t2', 'write_file', `Writing ${plan}`, c2], ['t3', 'delete_file', `Deleting ${old}`, c3], ['t4', 'move_file', 'Moving Screenshot 2026-12-14.png to Physics\\torque-diagram.png', c4]];
  for (const [id, name, label, cp] of steps) { ev({ type: 'tool_start', id, name, args: {}, label }); ev({ type: 'tool_end', id, ok: true, preview: 'ok', checkpoint: cp }); }
  ev({ type: 'tool_start', id: 't5', name: 'write_file', args: {}, label: 'Writing C:\\Users\\Affan\\Videos\\lecture-12.mp4' }); ev({ type: 'tool_end', id: 't5', ok: true, preview: 'ok', checkpoint: { id: 'x', skipped: true, note: 'No undo: file is 812 MB (over 50 MB).', label: 'Overwrote lecture-12.mp4' } });
  ev({ type: 'assistant_end', id: 'a1', text: 'Done. Added **τ = Iα** to your notes, made a week plan, deleted the old draft and moved the screenshot into Physics as `torque-diagram.png`. Each change has an **Undo** if you want it back.' });
  ev({ type: 'busy', busy: false });
  await wait(600);
  // undo the delete (works) and the plan (changed since -> asks)
  await js(`[...document.querySelectorAll('.step')].find(s => /Deleting/.test(s.textContent)).querySelector('.ck-chip').click()`); await wait(600);
  await js(`[...document.querySelectorAll('.step')].find(s => /study-plan/.test(s.textContent)).querySelector('.ck-chip').click()`); await wait(800);
  await shot(win, 'E-1-undo-chips.png');
  const back = fs.existsSync(old) && fs.readFileSync(old, 'utf8') === 'draft';
  console.log('deleted file restored by the chip:', back, '| plan untouched while asking:', fs.readFileSync(plan, 'utf8').includes('Mon: maths'));

  await js(`document.querySelector('.rail-btn[data-view="settings"]').click()`); await wait(1500);
  await js(`document.getElementById('ckCard').scrollIntoView({ block: 'start' })`); await wait(600);
  await shot(win, 'E-2-checkpoints-settings.png');

  await js(`document.getElementById('sbCard').scrollIntoView({ block: 'start' })`); await wait(300);
  await js(`document.getElementById('sbDedupe').click()`); await wait(3500);
  await js(`document.getElementById('sbDupes').scrollIntoView({ block: 'center' })`); await wait(400);
  await shot(win, 'E-3-sandbox-duplicates.png');
  await js(`document.querySelector('#sbDupes [data-a=rm]').click()`); await wait(3000);
  await shot(win, 'E-4-sandbox-duplicates-removed.png');
  console.log('distros left:', Object.keys(JSON.parse(fs.readFileSync(process.env.FAKE_WSL_STATE, 'utf8')).distros).join(', '));
  app.exit(0);
});
