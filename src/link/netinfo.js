// Orbit Phone Link — which of this PC's addresses a phone on the same Wi-Fi can actually reach, and
// why a phone can't connect (v0.14). Laptops often have several adapters: Wi-Fi, Ethernet, the WSL and
// Hyper-V virtual switches, VPNs (Tailscale, WireGuard, OpenVPN…), Bluetooth. Only a real Wi-Fi or
// Ethernet adapter with a default gateway is useful to a phone. On Windows, the network's profile
// (Public/Private) and Windows Firewall decide whether the phone gets in at all, so those are checked
// too, and a fix is offered (an allow rule, after the user approves the admin prompt).
const os = require('os');
const dgram = require('dgram');
const { spawn } = require('child_process');

const VIRTUAL = /vEthernet|WSL|Hyper-?V|Default Switch|docker|VirtualBox|VMware|vboxnet|virbr|veth|br-[0-9a-f]{6,}|Loopback|Pseudo|isatap|Teredo|6to4|Npcap|utun|awdl|llw|anpi|bridge\d|lxc|tap\d|tun\d/i;
const VPN = /VPN|Tailscale|ZeroTier|Hamachi|Radmin|WireGuard|wg\d|OpenVPN|TAP-Windows|Wintun|NordLynx|Nord|ProtonVPN|Proton|Mullvad|Cisco|AnyConnect|Fortinet|FortiClient|GlobalProtect|PANGP|Pulse|Cloudflare WARP|CloudflareWARP|Windscribe|Surfshark|ExpressVPN|Hotspot Shield|ppp\d|ipsec/i;
const BLUETOOTH = /Bluetooth|bnep/i;
const WIFI = /Wi-?Fi|WLAN|Wireless|802\.11|^wl|AirPort/i;
const ETHERNET = /Ethernet|^eth\d|^en[ops]\d|^enx|LAN\b|Local Area Connection/i;

const ip4 = (a) => a.split('.').map(Number);
const isPrivate = (a) => { const [x, y] = ip4(a); return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168); };
const isCgnat = (a) => { const [x, y] = ip4(a); return x === 100 && y >= 64 && y <= 127; }; // Tailscale and carrier NAT
const isLinkLocal = (a) => /^169\.254\./.test(a);

// One row per IPv4 address: { name, address, kind, usable, why, gateway, category, score }.
// ifaces: os.networkInterfaces() shape. extra: { defaultIp, win: [{ alias, desc, ip:[], gw:[], cat }] }
function candidates(ifaces = os.networkInterfaces(), extra = {}) {
  const rows = [];
  const win = Array.isArray(extra.win) ? extra.win : [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const a of list || []) {
      if (!(a.family === 'IPv4' || a.family === 4)) continue;
      const w = win.find(x => (x.ip || []).includes(a.address)) || win.find(x => x.alias === name) || null;
      const label = `${name} ${w && w.desc ? w.desc : ''}`;
      const gw = w ? (w.gw || []).filter(Boolean)[0] || '' : '';
      const r = { name, address: a.address, kind: 'other', usable: true, why: '', gateway: gw, category: w ? w.cat || '' : '', isDefault: extra.defaultIp === a.address, score: 0 };
      if (a.internal || /^127\./.test(a.address)) { r.kind = 'loopback'; r.usable = false; r.why = 'this PC only'; }
      else if (isLinkLocal(a.address)) { r.kind = 'link-local'; r.usable = false; r.why = 'no network (169.254 address)'; }
      else if (VIRTUAL.test(label)) { r.kind = 'virtual'; r.usable = false; r.why = 'virtual adapter (WSL, Hyper-V, Docker or a VM)'; }
      else if (BLUETOOTH.test(label)) { r.kind = 'bluetooth'; r.usable = false; r.why = 'Bluetooth network'; }
      else if (VPN.test(label) || isCgnat(a.address)) { r.kind = 'vpn'; r.usable = false; r.why = 'VPN adapter: a phone on your Wi-Fi can\'t reach it'; }
      else if (WIFI.test(label)) r.kind = 'wifi';
      else if (ETHERNET.test(label)) r.kind = 'ethernet';
      if (r.usable) {
        r.score = (r.isDefault ? 40 : 0) + (gw ? 30 : 0) + (r.kind === 'wifi' ? 20 : r.kind === 'ethernet' ? 15 : 0) + (isPrivate(a.address) ? 10 : 0) - (w && !gw ? 25 : 0);
        if (w && !gw && !r.isDefault) r.why = 'no gateway (not the network your phone is on)';
      }
      rows.push(r);
    }
  }
  return rows.sort((x, y) => (y.usable - x.usable) || (y.score - x.score));
}

