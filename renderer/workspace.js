// Orbit — Workspace view: an infinite, pannable, zoomable dotted board Orbit works on live.
// Cards stream in from the agent ({ type: 'workspace' } events); the user drags, adds stickies,
// edits, connects cards, chats from the board, and wraps the session up into a plan.
(() => {
  const api = window.orbit;
  const md = window.renderMarkdown || ((s) => esc(s));
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const root = document.getElementById('view-workspace');
  if (!root || !api || !api.workspace) return;
  const toast = (t) => { const el = document.getElementById('toast'); if (!el) return; el.textContent = t; el.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 2600); };
  const I = {
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
    fit: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path d="M5 4.5h14v10l-5 5H5z"/><path d="M14 19.5v-5h5"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
    wrap: '<svg viewBox="0 0 24 24"><path d="M5 6h9M5 11h6M5 16h4"/><rect x="14" y="12" width="6" height="7" rx="1.5"/><path d="M17 9v3"/></svg>',
    chev: '<svg viewBox="0 0 24 24"><path d="m7 10 5 5 5-5"/></svg>',
    board: '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 9h17"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/></svg>',
  };

  root.innerHTML = `
    <div class="ws-top">
      <div class="ws-boards">
        <button class="ws-board-btn" id="wsBoardBtn">${I.board}<b id="wsName">Workspace</b>${I.chev}</button>
        <div class="ws-menu" id="wsMenu"></div>
      </div>
      <span class="ws-live" id="wsLive"><i></i>Orbit is working</span>
      <div class="ws-spacer"></div>
      <button class="ghost sm" id="wsAddNote" title="Add a sticky note (or double-click the board)">${I.note}Sticky</button>
      <div class="ws-zoom"><button id="wsZoomOut" title="Zoom out">${I.minus}</button><span id="wsZoomPct">100%</span><button id="wsZoomIn" title="Zoom in">${I.plus}</button><button id="wsFit" title="Fit everything">${I.fit}</button></div>
      <button class="primary sm ws-wrap" id="wsWrap" title="Orbit turns this session into a checklist and a flowchart plan">${I.wrap}Wrap up</button>
    </div>
    <div class="ws-canvas" id="wsCanvas">
      <div class="ws-world" id="wsWorld"><svg class="ws-edges" id="wsEdges"><defs><marker id="wsArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"/></marker></defs></svg><div class="ws-cursor" id="wsCursor"><svg viewBox="0 0 24 24"><path d="M4 3l15 7-6.5 2L10 19z"/></svg><span>Orbit</span></div></div>
      <div class="ws-empty" id="wsEmpty"><div class="ws-empty-in"><b>An open board for thinking with Orbit</b><span>Ask below and watch Orbit lay it out. Double-click anywhere for a sticky, drag to pan, Ctrl + scroll to zoom.</span></div></div>
      <div class="ws-planbar" id="wsPlanbar"></div>
    </div>
    <div class="ws-dock">
      <div class="ws-reply" id="wsReply"></div>
      <form class="ws-composer" id="wsForm"><textarea id="wsInput" rows="1" placeholder="Ask Orbit to work on this board…"></textarea><button type="submit" class="send" id="wsSend" title="Send">${I.send}</button></form>
    </div>`;

  const canvas = $('#wsCanvas'); const world = $('#wsWorld'); const svg = $('#wsEdges'); const cursor = $('#wsCursor');
  let board = null; let view = { x: 80, y: 80, z: 1 }; const els = new Map(); let selected = null;
  let orbitBusy = false; let lastOrbit = 0; let awaiting = false; let boardsCache = [];

  // ---------- view ----------
  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    const g = 24 * view.z; canvas.style.backgroundSize = `${g}px ${g}px`; canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
    $('#wsZoomPct').textContent = Math.round(view.z * 100) + '%';
    clearTimeout(applyView._t); if (board) applyView._t = setTimeout(() => api.workspace.op(board.id, { op: 'view', view }), 600);
  }
  function zoomAt(z, cx, cy) {
    z = Math.min(3, Math.max(0.15, z)); const r = canvas.getBoundingClientRect();
    const px = cx - r.left; const py = cy - r.top; const wx = (px - view.x) / view.z; const wy = (py - view.y) / view.z;
    view.z = z; view.x = px - wx * z; view.y = py - wy * z; applyView();
  }
  function fit(cards, animate = true) {
    cards = cards || (board ? board.cards : []); if (!cards.length) return;
    const x0 = Math.min(...cards.map(c => c.x)); const y0 = Math.min(...cards.map(c => c.y));
    const x1 = Math.max(...cards.map(c => c.x + c.w)); const y1 = Math.max(...cards.map(c => c.y + c.h));
    const r = canvas.getBoundingClientRect(); const pad = 70; const bottom = 120;
    const z = Math.min(1.25, Math.max(0.15, Math.min((r.width - pad * 2) / (x1 - x0 || 1), (r.height - pad - bottom) / (y1 - y0 || 1))));
    if (animate) { world.classList.add('ws-glide'); setTimeout(() => world.classList.remove('ws-glide'), 520); }
    view = { z, x: (r.width - (x1 - x0) * z) / 2 - x0 * z, y: pad + ((r.height - pad - bottom) - (y1 - y0) * z) / 2 - y0 * z }; applyView();
  }
  const toWorld = (cx, cy) => { const r = canvas.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; };

  // ---------- cards ----------
  const fileUrl = (p) => /^(https?:|data:|file:)/.test(p) ? p : 'file:///' + String(p).replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  function cardHtml(c) {
    const t = c.title ? `<div class="wc-title">${esc(c.title)}</div>` : '';
    switch (c.type) {
      case 'note': return `${t}<div class="wc-body wc-edit">${esc(c.text || '')}</div>`;
      case 'text': return `${t}<div class="wc-body wc-md wc-edit">${md(c.text || '')}</div>`;
      case 'code': return `<div class="wc-codehead"><span>${esc(c.lang || 'code')}</span>${c.title ? `<b>${esc(c.title)}</b>` : ''}</div><pre class="wc-code wc-edit">${esc(c.text || '')}</pre>`;
      case 'image': return `<div class="wc-img">${c.src ? `<img src="${esc(fileUrl(c.src))}" alt="" draggable="false">` : ''}</div>${c.title || c.text ? `<div class="wc-cap">${esc(c.title || c.text)}</div>` : ''}`;
      case 'link': return `<a class="wc-anchor" href="${esc(c.url || '#')}" target="_blank" rel="noreferrer"><span class="wc-fav">${esc((host(c.url || '?')[0] || '?').toUpperCase())}</span><span class="wc-lt"><b>${esc(c.title || host(c.url || ''))}</b><small>${esc(host(c.url || ''))}${c.text ? ' · ' + esc(c.text) : ''}</small></span>${I.link}</a>`;
      case 'checklist': return `${t}<ul class="wc-check">${(c.items || []).map((it, i) => `<li class="${it.done ? 'done' : ''}" data-i="${i}"><button class="wc-box" data-i="${i}" aria-label="Toggle"></button><span>${esc(it.text)}</span></li>`).join('')}</ul>`;
      case 'frame': return `<div class="wf-head"><b>${esc(c.title || 'Frame')}</b>${c.text ? `<span>${esc(c.text)}</span>` : ''}</div>`;
      case 'step': return `<div class="ws-step-t">${esc(c.title || '')}</div>${c.text ? `<div class="ws-step-d">${esc(c.text)}</div>` : ''}`;
      default: return `${t}<div class="wc-body">${esc(c.text || '')}</div>`;
    }
  }
  function drawCard(c, fresh) {
    let el = els.get(c.id);
    if (!el) { el = document.createElement('div'); el.dataset.id = c.id; els.set(c.id, el); if (c.type === 'frame') world.insertBefore(el, svg); else world.appendChild(el); }
    el.className = `wcard wc-${c.type}${c.color ? ' tint-' + c.color : ''}${c.frame ? ' in-frame' : ''}${selected === c.id ? ' sel' : ''}`;
    Object.assign(el.style, { left: c.x + 'px', top: c.y + 'px', width: c.w + 'px', minHeight: c.h + 'px', height: c.type === 'frame' || c.type === 'image' || c.type === 'step' ? c.h + 'px' : '' });
    el.innerHTML = cardHtml(c) + (c.type !== 'frame' ? '<i class="wc-handle" title="Drag to another card to connect"></i>' : '') + `<button class="wc-del" title="Delete">${I.x}</button>`;
    if (fresh) { el.classList.add('ws-in', 'ws-fresh'); setTimeout(() => el.classList.remove('ws-in'), 600); setTimeout(() => el.classList.remove('ws-fresh'), 2200); }
    return el;
  }
  function anchor(a, b) {
    const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }; const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const dx = bc.x - ac.x; const dy = bc.y - ac.y;
    if (Math.abs(dy) * 1.2 > Math.abs(dx) || (Math.abs(dx) < (a.w + b.w) / 2)) {
      const down = dy > 0; const s = { x: ac.x, y: down ? a.y + a.h : a.y }; const e = { x: bc.x, y: down ? b.y : b.y + b.h };
      const k = Math.max(30, Math.abs(e.y - s.y) / 2) * (down ? 1 : -1);
      return { d: `M${s.x},${s.y} C${s.x},${s.y + k} ${e.x},${e.y - k} ${e.x},${e.y}`, m: { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 } };
    }
    const right = dx > 0; const s = { x: right ? a.x + a.w : a.x, y: ac.y }; const e = { x: right ? b.x : b.x + b.w, y: bc.y };
    const k = Math.max(30, Math.abs(e.x - s.x) / 2) * (right ? 1 : -1);
    return { d: `M${s.x},${s.y} C${s.x + k},${s.y} ${e.x - k},${e.y} ${e.x},${e.y}`, m: { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 } };
  }
  function drawEdges() {
    if (!board) return;
    const by = new Map(board.cards.map(c => [c.id, c]));
    let out = svg.querySelector('defs').outerHTML;
    for (const e of board.edges) {
      const a = by.get(e.from); const b = by.get(e.to); if (!a || !b) continue;
      // Use the card's drawn height (cards grow with their text).
      const ha = (els.get(a.id) || {}).offsetHeight || a.h; const hb = (els.get(b.id) || {}).offsetHeight || b.h;
      const p = anchor({ ...a, h: ha }, { ...b, h: hb });
      out += `<path class="ws-edge${e.kind === 'flow' ? ' flow' : ''}${e._fresh ? ' fresh' : ''}" data-id="${e.id}" d="${p.d}" marker-end="url(#wsArrow)"/>`;
      if (e.label) out += `<g class="ws-elabel"><rect x="${p.m.x - e.label.length * 3.6 - 8}" y="${p.m.y - 11}" width="${e.label.length * 7.2 + 16}" height="22" rx="11"/><text x="${p.m.x}" y="${p.m.y + 4}">${esc(e.label)}</text></g>`;
      delete e._fresh;
    }
    svg.innerHTML = out;
  }
  function render() {
    for (const el of els.values()) el.remove(); els.clear();
    if (!board) return;
    // Frames first, so cards sit on top of them.
    [...board.cards].sort((a, b) => (b.type === 'frame') - (a.type === 'frame')).forEach(c => drawCard(c));
    requestAnimationFrame(drawEdges);
    $('#wsEmpty').classList.toggle('show', !board.cards.length);
    $('#wsName').textContent = board.name;
  }
  function moveCursorTo(c) {
    if (!c) return; lastOrbit = Date.now();
    cursor.style.transform = `translate(${c.x + c.w - 12}px, ${c.y + Math.min(c.h, 60) - 6}px)`;
    showWorking();
  }
  function showWorking() {
    const on = orbitBusy || Date.now() - lastOrbit < 3500;
    cursor.classList.toggle('on', on && !!board && board.cards.length > 0); $('#wsLive').classList.toggle('on', on);
    clearTimeout(showWorking._t); if (on) showWorking._t = setTimeout(showWorking, 1200);
  }

  // ---------- boards ----------
  async function loadBoards() { boardsCache = await api.workspace.list(); return boardsCache; }
  async function openBoard(id) {
    let list = await loadBoards();
    if (!id) id = (board && list.find(b => b.id === board.id) || list[0] || {}).id;
    if (!id) { const b = await api.workspace.create('My first board'); list = await loadBoards(); id = b.id; }
    const b = await api.workspace.get(id); if (!b || b.error) return;
    board = b; api.workspace.active(b.id);
    view = b.view && b.view.z ? { ...b.view } : { x: 80, y: 80, z: 1 };
    render(); applyView();
    if (!(b.view && b.view.z) || (b.view.x === 0 && b.view.y === 0 && b.cards.length)) fit(null, false);
  }
  function paintMenu() {
    const m = $('#wsMenu');
    m.innerHTML = boardsCache.map(b => `<div class="ws-mi${board && b.id === board.id ? ' on' : ''}" data-id="${b.id}"><span class="ws-mi-n">${esc(b.name)}</span><small>${b.cards} cards</small><button class="ws-mi-r" data-act="rename" title="Rename">✎</button><button class="ws-mi-d" data-act="delete" title="Delete">${I.x}</button></div>`).join('') + `<div class="ws-mi ws-new" data-act="new">${I.plus}<span>New board</span></div>`;
  }
  $('#wsBoardBtn').onclick = async (e) => { e.stopPropagation(); await loadBoards(); paintMenu(); $('#wsMenu').classList.toggle('open'); };
  document.addEventListener('click', (e) => { if (!e.target.closest('.ws-boards')) $('#wsMenu').classList.remove('open'); });
  $('#wsMenu').onclick = async (e) => {
    const row = e.target.closest('.ws-mi'); if (!row) return; e.stopPropagation();
    const act = (e.target.closest('[data-act]') || row).dataset.act;
    if (act === 'new') { const b = await api.workspace.create('Untitled board'); $('#wsMenu').classList.remove('open'); await openBoard(b.id); renameInline(); return; }
    const id = row.dataset.id;
    if (act === 'rename') { if (board.id !== id) await openBoard(id); $('#wsMenu').classList.remove('open'); renameInline(); return; }
    if (act === 'delete') { if (!confirm(`Delete the board "${row.querySelector('.ws-mi-n').textContent}"? This can't be undone.`)) return; await api.workspace.delete(id); if (board && board.id === id) board = null; await openBoard(); await loadBoards(); paintMenu(); return; }
    $('#wsMenu').classList.remove('open'); openBoard(id);
  };
  function renameInline() {
    const n = $('#wsName'); n.contentEditable = 'true'; n.focus(); document.getSelection().selectAllChildren(n);
    const done = async () => { n.contentEditable = 'false'; n.removeEventListener('blur', done); const v = n.textContent.trim(); if (v && board && v !== board.name) { board.name = v; await api.workspace.rename(board.id, v); } n.textContent = board ? board.name : ''; };
    n.addEventListener('blur', done); n.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); n.blur(); } if (e.key === 'Escape') { n.textContent = board.name; n.blur(); } };
  }
  $('#wsName').ondblclick = (e) => { e.stopPropagation(); renameInline(); };

  // ---------- user actions ----------
  const op = (o) => board && api.workspace.op(board.id, o);
  async function addNoteAt(x, y) {
    if (!board) await openBoard();
    const c = await op({ op: 'add', card: { type: 'note', text: '', x: Math.round(x), y: Math.round(y), color: 'sand' } });
    if (!c || c.error) return; c.by = 'user'; board.cards.push(c); const el = drawCard(c, true); $('#wsEmpty').classList.remove('show');
    editCard(el, c);
  }
  $('#wsAddNote').onclick = () => { const r = canvas.getBoundingClientRect(); const p = toWorld(r.left + r.width / 2 - 110, r.top + r.height / 2 - 120); addNoteAt(p.x + (Math.random() * 40 - 20), p.y); };
  function editCard(el, c) {
    const body = el.querySelector('.wc-edit'); if (!body) return;
    if (c.type === 'text') body.textContent = c.text || '';
    body.contentEditable = 'plaintext-only'; el.classList.add('editing'); body.focus();
    const r = document.createRange(); r.selectNodeContents(body); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    body.onblur = () => {
      body.contentEditable = 'false'; el.classList.remove('editing');
      const text = body.innerText.replace(/\n$/, '');
      if (!text.trim() && c.type === 'note' && !c.title) { removeCard(c.id); return; }
      if (text !== (c.text || '')) { c.text = text; op({ op: 'update', id: c.id, patch: { text } }); }
      drawCard(c); drawEdges();
    };
    body.onkeydown = (e) => { if (e.key === 'Escape') body.blur(); e.stopPropagation(); };
  }
  function removeCard(id) {
    if (!board) return; const kids = board.cards.filter(k => k.frame === id).map(k => k.id); const gone = new Set([id, ...kids]);
    board.cards = board.cards.filter(c => !gone.has(c.id)); board.edges = board.edges.filter(e => !gone.has(e.from) && !gone.has(e.to));
    for (const g of gone) { const el = els.get(g); if (el) { el.classList.add('ws-out'); setTimeout(() => el.remove(), 220); els.delete(g); } }
    op({ op: 'remove', id }); drawEdges(); if (selected === id) selected = null;
  }
  const select = (id) => { selected = id; for (const [k, el] of els) el.classList.toggle('sel', k === id); };

  // Pointer: pan the board, drag cards (frames carry their contents), drag a handle to connect.
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    const card = e.target.closest('.wcard');
    if (e.target.closest('.wc-del')) { e.stopPropagation(); removeCard(card.dataset.id); return; }
    if (e.target.closest('.wc-box')) return;
    if (e.target.closest('a')) return;
    if (card && card.classList.contains('editing')) return;
    if (card && e.button === 0 && !e.altKey) {
      const c = board.cards.find(x => x.id === card.dataset.id); if (!c) return;
      select(c.id);
      if (e.target.classList.contains('wc-handle')) { drag = { kind: 'link', from: c, line: null }; canvas.setPointerCapture(e.pointerId); return; }
      const kids = c.type === 'frame' ? board.cards.filter(k => k.frame === c.id) : [];
      drag = { kind: 'card', c, kids, sx: e.clientX, sy: e.clientY, ox: c.x, oy: c.y, ko: kids.map(k => [k.x, k.y]), moved: false };
      canvas.setPointerCapture(e.pointerId); return;
    }
    select(null);
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }; canvas.classList.add('panning'); canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.kind === 'pan') { view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; applyView(); return; }
    if (drag.kind === 'card') {
      const dx = (e.clientX - drag.sx) / view.z; const dy = (e.clientY - drag.sy) / view.z; if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      drag.c.x = Math.round(drag.ox + dx); drag.c.y = Math.round(drag.oy + dy);
      drag.kids.forEach((k, i) => { k.x = Math.round(drag.ko[i][0] + dx); k.y = Math.round(drag.ko[i][1] + dy); const el = els.get(k.id); if (el) { el.style.left = k.x + 'px'; el.style.top = k.y + 'px'; } });
      const el = els.get(drag.c.id); el.style.left = drag.c.x + 'px'; el.style.top = drag.c.y + 'px'; el.classList.add('dragging');
      drawEdges(); return;
    }
    if (drag.kind === 'link') {
      const p = toWorld(e.clientX, e.clientY); const a = drag.from;
      if (!drag.line) { drag.line = document.createElementNS('http://www.w3.org/2000/svg', 'path'); drag.line.setAttribute('class', 'ws-edge draft'); }
      if (!drag.line.isConnected) svg.appendChild(drag.line);
      drag.line.setAttribute('d', `M${a.x + a.w},${a.y + a.h / 2} L${p.x},${p.y}`);
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = drag; drag = null; canvas.classList.remove('panning'); if (!d) return;
    if (d.kind === 'card') { const el = els.get(d.c.id); if (el) el.classList.remove('dragging'); if (d.moved) op({ op: 'update', id: d.c.id, patch: { x: d.c.x, y: d.c.y } }); }
    if (d.kind === 'link') {
      if (d.line) d.line.remove();
      const t = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest && x.closest('.wcard')).find(x => x && x.dataset.id !== d.from.id && !x.classList.contains('wc-frame'));
      if (t) api.workspace.op(board.id, { op: 'connect', from: d.from.id, to: t.dataset.id }).then(edge => { if (edge && !edge.error && !board.edges.some(x => x.id === edge.id)) { board.edges.push({ ...edge, _fresh: true }); drawEdges(); } });
    }
  });
  canvas.addEventListener('dblclick', (e) => {
    const card = e.target.closest('.wcard');
    if (card) { const c = board.cards.find(x => x.id === card.dataset.id); if (c && ['note', 'text', 'code'].includes(c.type)) editCard(card, c); return; }
    const p = toWorld(e.clientX, e.clientY); addNoteAt(p.x - 110, p.y - 40);
  });
  canvas.addEventListener('click', (e) => {
    const box = e.target.closest('.wc-box'); if (!box) return;
    const c = board.cards.find(x => x.id === box.closest('.wcard').dataset.id); const i = Number(box.dataset.i);
    c.items[i].done = !c.items[i].done; drawCard(c); op({ op: 'update', id: c.id, patch: { items: c.items } });
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(view.z * Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
    else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(); }
  }, { passive: false });
  document.addEventListener('keydown', (e) => {
    if (!root.classList.contains('active') || /INPUT|TEXTAREA/.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); removeCard(selected); }
    if (e.key === '0' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); fit(); }
  });
  const zoomBtn = (k) => { const r = canvas.getBoundingClientRect(); zoomAt(view.z * k, r.left + r.width / 2, r.top + r.height / 2); };
  $('#wsZoomIn').onclick = () => zoomBtn(1.2); $('#wsZoomOut').onclick = () => zoomBtn(1 / 1.2); $('#wsFit').onclick = () => fit();

  // ---------- chat from the board ----------
  const input = $('#wsInput');
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#wsForm').requestSubmit(); } });
  function showReply(html, cls = '') { const r = $('#wsReply'); r.className = 'ws-reply show ' + cls; r.innerHTML = html + '<button class="ws-reply-x" title="Hide">' + I.x + '</button>'; r.querySelector('.ws-reply-x').onclick = () => r.classList.remove('show'); }
  $('#wsForm').onsubmit = async (e) => {
    e.preventDefault(); const text = input.value.trim(); if (!text) return;
    if (!board) await openBoard();
    input.value = ''; input.style.height = 'auto'; awaiting = true; orbitBusy = true; showWorking();
    showReply(`<div class="ws-you">${esc(text)}</div><div class="ws-think"><i></i><i></i><i></i></div>`);
    await api.workspace.send(board.id, text);
  };
  $('#wsWrap').onclick = async () => {
    if (!board) return; if (!board.cards.length) { toast('Put something on the board first.'); return; }
    awaiting = true; orbitBusy = true; showWorking();
    showReply('<div class="ws-you">Wrap up this session</div><div class="ws-think"><i></i><i></i><i></i></div>');
    await api.workspace.wrapup(board.id);
  };

  // ---------- live events from Orbit ----------
  const lane = (e) => !e.project && !e.side && !e.worker;
  api.on('agent:event', async (e) => {
    if (e.type === 'busy' && !e.project) { orbitBusy = !!e.busy; showWorking(); return; }
    if (e.type === 'assistant_end' && lane(e) && awaiting) { awaiting = false; orbitBusy = false; showWorking(); if (e.text) showReply(`<div class="md">${md(e.text)}</div>`); return; }
    if (e.type === 'error' && awaiting) { awaiting = false; showReply(`<div class="ws-err">${esc(e.message || 'Something went wrong.')}</div>`); return; }
    if (e.type !== 'workspace') return;
    if (e.op === 'boards') { await loadBoards(); if ($('#wsMenu').classList.contains('open')) paintMenu(); if (!board && root.classList.contains('active')) openBoard(e.board); return; }
    if (!board || e.board !== board.id) {
      // Orbit started on another board: follow it while the user is watching the workspace.
      if (root.classList.contains('active') && ['add', 'wrapup'].includes(e.op)) await openBoard(e.board);
      return;
    }
    if (e.op === 'add') { if (!board.cards.some(c => c.id === e.card.id)) board.cards.push(e.card); drawCard(e.card, true); moveCursorTo(e.card); $('#wsEmpty').classList.remove('show'); requestAnimationFrame(drawEdges); ensureVisible(e.card); }
    else if (e.op === 'update') { const i = board.cards.findIndex(c => c.id === e.card.id); if (i >= 0) board.cards[i] = e.card; else board.cards.push(e.card); for (const k of e.moved || []) { const j = board.cards.findIndex(c => c.id === k.id); if (j >= 0) board.cards[j] = k; drawCard(k); } const el = drawCard(e.card); el.classList.add('ws-fresh'); setTimeout(() => el.classList.remove('ws-fresh'), 1600); moveCursorTo(e.card); requestAnimationFrame(drawEdges); }
    else if (e.op === 'edge') { const i = board.edges.findIndex(x => x.id === e.edge.id); if (i >= 0) board.edges[i] = e.edge; else board.edges.push({ ...e.edge, _fresh: true }); drawEdges(); lastOrbit = Date.now(); showWorking(); }
    else if (e.op === 'unedge') { board.edges = board.edges.filter(x => x.id !== e.id); drawEdges(); }
    else if (e.op === 'remove') { const g = new Set(e.ids); board.cards = board.cards.filter(c => !g.has(c.id)); board.edges = board.edges.filter(x => !g.has(x.from) && !g.has(x.to)); for (const id of e.ids) { const el = els.get(id); if (el) { el.remove(); els.delete(id); } } drawEdges(); }
    else if (e.op === 'clear') { board.cards = []; board.edges = []; render(); }
    else if (e.op === 'wrapup') {
      const f = board.cards.find(c => c.id === e.frame); if (f) setTimeout(() => fit([f]), 250);
      const name = String(e.file || '').split(/[\\/]/).pop();
      const pb = $('#wsPlanbar'); pb.innerHTML = `${I.file}<span>Plan saved as <b>${esc(name)}</b></span><button class="ghost sm" id="wsOpenPlan">Open</button><button class="ws-pb-x" title="Hide">${I.x}</button>`; pb.classList.add('show');
      $('#wsOpenPlan').onclick = () => api.workspace.openPlan(board.id); pb.querySelector('.ws-pb-x').onclick = () => pb.classList.remove('show');
    }
  });
  // Keep the newest card in view while Orbit adds things, without fighting a user who is panning.
  function ensureVisible(c) {
    if (drag) return; const r = canvas.getBoundingClientRect();
    const sx = c.x * view.z + view.x; const sy = c.y * view.z + view.y; const sw = c.w * view.z; const sh = c.h * view.z;
    if (sx > 20 && sy > 20 && sx + sw < r.width - 20 && sy + sh < r.height - 130) return;
    const all = board.cards.filter(k => !k.frame || k.frame === c.frame);
    fit(all.length > 1 ? all : [c]);
  }

  window.addEventListener('orbit-view', (e) => { if (e.detail.view === 'workspace') { if (!board) openBoard(); else { applyView(); drawEdges(); } setTimeout(() => input.focus(), 60); } });
  window.addEventListener('resize', () => { if (root.classList.contains('active')) drawEdges(); });
  window.OrbitWorkspace = { open: openBoard, fit, get board() { return board; } };
})();
