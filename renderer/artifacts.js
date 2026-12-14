// Orbit — Artifacts side panel (next to the chat): a doc (editable rich text), slides (strip + big
// slide, editable) or a PDF (pdf.js). Select text → "Ask Orbit to edit this" → Orbit's artifact_edit
// lands in place. Export to PPTX (with the user's template), PDF and DOCX.
(() => {
  const api = window.orbit;
  const chat = document.getElementById('view-chat');
  if (!api || !api.artifacts || !chat) return;
  const md = window.renderMarkdown || ((s) => esc(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const $ = (s, el = document) => el.querySelector(s);
  const I = {
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4M9 12h6M9 15.5h6"/></svg>',
    slides: '<svg viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="11" rx="1.5"/><path d="M12 16v3.5M8.5 19.5h7"/></svg>',
    pdf: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/><path d="M9 16v-4h1.5a1.3 1.3 0 0 1 0 2.6H9"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8z"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M12 4.5v11M7 11l5 5 5-5M5 19.5h14"/></svg>',
    open: '<svg viewBox="0 0 24 24"><path d="M14.5 4.5h5v5M19.5 4.5 11 13M18 14v5.5H4.5V6H10"/></svg>',
  };
  const panel = document.createElement('aside'); panel.className = 'art-panel'; panel.id = 'artPanel';
  panel.innerHTML = `
    <div class="art-resize" title="Drag to resize"></div>
    <div class="art-head">
      <span class="art-kind" id="artKind"></span>
      <div class="art-titles"><b id="artTitle" spellcheck="false"></b><small id="artState"></small></div>
      <div class="art-exp" id="artExp"></div>
      <button class="art-x" id="artClose" title="Close">${I.x}</button>
    </div>
    <div class="art-body" id="artBody"></div>
    <div class="art-ask" id="artAsk"><button class="art-ask-btn" id="artAskBtn">${I.spark}Ask Orbit to edit this</button><form class="art-ask-form" id="artAskForm"><input id="artAskIn" placeholder="e.g. make this shorter, more formal…" autocomplete="off"/><button type="submit" title="Send">${I.send}</button></form></div>
    <div class="art-busy" id="artBusy"><i></i>Orbit is editing…</div>`;
  chat.appendChild(panel);
  const reopen = document.createElement('button'); reopen.className = 'art-reopen'; reopen.id = 'artReopen'; reopen.innerHTML = `${I.doc}<span></span>`; chat.appendChild(reopen);

  let art = null; let slideIx = 0; let saveT = null; let pendingSel = null;
  const toast = (t) => { const el = document.getElementById('toast'); if (!el) return; el.textContent = t; el.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 2800); };
  const setState = (t) => { $('#artState').textContent = t; };

  // ---------- html (contenteditable) → markdown ----------
  function inlineMd(node) {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { out += n.nodeValue.replace(/\u00a0/g, ' '); continue; }
      if (n.nodeType !== 1) continue;
      const t = n.tagName; const inner = inlineMd(n);
      if (t === 'BR') out += '\n';
      else if ((t === 'STRONG' || t === 'B') && inner.trim()) out += `**${inner}**`;
      else if ((t === 'EM' || t === 'I') && inner.trim()) out += `*${inner}*`;
      else if (t === 'CODE') out += '`' + n.textContent + '`';
      else if (t === 'DEL' || t === 'S') out += `~~${inner}~~`;
      else if (t === 'A') out += /^https?:/.test(n.getAttribute('href') || '') && inner !== n.getAttribute('href') ? `[${inner}](${n.getAttribute('href')})` : inner;
      else out += inner;
    }
    return out;
  }
  function blockMd(el, depth = 0) {
    const out = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (n.nodeValue.trim()) out.push(n.nodeValue.trim()); continue; }
      if (n.nodeType !== 1) continue;
      const t = n.tagName;
      if (/^H[1-6]$/.test(t)) out.push('#'.repeat(Math.max(1, Math.min(4, +t[1]))) + ' ' + inlineMd(n).trim());
      else if (t === 'UL' || t === 'OL') {
        const lines = []; let k = 1;
        for (const li of n.children) {
          if (li.tagName !== 'LI') continue;
          const sub = [...li.children].filter(c => c.tagName === 'UL' || c.tagName === 'OL');
          const clone = li.cloneNode(true); clone.querySelectorAll('ul,ol').forEach(x => x.remove());
          lines.push(`${'  '.repeat(depth)}${t === 'OL' ? (k++) + '.' : '-'} ${inlineMd(clone).trim()}`);
          for (const s of sub) lines.push(blockMd({ childNodes: [s] }, depth + 1));
        }
        out.push(lines.join('\n'));
      } else if (t === 'PRE') out.push('```\n' + n.textContent.replace(/\n$/, '') + '\n```');
      else if (t === 'BLOCKQUOTE') out.push(inlineMd(n).trim().split('\n').map(l => '> ' + l).join('\n'));
      else if (t === 'HR') out.push('---');
      else if (t === 'TABLE') {
        const rows = [...n.querySelectorAll('tr')].map(r => [...r.children].map(c => inlineMd(c).trim().replace(/\|/g, '\\|')));
        if (rows.length) out.push([`| ${rows[0].join(' | ')} |`, `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(r => `| ${r.join(' | ')} |`)].join('\n'));
      } else if (t === 'DIV' && [...n.children].some(c => /^(P|H\d|UL|OL|PRE|TABLE|BLOCKQUOTE|DIV)$/.test(c.tagName))) out.push(blockMd(n, depth));
      else { const s = inlineMd(n).trim(); if (s) out.push(s); }
    }
    return out.filter(x => x !== '').join(depth ? '\n' : '\n\n');
  }
  window.OrbitHtmlToMd = (el) => blockMd(el);

  // ---------- open / render ----------
  function open(a, { quiet } = {}) {
    art = a; slideIx = Math.min(slideIx, a.kind === 'slides' ? a.content.slides.length - 1 : 0); if (!quiet) slideIx = 0;
    document.body.classList.add('art-open'); reopen.classList.remove('show');
    $('#artKind').innerHTML = I[a.kind] || I.doc; $('#artKind').className = 'art-kind k-' + a.kind;
    $('#artTitle').textContent = a.title; $('#artTitle').contentEditable = a.kind === 'pdf' ? 'false' : 'true';
    setState(a.kind === 'slides' ? `${a.content.slides.length} slides` : a.kind === 'pdf' ? 'PDF' : 'Document');
    paintExport(); render();
  }
  function close() { document.body.classList.remove('art-open'); hideAsk(); if (art) { reopen.querySelector('span').textContent = art.title; reopen.classList.add('show'); } }
  async function paintExport() {
    const ex = $('#artExp');
    const fmts = art.kind === 'pdf' ? ['pdf'] : ['pptx', 'pdf', 'docx'];
    ex.innerHTML = fmts.map(f => `<button class="art-fmt" data-f="${f}" title="Export as ${f.toUpperCase()}">${I.down}${f.toUpperCase()}</button>`).join('');
    if (fmts.includes('pptx')) { const t = await api.artifacts.template(); const b = ex.querySelector('[data-f="pptx"]'); if (b && t && t.name) { b.title = `Export as PPTX using your template ${t.name}`; b.classList.add('tpl'); } }
  }
  function render() {
    const body = $('#artBody'); body.className = 'art-body k-' + art.kind; body.scrollTop = 0;
    if (art.kind === 'doc') { body.innerHTML = `<article class="art-doc" contenteditable="true" spellcheck="true">${md(art.content || '')}</article>`; body.firstChild.addEventListener('input', () => queueSave()); }
    else if (art.kind === 'slides') renderSlides();
    else renderPdf();
  }
  const slideHtml = (s, i, spec, edit) => {
    const ce = edit ? ' contenteditable="true"' : '';
    const li = (arr, f) => (arr || []).map((b, j) => `<li data-f="${f}" data-j="${j}"${ce}>${esc(b)}</li>`).join('');
    const dark = s.layout === 'title' || s.layout === 'section';
    let inner = '';
    if (dark) inner = `<i class="sl-ring"></i><h1 data-f="title"${ce}>${esc(s.title || spec.title)}</h1>${s.subtitle || (i === 0 && spec.subtitle) || edit ? `<p class="sl-sub" data-f="subtitle"${ce}>${esc(s.subtitle || (i === 0 ? spec.subtitle : '') || '')}</p>` : ''}`;
    else {
      inner = `<h2 data-f="title"${ce}>${esc(s.title || '')}</h2><i class="sl-bar"></i>${s.subtitle ? `<p class="sl-sub2" data-f="subtitle"${ce}>${esc(s.subtitle)}</p>` : ''}`;
      if (s.layout === 'quote') inner += `<blockquote data-f="quote"${ce}>${esc(s.quote || '')}</blockquote>${s.by ? `<cite data-f="by"${ce}>${esc(s.by)}</cite>` : ''}`;
      else if (s.layout === 'two') inner += `<div class="sl-two"><div>${s.leftTitle ? `<h3 data-f="leftTitle"${ce}>${esc(s.leftTitle)}</h3>` : ''}<ul>${li(s.left, 'left')}</ul></div><div>${s.rightTitle ? `<h3 data-f="rightTitle"${ce}>${esc(s.rightTitle)}</h3>` : ''}<ul>${li(s.right, 'right')}</ul></div></div>`;
      else inner += `<ul>${li(s.bullets, 'bullets')}</ul>`;
      inner += `<span class="sl-n">${i + 1}</span>`;
    }
    return `<div class="slide${dark ? ' dark' : ''}">${inner}</div>`;
  };
  function renderSlides() {
    const body = $('#artBody'); const spec = art.content;
    body.innerHTML = `<div class="art-strip" id="artStrip">${spec.slides.map((s, i) => `<button class="art-thumb${i === slideIx ? ' on' : ''}" data-i="${i}"><span class="tn">${i + 1}</span><div class="thumb-scale">${slideHtml(s, i, spec, false)}</div></button>`).join('')}</div>
      <div class="art-stage"><div class="stage-fit" id="artStage">${slideHtml(spec.slides[slideIx], slideIx, spec, true)}</div>${spec.slides[slideIx].notes ? `<div class="art-notes"><b>Notes</b> ${esc(spec.slides[slideIx].notes)}</div>` : ''}</div>`;
    body.querySelectorAll('.art-thumb').forEach(b => b.onclick = () => { slideIx = +b.dataset.i; renderSlides(); });
    const stage = $('#artStage');
    stage.addEventListener('input', (e) => {
      const el = e.target.closest('[data-f]'); if (!el) return; const s = spec.slides[slideIx]; const f = el.dataset.f;
      if (el.dataset.j != null) { s[f][+el.dataset.j] = el.innerText.trim(); } else s[f] = el.innerText.trim();
      const th = body.querySelector(`.art-thumb[data-i="${slideIx}"] .thumb-scale`); if (th) th.innerHTML = slideHtml(s, slideIx, spec, false);
      queueSave();
    });
    stage.addEventListener('keydown', (e) => {
      const el = e.target.closest('li[data-f]'); if (!el || e.key !== 'Enter') return;
      e.preventDefault(); const s = spec.slides[slideIx]; const f = el.dataset.f; s[f].splice(+el.dataset.j + 1, 0, ''); renderSlides();
      const n = $(`#artStage li[data-f="${f}"][data-j="${+el.dataset.j + 1}"]`); if (n) n.focus(); queueSave();
    });
    fitStage();
  }
  function fitStage() {
    const st = $('#artStage'); if (!st) return; const w = st.parentElement.clientWidth - 40;
    st.style.setProperty('--k', String(Math.max(0.2, w / 960)));
  }
  let pdfLib = null;
  function loadPdfLib() {
    if (pdfLib) return pdfLib;
    pdfLib = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/pdfjs/pdf.min.js'; s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; res(window.pdfjsLib); }; s.onerror = () => rej(new Error('PDF viewer failed to load')); document.head.appendChild(s); });
    return pdfLib;
  }
  async function renderPdf() {
    const body = $('#artBody'); body.innerHTML = '<div class="art-pdf" id="artPdf"><div class="art-loading">Opening the PDF…</div></div>';
    try {
      const lib = await loadPdfLib(); const data = await api.artifacts.pdfData(art.id); if (!data || data.error) throw new Error((data && data.error) || 'No PDF data');
      const doc = await lib.getDocument({ data }).promise; const wrap = $('#artPdf'); wrap.innerHTML = '';
      setState(`PDF · ${doc.numPages} page${doc.numPages > 1 ? 's' : ''}`);
      const width = Math.max(320, wrap.clientWidth - 48);
      for (let p = 1; p <= Math.min(doc.numPages, 200); p++) {
        const page = await doc.getPage(p); const v0 = page.getViewport({ scale: 1 }); const scale = width / v0.width; const dpr = window.devicePixelRatio || 1;
        const vp = page.getViewport({ scale: scale * dpr }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.width = width + 'px'; c.className = 'art-page';
        wrap.appendChild(c); await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      }
    } catch (e) { $('#artPdf').innerHTML = `<div class="art-loading">Couldn't show this PDF: ${esc(e.message)}</div>`; }
  }

  // ---------- saving the user's edits ----------
  function queueSave() {
    setState('Editing…'); clearTimeout(saveT);
    saveT = setTimeout(async () => {
      if (!art) return;
      if (art.kind === 'doc') art.content = blockMd($('#artBody .art-doc'));
      const r = await api.artifacts.save(art.id, art.content); if (r && !r.error) { art.version = r.version; setState('Saved'); }
    }, 500);
  }
  $('#artTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
  $('#artTitle').addEventListener('blur', async () => { const t = $('#artTitle').textContent.trim(); if (art && t && t !== art.title) { art.title = t; await api.artifacts.save(art.id, art.content, t); reopen.querySelector('span').textContent = t; } });
  $('#artClose').onclick = () => close();
  reopen.onclick = async () => { const a = art || await api.artifacts.current(); if (a && !a.error) open(a, { quiet: true }); };
  $('#artExp').onclick = async (e) => {
    const b = e.target.closest('.art-fmt'); if (!b || !art) return;
    clearTimeout(saveT); if (art.kind === 'doc') { art.content = blockMd($('#artBody .art-doc')); await api.artifacts.save(art.id, art.content); } else if (art.kind === 'slides') await api.artifacts.save(art.id, art.content);
    b.classList.add('busy'); const r = await api.artifacts.export(art.id, b.dataset.f); b.classList.remove('busy');
    if (!r || r.error) { toast(`Export failed: ${(r && r.error) || 'unknown error'}`); return; }
    showSaved(r);
  };
  function showSaved(r) {
    let bar = $('#artSaved'); if (!bar) { bar = document.createElement('div'); bar.id = 'artSaved'; bar.className = 'art-saved'; panel.appendChild(bar); }
    bar.innerHTML = `<span>Saved <b>${esc(r.name)}</b>${r.template ? ` · template ${esc(r.template)}` : ''}</span><button class="ghost sm" data-a="open">${I.open}Open</button><button class="ghost sm" data-a="show">Show in folder</button><button class="art-x" data-a="x">${I.x}</button>`;
    bar.classList.add('show');
    bar.onclick = (e) => { const a = (e.target.closest('[data-a]') || {}).dataset?.a; if (a === 'open') api.files.open(r.path); if (a === 'show') api.files.reveal(r.path); if (a) bar.classList.remove('show'); };
    clearTimeout(showSaved._t); showSaved._t = setTimeout(() => bar.classList.remove('show'), 9000);
  }

  // ---------- highlight → ask Orbit ----------
  const ask = $('#artAsk');
  function hideAsk() { ask.classList.remove('show', 'typing'); pendingSel = null; }
  document.addEventListener('mouseup', (e) => {
    if (!art || art.kind === 'pdf' || ask.contains(e.target)) return;
    setTimeout(() => {
      const sel = getSelection(); const text = sel && sel.toString();
      if (!text || !text.trim() || !sel.rangeCount || !$('#artBody').contains(sel.anchorNode)) { if (!ask.classList.contains('typing')) hideAsk(); return; }
      const r = sel.getRangeAt(0).getBoundingClientRect(); const p = panel.getBoundingClientRect();
      pendingSel = { text, slide: slideIx };
      ask.style.left = Math.max(12, Math.min(p.width - 300, r.left - p.left + r.width / 2 - 110)) + 'px';
      ask.style.top = Math.max(60, r.top - p.top - 46) + 'px';
      ask.classList.add('show'); ask.classList.remove('typing');
    }, 0);
  });
  $('#artAskBtn').onmousedown = (e) => e.preventDefault();
  $('#artAskBtn').onclick = () => { ask.classList.add('typing'); setTimeout(() => $('#artAskIn').focus(), 20); };
  $('#artAskIn').addEventListener('keydown', (e) => { if (e.key === 'Escape') hideAsk(); });
  $('#artAskForm').onsubmit = async (e) => {
    e.preventDefault(); const ins = $('#artAskIn').value.trim(); if (!ins || !pendingSel || !art) return;
    clearTimeout(saveT); if (art.kind === 'doc') { art.content = blockMd($('#artBody .art-doc')); } await api.artifacts.save(art.id, art.content);
    const sel = pendingSel.text; $('#artAskIn').value = ''; hideAsk(); getSelection().removeAllRanges();
    panel.classList.add('editing'); await api.artifacts.ask(art.id, sel, ins);
  };

  // ---------- Orbit's changes ----------
  // Highlight Orbit's replacement, even when it spans bold text or several elements.
  function flash(text) {
    const plainText = String(text || '').replace(/\*\*|`|~~/g, '').replace(/^#+\s*|^\s*[-*]\s+|^\s*\d+[.)]\s+/gm, '').replace(/(^|\s)\*(\S)/g, '$1$2').replace(/\s+/g, ' ').trim(); if (!plainText) return;
    const needle = plainText.slice(0, 160);
    const nodes = []; const walker = document.createTreeWalker($('#artBody'), NodeFilter.SHOW_TEXT); let n; let all = '';
    while ((n = walker.nextNode())) { nodes.push({ n, at: all.length }); all += n.nodeValue; }
    const find = (q) => { const m = new RegExp(q.split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).exec(all); return m ? [m.index, m[0].length] : [-1, 0]; };
    let [i, len] = find(needle);
    if (i < 0) [i, len] = find(needle.split(' ').slice(0, 6).join(' '));
    if (i < 0) return;
    const marks = [];
    for (const { n: t, at } of nodes) {
      const end = at + t.nodeValue.length; if (end <= i || at >= i + len) continue;
      const s0 = Math.max(0, i - at); const e0 = Math.min(t.nodeValue.length, i + len - at); if (e0 <= s0) continue;
      const r = document.createRange(); r.setStart(t, s0); r.setEnd(t, e0); const m = document.createElement('mark'); m.className = 'art-flash';
      try { r.surroundContents(m); marks.push(m); } catch {}
    }
    if (marks[0]) marks[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => marks.forEach(m => m.parentNode && m.replaceWith(...m.childNodes)), 2600);
  }
  api.on('agent:event', (e) => {
    if (e.type === 'assistant_end' || e.type === 'error' || e.type === 'lane_done') panel.classList.remove('editing');
    if (e.type !== 'artifact') return;
    if (e.op === 'open') {
      open(e.artifact);
      if (!chat.classList.contains('active') && window.orbitShow && !document.querySelector('#view-workspace.active')) window.orbitShow('chat');
      else if (!chat.classList.contains('active')) toast(`Opened "${e.artifact.title}" next to the chat.`);
    }
    if (e.op === 'edit') {
      panel.classList.remove('editing');
      if (!art || art.id !== e.artifact.id) { open(e.artifact); return; }
      art = e.artifact; setState('Edited by Orbit'); $('#artTitle').textContent = art.title;
      if (art.kind === 'slides' && e.applied && e.applied.slide) slideIx = e.applied.slide - 1;
      render(); if (e.applied && e.applied.text) setTimeout(() => flash(e.applied.text), 30);
    }
  });

  // ---------- resize ----------
  const res = panel.querySelector('.art-resize');
  res.addEventListener('pointerdown', (e) => {
    res.setPointerCapture(e.pointerId); const sx = e.clientX; const sw = panel.offsetWidth;
    const mv = (ev) => { const w = Math.max(380, Math.min(chat.clientWidth - 360, sw + (sx - ev.clientX))); document.body.style.setProperty('--art-w', w + 'px'); fitStage(); };
    const up = () => { res.removeEventListener('pointermove', mv); res.removeEventListener('pointerup', up); try { localStorage.setItem('orbit.artW', getComputedStyle(document.body).getPropertyValue('--art-w')); } catch {} };
    res.addEventListener('pointermove', mv); res.addEventListener('pointerup', up);
  });
  try { const w = localStorage.getItem('orbit.artW'); if (w) document.body.style.setProperty('--art-w', w); } catch {}
  window.addEventListener('resize', fitStage);
  api.artifacts.current().then(a => { if (a && !a.error) { art = a; reopen.querySelector('span').textContent = a.title; reopen.classList.add('show'); } });
  window.OrbitArtifacts = { open, close, get current() { return art; } };
})();
