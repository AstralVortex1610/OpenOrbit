// Orbit — Undo for file actions (v0.14): the "Undo" chip on a chat step, the Settings > File checkpoints
// list, and the Sandbox "Clean up duplicates" prompt.
(() => {
  const api = window.orbit;
  if (!api) return;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ago = (t) => { const s = Math.max(0, (Date.now() - t) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; if (s < 86400) return Math.floor(s / 3600) + ' h ago'; return Math.floor(s / 86400) + ' d ago'; };
  const size = (b) => b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : (b || 0) + ' B';
  const UNDO = '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';

  // A small confirm card shown right after `anchor` (a conflict: the file changed since).
  function confirmAfter(anchor, title, detail, yes) {
    return new Promise((resolve) => {
      const c = document.createElement('div'); c.className = 'ck-confirm';
      c.innerHTML = `<div class="ck-ct">${esc(title)}</div><div class="ck-cd">${esc(detail)}</div><div class="ck-ca"><button class="primary sm" data-a="1">${esc(yes)}</button><button class="ghost sm" data-a="0">Keep it as it is</button></div>`;
      c.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; e.stopPropagation(); c.remove(); resolve(b.dataset.a === '1'); });
      anchor.after(c);
    });
  }

  async function restore(id, anchor, done, onAsk) {
    let r = await api.checkpoints.restore(id, false);
    if (!r.ok && r.conflict) {
      if (onAsk) onAsk();
      const go = await confirmAfter(anchor, 'This file changed since', `${r.conflict} The current version is saved first, so you can get it back from Settings > File checkpoints.`, 'Undo anyway');
      if (!go) return done({ ok: false, kept: true });
      r = await api.checkpoints.restore(id, true);
    }
    done(r);
  }

  // Undo chip on a tool step in the chat.
  function chip(stepEl, cp) {
    if (!stepEl || !cp || stepEl.querySelector('.ck-chip')) return;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ck-chip';
    if (cp.skipped) { b.disabled = true; b.classList.add('off'); b.title = cp.note || ''; b.textContent = 'No undo (too big)'; }
    else { b.innerHTML = `${UNDO}<span>Undo</span>`; b.title = `${cp.label}. Puts the file back the way it was.`; }
    b.addEventListener('click', (e) => {
      e.stopPropagation(); if (b.disabled) return;
      b.disabled = true; b.querySelector('span').textContent = 'Undoing…';
      restore(cp.id, stepEl.nextElementSibling && stepEl.nextElementSibling.classList.contains('step-detail') ? stepEl.nextElementSibling : stepEl, (r) => {
        if (r.ok) { b.classList.add('done'); b.innerHTML = `${UNDO}<span>Undone</span>`; b.title = r.message || ''; }
        else if (r.kept) { b.disabled = false; b.querySelector('span').textContent = 'Undo'; }
        else { b.classList.add('off'); b.querySelector('span').textContent = /Already/.test(r.error || '') ? 'Undone' : 'Can\'t undo'; b.title = r.error || ''; }
        paintList();
      }, () => { b.querySelector('span').textContent = 'Confirm below'; });
    });
    stepEl.appendChild(b);
  }

  // Settings > File checkpoints
  async function paintList() {
    const box = document.getElementById('ckList'); if (!box) return;
    const list = await api.checkpoints.list();
    const total = list.reduce((a, c) => a + (c.stored || 0), 0);
    const st = document.getElementById('ckSummary'); if (st) st.textContent = list.length ? `${list.length} kept, ${size(total)}. Older than 7 days are removed; the folder stays under 500 MB.` : 'Nothing yet. When Orbit changes, moves or deletes one of your files, a copy is kept here for 7 days.';
    box.innerHTML = '';
    for (const c of list.slice(0, 60)) {
      const row = document.createElement('div'); row.className = 'ck-row' + (c.restoredAt ? ' undone' : '');
      row.innerHTML = `<div class="ck-t"><b>${esc(c.label)}</b><small title="${esc(c.path)}">${esc(c.action === 'move' ? c.to : c.path)}</small></div><span class="ck-when">${esc(ago(c.at))}${c.stored ? ' · ' + esc(size(c.stored)) : ''}</span>`;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost sm';
      if (c.restoredAt) { b.textContent = 'Undone'; b.disabled = true; }
      else { b.textContent = 'Restore'; b.onclick = () => { b.disabled = true; b.textContent = 'Restoring…'; restore(c.id, row, (r) => { if (!r.ok && !r.kept && r.error) b.title = r.error; paintList(); }); }; }
      row.appendChild(b); box.appendChild(row);
    }
  }

  // Settings > Sandbox: duplicate copies of the sandbox
  async function scanDupes(fromButton) {
    const box = document.getElementById('sbDupes'); if (!box || !api.sandboxDupes) return;
    const btn = document.getElementById('sbDedupe');
    if (fromButton && btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    let r; try { r = await api.sandboxDupes.scan(); } catch (e) { r = { error: e.message }; }
    if (btn) { btn.disabled = false; btn.textContent = 'Clean up duplicates'; }
    box.innerHTML = '';
    if (!r || r.error || r.unsupported) { if (fromButton) box.innerHTML = `<div class="sb-dupe-note">${esc((r && (r.error || r.text)) || 'Could not check.')}</div>`; return; }
    const extra = r.duplicates || [];
    if (!extra.length) { if (fromButton) box.innerHTML = `<div class="sb-dupe-note">No duplicate copies. ${r.keep ? `Orbit uses <b>${esc(r.keep.name)}</b>.` : ''}</div>`; return; }
    const sure = extra.filter(d => d.confirmed);
    const card = document.createElement('div'); card.className = 'sb-dupes-card';
    card.innerHTML = `<div class="ck-ct">${sure.length ? `Found ${sure.length} extra cop${sure.length === 1 ? 'y' : 'ies'} of Orbit's sandbox` : 'Found sandboxes with Orbit-like names'}</div>
      <div class="ck-cd">Reinstalling Orbit left these behind. Orbit keeps using <b>${esc(r.keep ? r.keep.name : 'orbit')}</b>${r.keep && r.keep.basePath ? ` (${esc(r.keep.basePath)})` : ''}. Removing the extras deletes everything inside them and frees the space. Your Windows files and shared folders are not touched.</div>
      <div class="sb-dupe-list">${extra.map(d => `<label class="sb-dupe"><input type="checkbox" ${d.confirmed ? 'checked' : 'disabled'} data-n="${esc(d.name)}"/><span><b>${esc(d.name)}</b><small>${esc(d.basePath || 'location unknown')}${d.bytes ? ' · ' + esc(size(d.bytes)) : ''} · ${esc(d.confirmed ? d.why : 'not confirmed as Orbit\'s, left alone')}</small></span></label>`).join('')}</div>
      <div class="ck-ca"><button class="primary sm" data-a="rm" ${sure.length ? '' : 'disabled'}>Remove extras</button><button class="ghost sm" data-a="no">Not now</button></div>`;
    card.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.a === 'no') { card.remove(); return; }
      const names = [...card.querySelectorAll('input:checked')].map(i => i.dataset.n); if (!names.length) return;
      b.disabled = true; b.textContent = 'Removing…';
      const res = await api.sandboxDupes.remove(names);
      box.innerHTML = `<div class="sb-dupe-note">${esc(res && res.text ? res.text : 'Done.')}</div>`;
    });
    box.appendChild(card);
  }

  window.OrbitCheckpoints = { chip, paintList, scanDupes };
  const wire = () => {
    const d = document.getElementById('sbDedupe'); if (d) d.onclick = () => scanDupes(true);
    const rf = document.getElementById('ckRefresh'); if (rf) rf.onclick = () => paintList();
    const s = document.querySelector('.rail-btn[data-view="settings"]'); if (s) s.addEventListener('click', async () => { paintList(); try { const st = await api.sandbox.status(); if (st && st.extra > 0) scanDupes(false); } catch {} });
    if (api.on) api.on('checkpoints:changed', () => paintList());
    paintList();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
})();
