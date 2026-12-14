// Orbit Phone Link — "Test connection" (v0.14). Two halves:
//  1. On the PC: Phone Link is listening, each same-network address answers, and Windows Firewall lets
//     phones in (netinfo.diagnose).
//  2. From the phone: a one-time page http://<pc-address>:<port>/t/<token>. Opening it in the phone's
//     browser on the same Wi-Fi proves the phone really reaches the PC; the PC shows the hit at once.
//     The page shows nothing private and only exists while a test runs (5 minutes).
const http = require('http');
const crypto = require('crypto');
const net = require('./netinfo');

const TTL = 5 * 60 * 1000;

class LinkCheck {
  constructor({ server, onHit, exe }) { this.server = server; this.onHit = onHit || (() => {}); this.exe = exe || process.execPath; this.test = null; }

  // Serve the phone's test page. Returns true when it handled the request.
  handle(req, res) {
    const m = /^\/t\/([A-Za-z0-9_-]{8,})\/?$/.exec(req.url || ''); if (!m) return false;
    const t = this.test;
    if (!t || t.token !== m[1] || Date.now() > t.expires) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('This test has ended. Start a new one in Orbit > Settings > Phone Link.'); return true; }
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const local = String(req.socket.localAddress || '').replace(/^::ffff:/, '');
    const hit = { ip, via: local, at: Date.now(), ua: String(req.headers['user-agent'] || '').slice(0, 160), self: /^127\./.test(ip) || ip === local };
    t.hits.push(hit); if (t.hits.length > 20) t.hits.shift();
    if (!hit.self) this.onHit(hit);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Orbit</title><body style="margin:0;font:17px/1.5 system-ui,sans-serif;background:#1a1917;color:#f3eee6;display:grid;place-items:center;min-height:100vh;text-align:center"><div style="padding:24px;max-width:420px"><div style="width:64px;height:64px;border-radius:50%;background:#c4673a;margin:0 auto 18px;display:grid;place-items:center;font-size:34px;color:#fff">&#10003;</div><h2 style="margin:0 0 8px">This phone can reach Orbit</h2><p style="color:#bdb6aa;margin:0">Same Wi-Fi works. Now open <b>Orbit Remote</b> and scan the pairing code on your PC.</p></div></body>`);
    return true;
  }

  // Start a phone test (or keep the running one): returns the URLs to open on the phone.
  start() {
    if (!this.test || Date.now() > this.test.expires) this.test = { token: crypto.randomBytes(9).toString('base64url'), expires: Date.now() + TTL, hits: [] };
    return this.info();
  }
  stop() { this.test = null; }
  info() {
    const t = this.test; if (!t || Date.now() > t.expires) return null;
    const urls = this.server.lanUrls().map(u => u.replace(/^ws:/, 'http:').replace(/\/link$/, `/t/${t.token}`));
    return { urls, expires: t.expires, hits: t.hits.filter(h => !h.self), reached: t.hits.some(h => !h.self) };
  }

  // Each same-network address answers /health from this PC (proves Phone Link listens there).
  async probe(urls, timeout = 1500) {
    return Promise.all(urls.map(u => new Promise((resolve) => {
      const h = u.replace(/^ws:/, 'http:').replace(/\/link$/, '/health');
      const req = http.get(h, { timeout }, (r) => { r.resume(); resolve({ url: u, ok: r.statusCode === 200 }); });
      req.on('timeout', () => { req.destroy(); resolve({ url: u, ok: false, error: 'no answer' }); });
      req.on('error', (e) => resolve({ url: u, ok: false, error: e.code || e.message }));
    })));
  }

  // The whole PC-side check, with clear messages.
  async run({ lan, port, listenError } = {}) {
    const rows = this.server.lanCandidates ? this.server.lanCandidates() : [];
    const win = await net.windowsInfo(this.exe).catch(() => null);
    const issues = net.diagnose({ listening: !!this.server.server, listenError, lan, rows, win, port: this.server.port || port });
    const probes = this.server.server && lan ? await this.probe(this.server.lanUrls()) : [];
    for (const p of probes) if (!p.ok) issues.unshift({ level: 'error', text: `${p.url.replace(/^ws:\/\//, '').replace(/\/link$/, '')} doesn't answer on this PC (${p.error || 'error'}). Restart Phone Link.` });
    const rank = { error: 0, warn: 1, ok: 2, info: 3 };
    issues.sort((a, b) => rank[a.level] - rank[b.level]);
    return { issues, candidates: rows, probes, test: this.start() };
  }
}

module.exports = { LinkCheck };
