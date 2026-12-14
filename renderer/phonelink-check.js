// Orbit — Settings → Phone Link → Test connection (v0.14): what blocks a phone, with fixes; every address
// the PC has and why it is or isn't used; and a QR the phone opens to prove it reaches the PC.
(() => {
  const api = window.orbit; if (!api || !api.phoneLinkCheck) return;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KIND = { wifi: 'Wi-Fi', ethernet: 'Ethernet', vpn: 'VPN', virtual: 'virtual', bluetooth: 'Bluetooth', loopback: 'this PC', 'link-local': 'no network', other: 'network' };
  let last = null, waitT = null;

  function paint(r) {
    last = r; const out = $('#plCheckOut'); if (!out) return;
    if (!r) { out.innerHTML = ''; return; }
    const reachedNow = r.test && r.test.reached; // the phone got through, so a firewall warning no longer applies
    const issues = (r.issues || []).filter(i => !(reachedNow && i.fix === 'firewall')).map(i => `<div class="plc-issue ${i.level}"><i></i><span>${esc(i.text)}</span>${i.fix === 'firewall' ? '<button class="primary sm" data-fix="firewall" type="button">Allow Orbit on this network</button>' : ''}</div>`).join('');
    const addrs = (r.candidates || []).filter(c => c.kind !== 'loopback').map((c, i, a) => `<div class="plc-addr ${c.usable ? 'use' : 'skip'}"><code>${esc(c.address)}</code><span>${esc(c.name)} · ${esc(KIND[c.kind] || c.kind)}</span><em>${c.usable ? (a.findIndex(x => x.usable) === i ? 'used first' : 'used') : esc(c.why)}</em></div>`).join('');
    const t = r.test;
    const reached = t && t.reached;
    const test = t && t.urls && t.urls.length ? `<div class="plc-test ${reached ? 'ok' : ''}">
        ${t.qr ? `<img src="${t.qr}" alt="Test link QR code" />` : ''}
        <div class="plc-test-t">${reached
          ? `<b>Your phone reached Orbit ✓</b><p class="muted sm">From ${esc(t.hits[t.hits.length - 1].ip)} to ${esc(t.hits[t.hits.length - 1].via)}. Same Wi-Fi works. Press <b>Pair a phone</b> below.</p>`
          : `<b>Now test from your phone</b><p class="muted sm">On the same Wi-Fi, scan this with the phone's camera (or type the address in its browser). The page should say "This phone can reach Orbit".</p>`}
          <div class="plc-urls">${t.urls.map(u => `<code>${esc(u)}</code>`).join('')}</div>
          ${reached ? '' : '<p class="muted sm plc-wait" id="plcWait">Waiting for your phone…</p>'}</div></div>` : '';
    out.innerHTML = `<div class="plc-box">${issues}${addrs ? `<h4 class="sb-h">Addresses on this PC</h4><div class="plc-addrs">${addrs}</div>` : ''}${test}</div>`;
    out.querySelectorAll('[data-fix=firewall]').forEach(b => b.onclick = async () => { b.disabled = true; b.textContent = 'Approve the admin prompt…'; const x = await api.phoneLinkCheck.fixFirewall(); paint(x.check || r); });
    clearTimeout(waitT);
    if (t && !reached) waitT = setTimeout(() => { const w = $('#plcWait'); if (w) w.textContent = 'No phone yet. If the page doesn\'t open: check the phone is on the same Wi-Fi (not mobile data or a guest network), and fix any red line above. Some routers keep devices apart ("AP isolation"); then use the tunnel instead.'; }, 45000);
  }
  async function run() {
    const b = $('#plCheckBtn'); b.disabled = true; b.textContent = 'Checking…';
    try { paint(await api.phoneLinkCheck.run()); } catch (e) { paint({ issues: [{ level: 'error', text: e.message }] }); }
    b.disabled = false; b.textContent = 'Test again';
  }
  const btn = $('#plCheckBtn'); if (btn) btn.onclick = run;
  // a phone opening the test page shows up at once
  api.on('phoneLink:status', (s) => { if (last && s && s.test) { last.test = { ...s.test, qr: last.test && last.test.qr }; paint(last); } });
  window.OrbitLinkCheck = { run, paint };
})();
