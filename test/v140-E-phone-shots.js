// v0.14 E screenshots (Phone Link): Test connection with a Windows Firewall problem, then a phone reaching the PC.
// xvfb-run -a npx electron --no-sandbox test/v140-E-phone-shots.js   -> /workspace/work/v14-shots/E-phone-*.png
const { app, BrowserWindow } = require('electron'); const fs = require('fs'); const os = require('os'); const path = require('path');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'v140e-phone-')); app.setPath('userData', ud); app.disableHardwareAcceleration();
process.env.ORBIT_TEST_HOOKS = '1';
const lanIp = Object.entries(os.networkInterfaces()).flatMap(([n, l]) => l.map(a => ({ n, ...a }))).find(a => a.family === 'IPv4' && !a.internal);
// pretend this is a Windows laptop on a Wi-Fi Windows calls "Public", with Orbit allowed on Private networks only
process.env.ORBIT_FAKE_PS = JSON.stringify({ cfg: [{ alias: lanIp ? lanIp.n : 'Wi-Fi', desc: 'Intel(R) Wi-Fi 6 AX201', ip: [lanIp ? lanIp.address : '192.168.1.23'], gw: ['192.168.1.1'], cat: 'Public', net: 'Home-5G' }], fw: [{ name: 'Private', on: 'True' }, { name: 'Public', on: 'True' }], rules: [{ name: 'Orbit', on: 'True', action: 'Allow', dir: 'Inbound', profile: 'Private' }] });
const out = '/workspace/work/v14-shots'; fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(ud, 'settings.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', baseUrl: 'https://api.coarena.ai/v1', closeToTray: false, autoCall: false, autoUpdate: false, _m124: true, phoneLinkEnabled: true, phoneLinkRemote: 'off' }));
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (w, name) => { fs.writeFileSync(path.join(out, name), (await w.webContents.capturePage()).toPNG()); console.log('saved', name); };
require('../src/main.js');
app.whenReady().then(async () => {
  await wait(3000);
  const win = BrowserWindow.getAllWindows()[0]; win.setSize(1360, 900); await wait(300);
  const js = (c) => win.webContents.executeJavaScript(c);
  await js(`document.querySelector('.rail-btn[data-view="settings"]').click()`); await wait(1200);
  await js(`document.getElementById('plCheckBtn').click()`); await wait(2500);
  await js(`document.getElementById('plCheck').scrollIntoView({ block: 'start' }); document.querySelector('.view.active .page, .view.active').scrollTop -= 60`); await wait(500);
  await shot(win, 'E-phone-1-test-connection.png');
  // the phone opens the test page
  const PL = global.__orbit.phoneLink; const t = PL.check.test;
  PL.check.handle({ url: '/t/' + t.token, socket: { remoteAddress: '192.168.1.50', localAddress: lanIp ? lanIp.address : '192.168.1.23' }, headers: { 'user-agent': 'Android POCO' } }, { writeHead() {}, end() {} });
  await wait(1200);
  await js(`document.querySelector('.plc-test').scrollIntoView({ block: 'center' })`); await wait(400);
  await shot(win, 'E-phone-2-phone-reached.png');
  app.exit(0);
});