// The local address the PC uses for its default route (no packet is sent). '' when offline.
function defaultRouteIp(timeout = 800) {
  return new Promise((resolve) => {
    let s; const done = (v) => { clearTimeout(t); try { s.close(); } catch {} resolve(v || ''); };
    const t = setTimeout(() => done(''), timeout);
    try { s = dgram.createSocket('udp4'); s.on('error', () => done('')); s.connect(53, '1.1.1.1', () => { try { done(s.address().address); } catch { done(''); } }); } catch { done(''); }
  });
}

function ps(script, timeout = 20000) {
  return new Promise((resolve) => {
    let out = ''; let p;
    try { p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true }); } catch { return resolve(''); }
    const t = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
    p.stdout.on('data', d => (out += d)); p.on('error', () => { clearTimeout(t); resolve(''); }); p.on('close', () => { clearTimeout(t); resolve(out); });
  });
}
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// Windows: adapters with gateways and network profile, firewall profiles, and the firewall rules for Orbit.
async function windowsInfo(exe, { withRules = true } = {}) {
  if (process.platform !== 'win32' && !process.env.ORBIT_FAKE_PS) return null;
  if (process.env.ORBIT_FAKE_PS) { try { return JSON.parse(process.env.ORBIT_FAKE_PS); } catch { return null; } }
  const script = `$ErrorActionPreference='SilentlyContinue'
$cfg = @(Get-NetIPConfiguration | ForEach-Object { [pscustomobject]@{ alias=[string]$_.InterfaceAlias; desc=[string]$_.InterfaceDescription; ip=@($_.IPv4Address | ForEach-Object { [string]$_.IPAddress }); gw=@($_.IPv4DefaultGateway | ForEach-Object { [string]$_.NextHop }); cat=[string]$_.NetProfile.NetworkCategory; net=[string]$_.NetProfile.Name } })
$fw = @(Get-NetFirewallProfile | ForEach-Object { [pscustomobject]@{ name=[string]$_.Name; on=[string]$_.Enabled; inbound=[string]$_.DefaultInboundAction; allowLocal=[string]$_.AllowLocalFirewallRules } })
$rules = @()
${withRules ? `$rules = @(Get-NetFirewallApplicationFilter -Program ${psq(exe)} | Get-NetFirewallRule | ForEach-Object { [pscustomobject]@{ name=[string]$_.DisplayName; on=[string]$_.Enabled; action=[string]$_.Action; dir=[string]$_.Direction; profile=[string]$_.Profile } })` : ''}
@{ cfg=$cfg; fw=$fw; rules=$rules } | ConvertTo-Json -Depth 4 -Compress`;
  const out = await ps(script);
  try { const j = JSON.parse(out.trim() || 'null'); if (!j) return null; const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]); return { cfg: arr(j.cfg).map(c => ({ ...c, ip: arr(c.ip), gw: arr(c.gw) })), fw: arr(j.fw), rules: arr(j.rules) }; } catch { return null; }
}

// A profile list like "Private, Public" or "Any" covers category?
const covers = (profile, cat) => { const c = String(cat || '').replace(/Authenticated$/i, ''); return /any/i.test(String(profile || '')) || (!!c && new RegExp(c, 'i').test(String(profile || ''))); };
const isOn = (v) => /true|1|yes/i.test(String(v));

