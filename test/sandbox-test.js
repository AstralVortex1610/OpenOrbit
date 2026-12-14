// Sandbox (v0.13.0): commands run in Orbit's own Linux, files outside shared folders need the user's OK,
// shares mount with the right access, copies back to the PC are approved, cleanup reports space freed,
// and sandbox tools only appear when it's on. Uses a fake wsl.exe (test/fake-wsl) on PATH.
process.env.ORBIT_SANDBOX_TEST = '1';
const path = require('path'); const fs = require('fs'); const os = require('os');
const Module = require('module'); const orig = Module._load;
Module._load = function (r, ...a) { if (r === 'electron') return { shell: {}, nativeImage: null }; return orig.call(this, r, ...a); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-sb-'));
process.env.FAKE_LOG = path.join(tmp, 'wsl.log');
process.env.ORBIT_SANDBOX_ROOT = path.join(tmp, 'linux');
process.env.PATH = require('./_fake-wsl').install('/tmp/fakewsl') + ':' + process.env.PATH; // v14-E: the fake wsl.exe now lives in the repo
const { Store } = require('../src/store'); const { Sandbox } = require('../src/sandbox'); const { buildTools, allSchemas } = require('../src/tools');
const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok ', m); };
(async () => {
  const store = new Store(path.join(tmp, 'data'), null);
  const app = { getPath: () => path.join(tmp, 'data') };
  const sb = new Sandbox({ store, app, emit: () => {} });
  const asks = []; let answer = true;
  const agent = { store, sandbox: sb, hub: null, requestApproval: async (lane, title, detail) => { asks.push(title + ' | ' + detail); return answer; } };
  assert(!allSchemas(agent).some(t => /^sandbox_/.test(t.function.name)), 'sandbox tools hidden while it is off');
  store.saveSettings({ sandboxOn: true });
  const st = await sb.status();
  assert(st.state === 'ready', 'status ready: ' + st.text);
  assert(allSchemas(agent).some(t => t.function.name === 'sandbox_share'), 'sandbox tools shown when on and ready');
  const T = buildTools(agent, { id: 'main' });

  const r = await T.run_command({ command: 'echo hi-from-linux' });
  assert(/exit code 0 \(sandbox, in \/home\/orbit\/work\/tmp\/main\)/.test(r) && /hi-from-linux/.test(r), 'run_command runs in the sandbox scratch folder');
  asks.length = 0; answer = false;
  const w = await T.run_command({ command: 'echo win', where: 'windows' });
  assert(asks.length === 1 && /declined/.test(w), 'a Windows command needs the user\'s OK');

  const share = path.join(tmp, 'Projects'); fs.mkdirSync(share); fs.writeFileSync(path.join(share, 'a.txt'), 'shared file');
  const secret = path.join(tmp, 'Private'); fs.mkdirSync(secret); fs.writeFileSync(path.join(secret, 'b.txt'), 'private');
  asks.length = 0; answer = false;
  let err = ''; try { await T.read_file({ path: path.join(secret, 'b.txt') }); } catch (e) { err = e.message; }
  assert(asks.length === 1 && /didn't allow/.test(err), 'reading an unshared file asks first, and no means no');

  asks.length = 0; answer = true;
  const sr = await T.sandbox_share({ path: share, mode: 'read', why: 'to read your project' });
  assert(asks.length === 1 && /\/mnt\/win\/Projects/.test(sr), 'sharing asks, then gives the sandbox path: ' + sr);
  const mounts = fs.readFileSync(process.env.FAKE_LOG + '.stdin', 'utf8');
  assert(/mount -t drvfs .*Projects.* -o ro,uid=1000/.test(mounts), 'read-only share mounts ro');
  asks.length = 0;
  assert((await T.read_file({ path: path.join(share, 'a.txt') })) === 'shared file' && asks.length === 0, 'reading a shared file needs no prompt');
  asks.length = 0; answer = false;
  err = ''; try { await T.write_file({ path: path.join(share, 'a.txt'), content: 'x' }); } catch (e) { err = e.message; }
  assert(asks.length === 1 && fs.readFileSync(path.join(share, 'a.txt'), 'utf8') === 'shared file', 'writing in a read-only share asks first');
  await sb.share(share, 'full');
  assert(/-o rw,metadata/.test(fs.readFileSync(process.env.FAKE_LOG + '.stdin', 'utf8')), 'full access share mounts rw');
  asks.length = 0;
  await T.write_file({ path: path.join(share, 'a.txt'), content: 'changed' });
  assert(asks.length === 0 && fs.readFileSync(path.join(share, 'a.txt'), 'utf8') === 'changed', 'full access edits in place without prompts');

  // a file made in the sandbox, copied to the PC
  const lin = path.join(process.env.ORBIT_SANDBOX_ROOT, 'home/orbit/work'); fs.mkdirSync(lin, { recursive: true }); fs.writeFileSync(path.join(lin, 'report.pdf'), 'PDF');
  const pen = path.join(tmp, 'PenDrive'); fs.mkdirSync(pen);
  asks.length = 0; answer = true;
  const ap = await T.sandbox_apply({ from: '/home/orbit/work/report.pdf', to: path.join(pen, 'report.pdf') });
  assert(asks.length === 1 && /Copied/.test(ap) && fs.readFileSync(path.join(pen, 'report.pdf'), 'utf8') === 'PDF', 'copy to the PC is approved, then lands');
  assert((await T.write_file({ path: '/home/orbit/work/n.txt', content: 'linux' })) && fs.existsSync(path.join(lin, 'n.txt')), 'Linux paths are files in the sandbox');

  const c = await T.sandbox_cleanup({});
  assert(/12 MB freed/.test(c), 'cleanup reports space freed');
  assert(/find \/home\/orbit\/work\/tmp -mindepth 1 -maxdepth 1 -mtime \+1/.test(fs.readFileSync(process.env.FAKE_LOG + '.stdin', 'utf8')) && !/\/mnt\/win/.test(fs.readFileSync(process.env.FAKE_LOG + '.stdin', 'utf8').split('before=')[1]), 'cleanup never touches shared folders');
  await sb.endTask('w1');
  sb.stop();

  // ---- v14-E: duplicate sandboxes (reinstalls used to leave extra copies) ----
  const D = require('../src/sandbox-distros');
  const u16 = (t, bom) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(t, 'utf16le')]);
  assert(JSON.stringify(D.parseQuiet(u16('Ubuntu\r\norbit\r\n', true))) === '["Ubuntu","orbit"]' && JSON.stringify(D.parseQuiet(u16('orbit\r\n', false))) === '["orbit"]' && JSON.stringify(D.parseQuiet(Buffer.from('orbit\n'))) === '["orbit"]', 'wsl -l -q parses as UTF-16 with or without BOM, and UTF-8');
  const vv = D.parseVerbose(u16('  NAME      STATE           VERSION\r\n* Ubuntu    Running         2\r\n  orbit-2   Stopped         2\r\n', true));
  assert(vv.length === 2 && vv[0].isDefault && vv[1].name === 'orbit-2' && vv[1].state === 'Stopped' && vv[1].version === 2, 'wsl -l -v parses (header skipped by shape, not by its words)');
  assert(['orbit', 'orbit-2', 'Orbit-Sandbox', 'OrbitSandbox', 'orbit_old'].every(n => D.NAME_RE.test(n)) && !['orbital', 'Ubuntu', 'myorbit'].some(n => D.NAME_RE.test(n)), 'Orbit-like names are candidates, others are not');
  const lx = D.parseLxss('HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{abc-1}\r\n    DistributionName    REG_SZ    orbit\r\n    BasePath    REG_SZ    \\\\?\\C:\\Users\\A\\AppData\\Roaming\\Orbit\\sandbox\\disk\r\n');
  assert(lx.orbit && lx.orbit.basePath === 'C:\\Users\\A\\AppData\\Roaming\\Orbit\\sandbox\\disk', 'registry BasePath read (\\\\?\\ prefix dropped)');

  process.env.HOME = tmp; // setup writes ~/.wslconfig
  const stateFile = path.join(tmp, 'wsl-state.json'); process.env.FAKE_WSL_STATE = stateFile;
  const setState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s));
  const getState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const dataDir = path.join(tmp, 'data');
  const orbitDir = path.join(dataDir, 'sandbox');
  // 1) a v0.13 "orbit" plus leftovers: a marked copy in Orbit's folder, an unconfirmed Orbit-named one, and the user's own distros
  setState({ utf16: true, distros: { Ubuntu: { ready: false }, orbit: { ready: true, user: true, basePath: path.join(orbitDir, 'disk') }, 'orbit-2': { ready: true, user: true, marker: { id: 'old1' }, basePath: path.join(orbitDir, 'disk-old') }, 'Orbit-Sandbox': { ready: false, user: false, basePath: 'D:\\Stuff\\wsl' }, orbital: { ready: true, user: true } } });
  fs.rmSync(path.join(orbitDir, 'install.json'), { force: true }); // as left by v0.13: no record, no marker
  const s1 = await sb.status();
  assert(s1.state === 'ready' && s1.extra === 2, 'status stays on orbit and counts 2 extra copies: ' + JSON.stringify(s1));
  const inst = JSON.parse(fs.readFileSync(path.join(orbitDir, 'install.json'), 'utf8'));
  assert(inst.distro === 'orbit' && inst.id && getState().distros.orbit.marker && getState().distros.orbit.marker.id === inst.id, 'the v0.13 install gets a marker inside and an install record in the Orbit data folder');
  const dup = await sb.duplicates();
  assert(dup.keep.name === 'orbit' && dup.duplicates.map(d => d.name).sort().join() === 'Orbit-Sandbox,orbit-2', 'duplicates: keeps orbit, lists orbit-2 and Orbit-Sandbox (not Ubuntu or orbital)');
  assert(dup.duplicates.find(d => d.name === 'orbit-2').confirmed && !dup.duplicates.find(d => d.name === 'Orbit-Sandbox').confirmed, 'only the copy with Orbit\'s marker is confirmed as Orbit\'s');
  fs.writeFileSync(process.env.FAKE_LOG, '');
  const rm = await sb.removeDuplicates(['orbit-2', 'Orbit-Sandbox', 'orbit', 'Ubuntu']);
  const left = Object.keys(getState().distros).sort().join();
  assert(rm.removed.join() === 'orbit-2' && left === 'Orbit-Sandbox,Ubuntu,orbit,orbital', 'removal: only the confirmed extra goes; the one in use, unconfirmed and other distros stay (' + left + ') · ' + rm.text);
  assert(!/--unregister (orbit|Ubuntu|Orbit-Sandbox)\b(?!-)/.test(fs.readFileSync(process.env.FAKE_LOG, 'utf8').replace(/--unregister orbit-2/g, '')), 'never unregisters anything but the picked duplicate');
  const nothing = await sb.removeDuplicates([]);
  assert(nothing.removed.length === 0, 'nothing removed without a pick');

  // 2) Orbit reinstalled: settings are fresh, "orbit" is gone, an older marked copy exists -> reuse it, no new import
  setState({ utf16: true, distros: { 'orbit-old': { ready: true, user: true, marker: { id: 'keepme' }, basePath: 'C:\\Old\\Orbit' } } });
  fs.rmSync(path.join(orbitDir, 'install.json'));
  const store2 = new Store(path.join(tmp, 'data2'), null); store2.saveSettings({ sandboxOn: true });
  const sb2 = new Sandbox({ store: store2, app, emit: () => {} });
  fs.writeFileSync(process.env.FAKE_LOG, '');
  const s2 = await sb2.setup();
  const log2 = fs.readFileSync(process.env.FAKE_LOG, 'utf8');
  assert(s2.state === 'ready' && sb2.distro === 'orbit-old' && !/--import/.test(log2), 'setup after a reinstall reuses the existing copy instead of importing another: ' + s2.text);
  assert(Object.keys(getState().distros).length === 1, 'still exactly one sandbox');
  const r2 = await buildTools({ store: store2, sandbox: sb2, hub: null, requestApproval: async () => true }, { id: 'main' }).run_command({ command: 'echo reuse-ok' });
  assert(/reuse-ok/.test(r2) && /-d orbit-old --cd/.test(fs.readFileSync(process.env.FAKE_LOG, 'utf8')), 'commands then run in the reused copy');
  sb2.stop();

  // 3) fresh PC (UTF-8 WSL): setup imports one "orbit", marks it right away; running setup again imports nothing
  setState({ utf16: false, distros: { Ubuntu: { ready: false } } });
  fs.rmSync(path.join(orbitDir, 'install.json'), { force: true });
  const store3 = new Store(path.join(tmp, 'data3'), null); store3.saveSettings({ sandboxOn: true });
  const sb3 = new Sandbox({ store: store3, app, emit: () => {} });
  fs.mkdirSync(orbitDir, { recursive: true }); const tar = path.join(orbitDir, 'rootfs.tar.gz'); fs.writeFileSync(tar, ''); fs.truncateSync(tar, 101e6); // no download in tests
  fs.writeFileSync(process.env.FAKE_LOG, '');
  const s3 = await sb3.setup();
  const imports = (fs.readFileSync(process.env.FAKE_LOG, 'utf8').match(/--import/g) || []).length;
  assert(s3.state === 'ready' && imports === 1 && getState().distros.orbit && getState().distros.orbit.marker, 'fresh setup imports once and marks the copy: ' + s3.text);
  const s3b = await sb3.setup();
  assert(s3b.state === 'ready' && (fs.readFileSync(process.env.FAKE_LOG, 'utf8').match(/--import/g) || []).length === 1 && Object.keys(getState().distros).sort().join() === 'Ubuntu,orbit', 'setup again: no second copy');
  sb3.stop();
  console.log('\nall sandbox checks passed'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
