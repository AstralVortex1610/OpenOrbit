#!/usr/bin/env node
// Fake wsl.exe / reg.exe for sandbox tests. install(dir) puts both on a folder you add to PATH.
// State (FAKE_WSL_STATE, JSON): { utf16: true, distros: { name: { ready, user, marker, basePath } } }.
// Without a state file there is one ready "orbit". Every call is logged to FAKE_LOG, stdin to FAKE_LOG.stdin.
const fs = require('fs'); const path = require('path'); const { execSync } = require('child_process');
function install(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ['wsl.exe', 'reg.exe']) { const f = path.join(dir, n); fs.writeFileSync(f, `#!/bin/sh\nexec node ${JSON.stringify(__filename)} ${n} "$@"\n`); fs.chmodSync(f, 0o755); }
  return dir;
}
module.exports = { install };
if (require.main !== module) return;
const [tool, ...args] = process.argv.slice(2);
const SF = process.env.FAKE_WSL_STATE;
const load = () => { try { return JSON.parse(fs.readFileSync(SF, 'utf8')); } catch { return { utf16: true, distros: { orbit: { ready: true, user: true, marker: null, basePath: null } } }; } };
const save = (s) => SF && fs.writeFileSync(SF, JSON.stringify(s, null, 1));
const st = load();
const log = (l) => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, l + '\n');
log(tool + ' ' + args.join(' '));
const out16 = (text) => { process.stdout.write(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])); };
const out = (t) => process.stdout.write(t);
let stdin = ''; try { if (!process.stdin.isTTY) stdin = fs.readFileSync(0, 'utf8'); } catch {}
if (stdin && process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG + '.stdin', stdin + '\n');
const names = Object.keys(st.distros);
if (tool === 'reg.exe') {
  out(names.map((n, i) => `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{0000000${i}-aaaa-bbbb-cccc-00000000000${i}}\r\n    State    REG_DWORD    0x1\r\n    DistributionName    REG_SZ    ${n}\r\n    Version    REG_DWORD    0x2\r\n    BasePath    REG_SZ    ${st.distros[n].basePath || 'C:\\WSL\\' + n}\r\n`).join(''));
  process.exit(0);
}
if (args[0] === '--status') { out('Default Version: 2\n'); process.exit(0); }
if (args[0] === '-l' && args[1] === '-q') { const t = names.join('\r\n') + '\r\n'; st.utf16 === false ? out(t) : out16(t); process.exit(0); }
if (args[0] === '-l' && args[1] === '-v') { const t = '  NAME            STATE           VERSION\r\n' + names.map((n, i) => `${i ? ' ' : '*'} ${n.padEnd(15)} Stopped         2`).join('\r\n') + '\r\n'; st.utf16 === false ? out(t) : out16(t); process.exit(0); }
if (args[0] === '--import') { st.distros[args[1]] = { ready: false, user: false, marker: null, basePath: args[2] }; save(st); process.exit(0); }
if (args[0] === '--unregister') { if (!st.distros[args[1]]) { out('There is no distribution with the supplied name.\n'); process.exit(1); } delete st.distros[args[1]]; save(st); process.exit(0); }
if (args[0] === '--terminate' || args[0] === '--manage' || args[0] === '--install') process.exit(0);
if (args[0] === '-d') {
  const d = st.distros[args[1]]; if (!d) { out('There is no distribution with the supplied name.\n'); process.exit(1); }
  const cmd = args.slice(args.indexOf('--') + 1);
  if (cmd[0] === 'cat' && cmd[1] === '/etc/orbit-ready') { if (d.ready) { out('2026-11-18T10:00:00+05:30\n'); process.exit(0); } process.exit(1); }
  if (cmd[0] === 'sh' && cmd[1] === '-c') {
    const sc = cmd[2];
    if (/orbit-ready/.test(sc) && /--ready/.test(sc)) { out((d.marker ? JSON.stringify(d.marker) + '\n' : '') + `--ready:${d.ready ? 1 : 0} user:${d.user ? 1 : 0}\n`); process.exit(0); }
    if (/echo .* > \/etc\/orbit-sandbox/.test(sc)) { if (!d.marker) { const m = sc.match(/echo '(\{.*?\})'/); d.marker = m ? JSON.parse(m[1]) : { id: 'x' }; save(st); } out(JSON.stringify(d.marker) + '\n'); process.exit(0); }
  }
  if (cmd[0] === 'bash' && cmd[1] === '-s') {
    if (/orbit-ready/.test(stdin)) { d.ready = true; d.user = true; save(st); }
    if (/freed/.test(stdin)) out('freed 12 MB\n');
    process.exit(0);
  }
  if (cmd[0] === 'bash' && cmd[1] === '-lc') { try { out(execSync(cmd[2], { encoding: 'utf8', shell: '/bin/bash' })); process.exit(0); } catch (e) { out(String(e.stdout || '') + String(e.stderr || '')); process.exit(e.status || 1); } }
  process.exit(0);
}
process.exit(0);