// What stops a phone from connecting, worst first: [{ level: 'error'|'warn'|'ok'|'info', text, fix? }]
function diagnose({ listening, listenError, lan, rows, win, port }) {
  const out = [];
  if (listenError) out.push({ level: 'error', text: `Phone Link couldn't start: ${listenError}. Another app may be using port ${port}; pick another port under Connection.` });
  else if (!listening) out.push({ level: 'error', text: 'Phone Link is off.' });
  if (!lan) { out.push({ level: 'warn', text: 'Same network is off, so phones can only connect through the tunnel or your relay.' }); return out; }
  const usable = rows.filter(r => r.usable);
  const best = usable[0];
  if (!best) {
    const vpn = rows.find(r => r.kind === 'vpn');
    out.push({ level: 'error', text: vpn ? 'This PC is only on a VPN right now. Connect it to Wi-Fi or Ethernet (the same Wi-Fi as your phone).' : 'This PC isn\'t on Wi-Fi or Ethernet, so a phone can\'t find it on the same network.' });
    return out;
  }
  out.push({ level: 'ok', text: `Phones on the same Wi-Fi use ${best.address}:${port} (${best.kind === 'wifi' ? 'Wi-Fi' : best.kind === 'ethernet' ? 'Ethernet' : best.name}${best.gateway ? `, router ${best.gateway}` : ''}).` });
  if (usable.length > 1) out.push({ level: 'info', text: `Also listening on ${usable.slice(1).map(r => r.address).join(', ')}. The phone tries all of them.` });
  const vpnDefault = rows.find(r => r.kind === 'vpn' && r.isDefault);
  if (vpnDefault) out.push({ level: 'warn', text: `A VPN (${vpnDefault.name}) carries this PC's traffic. If the phone can't connect, allow "local network access" in the VPN or pause it.` });
  if (win) {
    const cat = (win.cfg.find(c => (c.ip || []).includes(best.address)) || {}).cat || best.category || '';
    const prof = cat && win.fw.find(p => new RegExp(cat.replace(/Authenticated$/i, ''), 'i').test(p.name));
    const inbound = win.rules.filter(r => /inbound|^1$/i.test(String(r.dir)) && isOn(r.on));
    const blocks = inbound.filter(r => /block|^4$/i.test(String(r.action)) && (!cat || covers(r.profile, cat) || !r.profile));
    const allows = inbound.filter(r => /allow|^2$/i.test(String(r.action)) && (!cat || covers(r.profile, cat)));
    const fwOn = prof ? isOn(prof.on) : true;
    if (blocks.length) out.push({ level: 'error', text: `Windows Firewall is blocking Orbit${cat ? ` on ${/public/i.test(cat) ? 'public' : 'private'} networks` : ''} (a "Cancel" on the firewall prompt does that).`, fix: 'firewall' });
    else if (fwOn && !allows.length) out.push({ level: 'error', text: /public/i.test(cat) ? 'Your Wi-Fi is set to Public in Windows, and Windows Firewall doesn\'t let phones reach Orbit on public networks.' : 'Windows Firewall has no rule letting phones reach Orbit yet.', fix: 'firewall' });
    else out.push({ level: 'ok', text: fwOn ? 'Windows Firewall lets phones reach Orbit on this network.' : 'Windows Firewall is off for this network.' });
  }
  return out;
}

// Elevated fix: turn off Orbit's inbound block rules and add one allow rule for Orbit on its port.
function firewallFixScript(exe, port, profiles = ['Private', 'Public', 'Domain']) {
  return `$exe=${psq(exe)}
Get-NetFirewallApplicationFilter -Program $exe -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Disable-NetFirewallRule
Remove-NetFirewallRule -DisplayName 'Orbit Phone Link' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'Orbit Phone Link' -Description 'Lets your paired phone reach Orbit on this network (end-to-end encrypted).' -Direction Inbound -Action Allow -Program $exe -Protocol TCP -LocalPort ${Number(port) || 47821} -Profile ${profiles.join(',')} | Out-Null`;
}
async function fixFirewall(exe, port) {
  if (process.platform !== 'win32') return { ok: false, error: 'Only needed on Windows.' };
  const enc = Buffer.from(firewallFixScript(exe, port), 'utf16le').toString('base64');
  await ps(`try { Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${enc}'; 'ok' } catch { 'cancelled' }`, 120000);
  return { ok: true };
}

module.exports = { candidates, defaultRouteIp, windowsInfo, diagnose, firewallFixScript, fixFirewall, isPrivate };
