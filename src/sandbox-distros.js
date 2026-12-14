// Orbit — finding Orbit's sandbox among the WSL distros (v0.14). Reinstalling Orbit used to leave extra
// copies behind. This reads what WSL has (wsl -l output can be UTF-16 with a BOM, depending on the WSL
// version), finds every distro that may be Orbit's, confirms which really are (a marker file inside,
// the v0.13 ready file plus the orbit user, or a disk that lives in an Orbit data folder), picks the one
// to keep, and lists the rest as duplicates. Nothing is removed here; removal needs the user's OK.
const fs = require('fs');
const path = require('path');

const MARKER = '/etc/orbit-sandbox';
// Names Orbit has used or may have been imported under: orbit, orbit-2, orbit_old, Orbit-Sandbox, OrbitSandbox, orbit.sandbox
const NAME_RE = /^orbit(?:[-_. ]?(?:\d+|sandbox|linux|old|copy|backup)|[-_. ][\w.-]+)?$/i;

// wsl.exe output as text: UTF-16LE (with or without BOM) or UTF-8, NULs and BOMs removed.
function decodeWsl(buf) {
  if (typeof buf === 'string') return buf.replace(/^\uFEFF/, '').replace(/\uFEFF/g, '').replace(/\u0000/g, '');
  if (!buf || !buf.length) return '';
  let s;
  const bom16 = buf[0] === 0xff && buf[1] === 0xfe;
  let zeros = 0; for (let i = 1; i < Math.min(buf.length, 400); i += 2) if (buf[i] === 0) zeros++;
  if (bom16 || zeros > Math.min(buf.length, 400) / 4) s = buf.slice(bom16 ? 2 : 0).toString('utf16le');
  else s = buf.toString('utf8');
  return s.replace(/^\uFEFF/, '').replace(/\uFEFF/g, '').replace(/\u0000/g, '');
}

// `wsl -l -q`: one name per line.
function parseQuiet(text) {
  return decodeWsl(text).split(/\r?\n/).map(s => s.trim()).filter(Boolean).filter(s => !/^(windows subsystem|there are no|no installed)/i.test(s));
}
// `wsl -l -v`: [ { name, state, version, isDefault } ]. The header is localized, so it is recognised by
// position (first line without a version number at the end), not by its words.
function parseVerbose(text) {
  const out = [];
  for (const raw of decodeWsl(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, ''); if (!line.trim()) continue;
    const m = line.match(/^\s*(\*)?\s*(.+?)\s{2,}(\S+(?:\s\S+)?)\s{2,}(\d+)\s*$/) || line.match(/^\s*(\*)?\s*(\S+)\s+(\S+)\s+(\d+)\s*$/);
    if (!m) continue;
    out.push({ name: m[2].trim(), state: m[3], version: Number(m[4]), isDefault: !!m[1] });
  }
  return out;
}
// `reg query HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss /s`: { name -> { guid, basePath } }
function parseLxss(text) {
  const map = {}; let cur = null;
  for (const line of decodeWsl(text).split(/\r?\n/)) {
    const k = line.match(/\\Lxss\\(\{[0-9a-f-]+\})\s*$/i); if (k) { cur = { guid: k[1] }; continue; }
    if (!cur) continue;
    const v = line.match(/^\s+(\w+)\s+REG_\w+\s+(.*)$/); if (!v) continue;
    if (v[1] === 'DistributionName') { cur.name = v[2].trim(); map[cur.name] = cur; }
    if (v[1] === 'BasePath') cur.basePath = v[2].trim().replace(/^\\\\\?\\/, '');
  }
  return map;
}

const diskBytes = (dir) => { try { return fs.statSync(path.join(dir, 'ext4.vhdx')).size; } catch { return 0; } };

// sb: the Sandbox (for wsl(), reg(), install info). Returns { keep, duplicates, others, all }.
async function scan(sb) {
  const list = await sb.wsl(['-l', '-q'], { timeout: 15000, raw: true });
  const names = parseQuiet(list.raw || list.out);
  const verbose = parseVerbose((await sb.wsl(['-l', '-v'], { timeout: 15000, raw: true })).raw || '');
  const reg = await sb.lxss();
  const install = sb.installInfo();
  const orbitDirs = sb.orbitDataDirs().map(d => path.resolve(d).toLowerCase());
  const cands = names.filter(n => NAME_RE.test(n));
  const all = [];
  for (const name of cands) {
    const r = reg[name] || {};
    const v = verbose.find(x => x.name === name) || {};
    const d = { name, state: v.state || null, basePath: r.basePath || null, bytes: r.basePath ? diskBytes(r.basePath) : 0, id: null, ready: false, confirmed: false, why: '' };
    // Reading files inside starts the distro; that's fine (it stops by itself later).
    const probe = await sb.wsl(['-d', name, '-u', 'root', '--', 'sh', '-c', `cat ${MARKER} 2>/dev/null; echo "--ready:$(test -f /etc/orbit-ready && echo 1 || echo 0) user:$(id -u orbit >/dev/null 2>&1 && echo 1 || echo 0)"`], { timeout: 30000 });
    const mk = probe.out.match(/\{[^\n]*\}/); if (mk) { try { d.id = JSON.parse(mk[0]).id || null; } catch {} }
    d.ready = /--ready:1/.test(probe.out);
    const user = /user:1/.test(probe.out);
    const inOrbitDir = d.basePath && orbitDirs.some(o => path.resolve(d.basePath).toLowerCase().startsWith(o));
    if (d.id) { d.confirmed = true; d.why = 'has Orbit\'s marker'; }
    else if (d.ready && user) { d.confirmed = true; d.why = 'set up by Orbit 0.13'; }
    else if (inOrbitDir) { d.confirmed = true; d.why = 'stored in Orbit\'s folder'; }
    all.push(d);
  }
  // Keep: the recorded install, then "orbit" if it's set up, then any set-up one, then "orbit", then any confirmed one.
  const pick = all.find(d => install && install.id && d.id === install.id)
    || all.find(d => install && install.distro && d.name === install.distro && (d.confirmed || d.name === 'orbit'))
    || all.find(d => d.name === 'orbit' && d.ready)
    || all.filter(d => d.ready && d.confirmed).sort((a, b) => (b.bytes || 0) - (a.bytes || 0))[0]
    || all.find(d => d.name === 'orbit')
    || all.find(d => d.confirmed) || null;
  const duplicates = all.filter(d => d !== pick);
  return { keep: pick, duplicates, all };
}

module.exports = { scan, decodeWsl, parseQuiet, parseVerbose, parseLxss, MARKER, NAME_RE };
