// Live ntfy round trip + mocked Telegram pairing/answer flow.
const { Phone } = require('../src/phone');
const mkStore = (o) => { let s = { ntfyServer: 'https://ntfy.sh', ...o }; return { getSettings: () => s, saveSettings: (p) => { s = { ...s, ...p }; } }; };
(async () => {
  await linkNetworkTests(); // v14-E: Phone Link same-network addresses, Windows Firewall diagnosis, connection test
  if (process.env.OFFLINE) { console.log('PHONE PASS (offline: ntfy/Telegram skipped)'); process.exit(0); }
  // ntfy
  const topic = Phone.newTopic();
  let got = null, msg = null;
  const p = new Phone({ store: mkStore({ ntfyEnabled: true, ntfyTopic: topic }), onAnswer: (id, t) => (got = { id, t }), onMessage: (t) => (msg = t), log: console.log });
  p.restart();
  await new Promise(r => setTimeout(r, 2500));
  const n = await p.send({ title: 'Orbit has a question', body: 'Pizza or biryani?', id: 'ask1', choices: ['Pizza', 'Biryani'], kind: 'question' });
  // what the phone's button does:
  await fetch(`https://ntfy.sh/${topic}-reply`, { method: 'POST', body: JSON.stringify({ orbitAsk: 'ask1', answer: 'Biryani' }) });
  await new Promise(r => setTimeout(r, 2500));
  await fetch(`https://ntfy.sh/${topic}-reply`, { method: 'POST', body: 'remind me at 6' });
  await new Promise(r => setTimeout(r, 2500));
  p.stopAll();
  console.log('ntfy sent to', n, 'channel; answer:', JSON.stringify(got), 'free message:', msg);
  const ntfyOk = got && got.id === 'ask1' && got.t === 'Biryani' && msg === 'remind me at 6';

  // Telegram (mocked API)
  const sent = []; const updates = [];
  global.fetch = async (url, opt) => {
    const method = url.split('/').pop(); const body = JSON.parse(opt.body || '{}');
    if (method === 'getUpdates') { await new Promise(r => setTimeout(r, 50)); return { json: async () => ({ ok: true, result: updates.splice(0) }) }; }
    sent.push({ method, body }); return { json: async () => ({ ok: true, result: {} }) };
  };
  const store = mkStore({ telegramEnabled: true, telegramToken: 'x', telegramPairCode: '424242', telegramChatId: '' });
  let tg = null, tgMsg = null;
  const t = new Phone({ store, onAnswer: (id, a) => (tg = { id, a }), onMessage: (m) => (tgMsg = m) });
  t.restart();
  updates.push({ update_id: 1, message: { chat: { id: 999 }, text: 'hello' } });             // stranger before pairing
  await new Promise(r => setTimeout(r, 200));
  updates.push({ update_id: 2, message: { chat: { id: 777 }, text: '424242' } });            // pairing
  await new Promise(r => setTimeout(r, 200));
  await t.send({ title: 'Orbit needs your OK', body: 'Delete temp files?', id: 'ap1', choices: ['Approve', 'Deny'], kind: 'approval' });
  updates.push({ update_id: 3, callback_query: { id: 'cb', data: 'ap1|0', message: { chat: { id: 777 }, message_id: 5 } } });
  await new Promise(r => setTimeout(r, 200));
  updates.push({ update_id: 4, message: { chat: { id: 888 }, text: 'i am a stranger' } });   // ignored
  updates.push({ update_id: 5, message: { chat: { id: 777 }, text: "what's on my plate today" } });
  await new Promise(r => setTimeout(r, 300));
  t.stopAll();
  const tgOk = store.getSettings().telegramChatId === '777' && tg && tg.id === 'ap1' && tg.a === 'Approve' && tgMsg === "what's on my plate today" && sent.some(s => s.body.reply_markup);
  console.log('telegram paired:', store.getSettings().telegramChatId, 'answer:', JSON.stringify(tg), 'msg:', tgMsg);
  console.log(ntfyOk && tgOk ? 'PHONE PASS' : 'PHONE FAIL');
  process.exit(0);
})();

