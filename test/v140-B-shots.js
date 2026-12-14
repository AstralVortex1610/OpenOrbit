// v0.14.0-B screenshots: the optional Web search keys in Settings → Accounts (dark and light).
// Run: xvfb-run -a npx electron --no-sandbox test/v140-B-shots.js
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140B-')); app.setPath('userData', ud);
const out = process.env.SHOTS_DIR || '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.coarena.ai/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, tavilyKeyEnc: Buffer.from('tvly-dev-1234567890abcd').toString('base64') }));
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { const img = await w.webContents.capturePage(); fs.writeFileSync(path.join(out, name), img.toPNG()); console.log('saved', path.join(out, name)); };
require('../src/main.js');
app.whenReady().then(async () => {
  await wait(3000);
  const main = BrowserWindow.getAllWindows()[0];
  main.setSize(1360, 860); await wait(300);
  const js = (c) => main.webContents.executeJavaScript(c);
  await js(`document.querySelector('.rail-btn[data-view="settings"]').click()`); await wait(1500);
  await js(`document.getElementById('k-braveSearchKey').closest('label').previousElementSibling.scrollIntoView({ block: 'center' })`); await wait(600);
  await shot(main, 'B-1-search-keys-dark.png');
  await js(`document.documentElement.classList.add('light'); document.body.classList.add('light'); document.documentElement.dataset.theme = 'light'`); await wait(500);
  await shot(main, 'B-2-search-keys-light.png');
  app.exit(0);
});