// ---- v14-E: Phone Link network checks ----
async function linkNetworkTests() {
  const net = require('../src/link/netinfo'); const { LinkCheck } = require('../src/link/check'); const { LinkServer } = require('../src/link/server');
  const fs = require('fs'); const os = require('os'); const path = require('path'); const http = require('http');
  const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok ', m); };
  const A = (address) => ({ address, family: 'IPv4', internal: address.startsWith('127.') });
  // A typical Windows laptop: Wi-Fi, WSL + Hyper-V switches, Tailscale, VirtualBox host-only (alias "Ethernet 2"), Bluetooth, a cable adapter with no gateway
  const ifaces = { 'Loopback Pseudo-Interface 1': [A('127.0.0.1')], 'vEthernet (WSL (Hyper-V firewall))': [A('172.28.48.1')], 'vEthernet (Default Switch)': [A('172.17.80.1')], 'Ethernet 2': [A('192.168.56.1')], Tailscale: [A('100.101.2.3')], 'Bluetooth Network Connection': [A('169.254.10.4')], 'Ethernet 4': [A('10.5.0.2')], 'Wi-Fi': [A('192.168.1.23')] };
  const win = [{ alias: 'Wi-Fi', desc: 'Intel(R) Wi-Fi 6 AX201 160MHz', ip: ['192.168.1.23'], gw: ['192.168.1.1'], cat: 'Public' }, { alias: 'Ethernet 2', desc: 'VirtualBox Host-Only Ethernet Adapter', ip: ['192.168.56.1'], gw: [], cat: '' }, { alias: 'Ethernet 4', desc: 'Realtek USB GbE Family Controller', ip: ['10.5.0.2'], gw: [], cat: 'Public' }];
  let rows = net.candidates(ifaces, { win, defaultIp: '192.168.1.23' });
  const use = rows.filter(r => r.usable).map(r => r.address);
  ok(use[0] === '192.168.1.23' && use.join() === '192.168.1.23,10.5.0.2', 'the Wi-Fi with the default route and gateway comes first; only real adapters are used: ' + use.join(', '));
  ok(['172.28.48.1', '172.17.80.1', '192.168.56.1', '100.101.2.3', '169.254.10.4'].every(a => rows.find(r => r.address === a && !r.usable && r.why)), 'WSL/Hyper-V switches, VirtualBox (known by its adapter name), Tailscale, Bluetooth and 169.254 are skipped, each with a reason');
  rows = net.candidates({ eth0: [A('10.0.0.5')], wlan0: [A('192.168.0.7')], docker0: [A('172.17.0.1')], tun0: [A('10.8.0.2')] }, { defaultIp: '192.168.0.7' });
  ok(rows[0].address === '192.168.0.7' && !rows.find(r => r.address === '172.17.0.1').usable && !rows.find(r => r.address === '10.8.0.2').usable, 'without Windows details, the default-route address wins (Linux names too)');
  // Windows Firewall diagnosis
  const best = net.candidates(ifaces, { win, defaultIp: '192.168.1.23' });
  const fwOn = [{ name: 'Domain', on: 'True', inbound: 'NotConfigured' }, { name: 'Private', on: 'True', inbound: 'NotConfigured' }, { name: 'Public', on: 'True', inbound: 'NotConfigured' }];
  let d = net.diagnose({ listening: true, lan: true, rows: best, port: 47821, win: { cfg: win, fw: fwOn, rules: [{ name: 'orbit.exe', on: 'True', action: 'Allow', dir: 'Inbound', profile: 'Private' }] } });
  ok(d[0].level === 'ok' && /192\.168\.1\.23:47821 \(Wi-Fi, router 192\.168\.1\.1\)/.test(d[0].text) && d.some(i => i.level === 'error' && /set to Public/.test(i.text) && i.fix === 'firewall'), 'a Public Wi-Fi with Orbit allowed only on Private networks is named as the blocker, with a fix');
  d = net.diagnose({ listening: true, lan: true, rows: best, port: 47821, win: { cfg: win, fw: fwOn, rules: [{ name: 'orbit.exe', on: 'True', action: 'Block', dir: 'Inbound', profile: 'Public' }, { name: 'orbit.exe', on: 'True', action: 'Allow', dir: 'Inbound', profile: 'Private' }] } });
  ok(d.some(i => i.level === 'error' && /blocking Orbit/.test(i.text) && i.fix === 'firewall'), 'a block rule from a cancelled firewall prompt is found');
  d = net.diagnose({ listening: true, lan: true, rows: best, port: 47821, win: { cfg: win, fw: fwOn, rules: [{ name: 'Orbit Phone Link', on: 'True', action: 'Allow', dir: 'Inbound', profile: 'Private, Public, Domain' }] } });
  ok(!d.some(i => i.level === 'error') && d.some(i => /lets phones reach Orbit/.test(i.text)), 'with the allow rule, no errors');
  d = net.diagnose({ listening: true, lan: true, rows: net.candidates({ Tailscale: [A('100.64.1.2')], 'vEthernet (WSL)': [A('172.20.0.1')] }), port: 47821, win: null });
  ok(d[0].level === 'error' && /only on a VPN/.test(d[0].text), 'only VPN/virtual adapters: a clear error');
  d = net.diagnose({ listening: false, listenError: 'no free port for Phone Link', lan: true, rows: best, port: 47821 });
  ok(/couldn't start: no free port/.test(d[0].text), 'a port problem is said plainly');
  ok(/Phone Link is off|Same network is off/.test(net.diagnose({ listening: true, lan: false, rows: best, port: 1 }).map(i => i.text).join()), 'same network off is explained');
  const fix = net.firewallFixScript('C:\\Users\\A\\AppData\\Local\\Programs\\Orbit\\Orbit.exe', 47821);
  ok(/Action -eq 'Block' \} \| Disable-NetFirewallRule/.test(fix) && /New-NetFirewallRule -DisplayName 'Orbit Phone Link'.*-Program \$exe -Protocol TCP -LocalPort 47821/.test(fix), 'the firewall fix turns off Orbit\'s block rules and adds one allow rule for its port');

  // A real link server: binds 0.0.0.0, serves the phone test page only with the right token, probes /health
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-pl-'));
  const srv = new LinkServer({ dir, invoke: async () => null, info: () => ({ laptop: 'test-pc' }), protect: (x) => 'plain:' + x, unprotect: (x) => String(x).replace(/^plain:/, ''), routes: () => ({}) });
  const port = await srv.start({ port: 0, lan: true });
  ok(srv.server.address().address === '0.0.0.0', 'Phone Link listens on all interfaces (0.0.0.0), not only localhost');
  const hits = []; const chk = new LinkCheck({ server: srv, onHit: (h) => hits.push(h) }); srv.check = chk;
  const t = chk.start();
  const get = (u) => new Promise((res) => http.get(u, (r) => { let b = ''; r.on('data', d => (b += d)); r.on('end', () => res({ code: r.statusCode, body: b })); }).on('error', e => res({ code: 0, body: e.message })));
  const tok = t ? chk.test.token : '';
  let r = await get(`http://127.0.0.1:${port}/t/${tok}`);
  ok(r.code === 200 && /This phone can reach Orbit/.test(r.body) && hits.length === 0 && !chk.info().reached, 'the test page is served; a visit from this PC itself doesn\'t count as the phone');
  r = await get(`http://127.0.0.1:${port}/t/wrongtoken123`);
  ok(r.code === 404, 'a wrong or old test link gets nothing');
  const fakeRes = { writeHead() {}, end() {} };
  chk.handle({ url: '/t/' + tok, socket: { remoteAddress: '::ffff:192.168.1.50', localAddress: '::ffff:192.168.1.23' }, headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; POCO X6 Pro)' } }, fakeRes);
  ok(hits.length === 1 && chk.info().reached && chk.info().hits[0].ip === '192.168.1.50' && chk.info().hits[0].via === '192.168.1.23', 'a phone opening the page is reported at once (from 192.168.1.50 to 192.168.1.23)');
  const pr = await chk.probe([`ws://127.0.0.1:${port}/link`, 'ws://127.0.0.1:1/link']);
  ok(pr[0].ok && !pr[1].ok, 'probe: Phone Link answers /health; a dead address is reported');
  ok(chk.info().urls.every(u => /^http:\/\/[\d.]+:\d+\/t\//.test(u)) && srv.lanUrls().every(u => /^ws:\/\/[\d.]+:\d+\/link$/.test(u)), 'test and pairing URLs use the real addresses: ' + (srv.lanUrls().join(', ') || '(no LAN here)'));
  await srv.stop();
  // PhoneLink: the whole check from Settings
  const { PhoneLink } = require('../src/link/index');
  let st = { phoneLinkEnabled: true, phoneLinkRemote: 'off', phoneLinkPort: 0 };
  const pl = new PhoneLink({ store: { getSettings: () => st, saveSettings: (p) => Object.assign(st, p) }, dir, invoke: async () => null, info: () => ({ laptop: 'test-pc' }) });
  await pl.apply();
  const res = await pl.runCheck();
  ok(res.issues.length && res.candidates.length && res.test && res.test.expires > Date.now() && (!res.test.urls.length || /^data:image\/png/.test(res.test.qr)), 'Test connection returns issues, every address, and a phone test (with QR when there is a LAN address)');
  const s2 = pl.status();
  ok(Array.isArray(s2.lanAll) && s2.test && s2.lanAll.filter(x => x.best).length <= 1, 'status lists every address (one marked best) and the running test');
  await pl.stop();
}
