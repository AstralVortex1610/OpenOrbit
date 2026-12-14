// Orbit — renderer: chat, tasks, memory, settings, voice.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const api = window.orbit;
  const md = window.renderMarkdown;

  const ICONS = {
    check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 3l7.5 3v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6z"/><path d="M9 12l2 2 4-4"/></svg>',
    ask: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 12.5h10L18 7M9 7V4.5h6V7"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/></svg>',
    repeat: '<svg viewBox="0 0 24 24"><path d="M17 3.5l3 3-3 3M20 6.5H8a4 4 0 0 0-4 4v1M7 20.5l-3-3 3-3M4 17.5h12a4 4 0 0 0 4-4v-1"/></svg>',
  };
  const avatar = () => '<div class="avatar"><img src="mark.png" alt="" /></div>';
  // The assistant's name (Settings → You). The app itself stays "Orbit" (installer, About, updates).
  const N = () => window.OrbitAssistantName || 'Orbit';
  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let settings = {};
  let busy = false;
  let turn = null;           // current assistant message element for this run
  const segs = new Map();    // msgId -> { el, text }
  const steps = new Map();   // tool id -> step element
  let attachments = [];
  // Which conversation the chat screen shows: 'main', or a project id.
  let scope = 'main';
  const busyMap = { main: false };
  const pendingCards = new Map(); // approval/question id -> { scope, e } so they survive switching chats

  // ---------- helpers ----------
  function toast(text) {
    const t = $('#toast'); t.textContent = text; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2400);
  }
  // Orbiter is waiting on an answer while the user looks elsewhere: say so, with a way there.
  function orbAsk(e) {
    let b = $('#orbAsk');
    if (!b) { b = document.createElement('div'); b.id = 'orbAsk'; document.body.appendChild(b); }
    b.innerHTML = `<span class="oa-dot"></span><span class="oa-t"><b>${escapeHtml(e.name || 'Orbiter')} is asking you</b><span>${escapeHtml(String(e.text || '').slice(0, 140))}</span></span><button class="primary sm" data-go>Answer</button><button class="ghost sm" data-x>×</button>`;
    b.classList.add('show');
    b.querySelector('[data-x]').onclick = () => b.classList.remove('show');
    b.querySelector('[data-go]').onclick = () => { b.classList.remove('show'); api.openOrbiter(e.session); };
  }
  function scrollDown(force) {
    const sc = $('#scroller');
    const near = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 220;
    if (force || near) sc.scrollTop = sc.scrollHeight;
  }
  function hideWelcome() { $('#welcome').classList.add('gone'); $('.proj-empty')?.remove(); }
  function greeting() {
    const h = new Date().getHours();
    const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    $('#greeting').textContent = settings.userName ? `${part}, ${settings.userName}.` : `${part}.`;
  }
  function assistantName(s) { return String((s && s.assistantName) || '').replace(/\s+/g, ' ').trim().slice(0, 24).trim() || 'Orbit'; }
  function applyName(n) {
    window.OrbitAssistantName = n;
    $$('.aname').forEach(e => { if (e.textContent !== n) e.textContent = n; });
    $$('[data-name-ph]').forEach(e => (e.placeholder = e.dataset.namePh.split('{name}').join(n)));
    $$('[data-name-title]').forEach(e => (e.title = e.dataset.nameTitle.split('{name}').join(n)));
    $$('[data-name-text]').forEach(e => (e.textContent = e.dataset.nameText.split('{name}').join(n)));
    $('#input').placeholder = scope === 'main' ? `Message ${n}…` : `Message ${n} about ${$('#scopeName').textContent || 'this project'}…`;
    document.title = n;
    if (busy) $('#tbStatus').innerHTML = `<span class="dot"></span>${escapeHtml(n)} is working`;
  }
  // Classic is the plain chat; Companion adds the talking avatar beside it (renderer/companion.js).
  function applyInterface(style) { if (window.OrbitCompanion) OrbitCompanion.setEnabled(style === 'companion'); }
  function applyTheme(t) {
    document.documentElement.dataset.theme = t || 'dark';
    $$('#themePick .sw').forEach(b => b.classList.toggle('active', b.dataset.theme === (t || 'dark')));
  }
  function setBusy(b) {
    busy = b;
    document.body.classList.toggle('busy', b);
    $('#tbStatus').innerHTML = b ? `<span class="dot"></span>${escapeHtml(N())} is working` : '';
    if (!b && turn) { $('.thinking', turn)?.remove(); turn = null; }
  }

  // ---------- message rendering ----------
  function addUser(text, images, via, id) {
    hideWelcome();
    const el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = `<div>${images && images.length ? `<div class="imgs">${images.map(u => `<img src="${u}">`).join('')}</div>` : ''}${text ? `<div class="bubble">${escapeHtml(text)}</div>` : ''}${via ? `<div class="via">${via === 'voice' ? 'said on a live call' : `from your phone · ${via}`}</div>` : ''}${id && text ? '<div class="u-tools"><button class="u-edit" title="Edit and resend"><svg viewBox="0 0 16 16"><path d="M3 13h3l7-7-3-3-7 7z"/></svg>Edit</button></div>' : ''}</div>`;
    const eb = el.querySelector('.u-edit'); if (eb) eb.onclick = () => editUser(el, text, id);
    $('#messages').appendChild(el);
    scrollDown(true);
  }
  // Edit an earlier message: everything after it is replaced by the new answer.
  function editUser(el, text, id) {
    if (el.classList.contains('editing')) return;
    el.classList.add('editing');
    const box = document.createElement('div'); box.className = 'u-editbox';
    box.innerHTML = `<textarea rows="3"></textarea><div class="u-editbar"><span>${N()} redoes its answer from here.</span><button class="ghost sm" data-x>Cancel</button><button class="primary sm" data-ok>Save and send</button></div>`;
    const ta = box.querySelector('textarea'); ta.value = text;
    const bubble = el.querySelector('.bubble'); bubble.after(box); bubble.hidden = true;
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
    const close = () => { box.remove(); bubble.hidden = false; el.classList.remove('editing'); };
    box.querySelector('[data-x]').onclick = close;
    const ok = async () => {
      const v = ta.value.trim(); if (!v) return; if (v === text) return close();
      box.querySelector('[data-ok]').disabled = true;
      const r = await api.editMessage(scope, id, v);
      if (!r || !r.ok) { toast((r && r.error) || "Couldn't edit that message."); close(); }
    };
    box.querySelector('[data-ok]').onclick = ok;
    ta.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); ok(); } else if (ev.key === 'Escape') close(); };
  }
  // A longer answer shown in the chat: collapsed to its headline, expands in place.
  function reportCard(r) {
    const el = document.createElement('div');
    el.className = 'report-card';
    el.innerHTML = `<button class="rc-head"><span class="rc-ic"><svg viewBox="0 0 16 16"><path d="M4 2.5h8v11H4zM6 6h4M6 8.5h4M6 11h2"/></svg></span><span class="rc-t"><b>${escapeHtml(r.title || 'Report')}</b>${r.summary ? `<span>${escapeHtml(r.summary)}</span>` : ''}</span><span class="rc-chev"><svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg></span></button><div class="rc-body"><div class="rc-in"><div class="md"></div><div class="rc-actions"><button class="ghost sm" data-copy>Copy</button></div></div></div>`;
    const mdEl = el.querySelector('.rc-body .md'); mdEl.innerHTML = md(r.markdown || ''); wireCode(mdEl);
    el.querySelector('.rc-head').onclick = () => { el.classList.toggle('open'); };
    el.querySelector('[data-copy]').onclick = () => { navigator.clipboard.writeText(r.markdown || ''); toast('Copied'); };
    return el;
  }
  const reportFromText = (t) => { const m = String(t || '').match(/<!--orbit-report ([\s\S]*?)-->/); if (!m) return null; try { return JSON.parse(m[1]); } catch { return null; } };
  function newTurn(tag) {
    hideWelcome();
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.innerHTML = `${avatar()}<div class="body"><div class="who aname">${escapeHtml(N())}</div>${tag ? `<div class="proactive-tag">${ICONS.bell.replace('<svg', '<svg style="width:12px;height:12px"')}${escapeHtml(tag)}</div>` : ''}<div class="thinking"><i></i><i></i><i></i></div></div>`;
    $('#messages').appendChild(el);
    scrollDown(true);
    return el;
  }
  function ensureTurn() { if (!turn) turn = newTurn(); return turn; }
  function body() { return $('.body', ensureTurn()); }
  function placeBeforeThinking(node) {
    const b = body(); const th = $('.thinking', b);
    th ? b.insertBefore(node, th) : b.appendChild(node);
  }
  function addAssistantStatic(text, tag) {
    const el = newTurn(tag);
    $('.thinking', el).remove();
    const d = document.createElement('div'); d.className = 'md'; d.innerHTML = md(text);
    $('.body', el).appendChild(d);
    wireCode(d); addListen(d, text);
  }
  // A file Orbit made (PDF, PPTX, DOCX…): a card with Open / Show in folder / Save as.
  function fileCard(f) {
    const el = document.createElement('div');
    el.className = 'file-card fmt-' + f.format;
    const kb = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB';
    el.innerHTML = `<div class="fc-icon"><span>${escapeHtml(String(f.format).toUpperCase())}</span></div><div class="fc-main"><div class="fc-name" title="${escapeHtml(f.path)}">${escapeHtml(f.name)}</div><div class="fc-meta">${escapeHtml(f.title || '')}${f.title ? ' · ' : ''}${kb}</div><div class="fc-actions"><button class="primary sm" data-a="open">Open</button><button class="ghost sm" data-a="reveal">Show in folder</button><button class="ghost sm" data-a="save">Save as…</button></div></div>`;
    el.querySelector('[data-a=open]').onclick = async () => { const r = await api.files.open(f.path); if (r) toast(r === 'File not found' ? 'That file was moved or deleted.' : String(r)); };
    el.querySelector('[data-a=reveal]').onclick = async () => { if (!(await api.files.reveal(f.path))) toast('That file was moved or deleted.'); };
    el.querySelector('[data-a=save]').onclick = async () => { const r = await api.files.saveAs(f.path); if (r.ok) toast('Saved a copy'); else if (r.error) toast(r.error); };
    return el;
  }
  const fileFromText = (t) => { const m = String(t || '').match(/<!--orbit-file ([\s\S]*?)-->/); if (!m) return null; try { return JSON.parse(m[1]); } catch { return null; } };
  function addListen(mdEl, text) {
    if (!mdEl || !text || mdEl.querySelector('.listen')) return;
    const b = document.createElement('button');
    b.className = 'listen'; b.title = `Listen in ${N()}'s voice`;
    b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>';
    b.onclick = async () => {
      if (b.classList.contains('on')) { OrbitVoice.stopSay(); b.classList.remove('on'); return; }
      document.querySelectorAll('.listen.on').forEach(x => x.classList.remove('on'));
      b.classList.add('on', 'loading');
      if (!OrbitVoice.ready) toast(`Loading ${N()}'s voice…`);
      await speak(text); b.classList.remove('loading');
      const t = setInterval(() => { if (!OrbitVoice.speaking && !b.classList.contains('loading')) { setTimeout(() => { if (!OrbitVoice.speaking) { b.classList.remove('on'); clearInterval(t); } }, 900); } }, 500);
    };
    mdEl.appendChild(b);
  }
  function wireCode(root) {
    $$('.copy', root).forEach(btn => btn.onclick = () => {
      navigator.clipboard.writeText(btn.closest('.code').querySelector('code').innerText);
      btn.textContent = 'Copied'; setTimeout(() => (btn.textContent = 'Copy'), 1200);
    });
  }
  let rafPending = new Set();
  function renderSeg(id) {
    if (rafPending.has(id)) return;
    rafPending.add(id);
    requestAnimationFrame(() => {
      rafPending.delete(id);
      const s = segs.get(id); if (!s || s.done) return; // a late frame must not bring the cursor back after the reply ended
      s.el.innerHTML = md(s.text); s.el.classList.add('cursor');
      scrollDown();
    });
  }
  function currentActivity() {
    const b = body();
    const kids = [...b.children].filter(c => !c.classList.contains('thinking'));
    const last = kids[kids.length - 1];
    if (last && last.classList.contains('activity')) return last;
    const a = document.createElement('div'); a.className = 'activity';
    placeBeforeThinking(a);
    return a;
  }

  // ---------- agent events ----------
  // Lanes: side answers and background tasks each render in their own turn, alongside the main one.
  const laneTurns = new Map();
  const workers = new Map();
  function renderTray() {
    const tray = $('#workerTray');
    const live = [...workers.values()].filter(w => w.state === 'running' || w.state === 'queued');
    tray.innerHTML = live.map(w => `<span class="wchip ${w.state}" title="${escapeHtml(w.step || '')}"><span class="spin"></span><b>${escapeHtml(w.label)}</b><span class="wstep">${escapeHtml(w.state === 'queued' ? 'queued' : (w.step || 'starting'))}</span><button data-stop="${w.id}" title="Stop">×</button></span>`).join('');
    $$('[data-stop]', tray).forEach(b => b.onclick = () => api.stopLane(b.dataset.stop));
    tray.classList.toggle('on', live.length > 0);
  }
  const GLOBAL = new Set(['tasks_changed', 'memory_changed', 'speak', 'panels_changed', 'projects_changed', 'updates_changed']);
  api.on('agent:event', (e) => {
    if (e.type === 'computer_log' || e.type === 'sandbox_state') { window.__sbEvent && window.__sbEvent(e); return; }
    // v14-A start: a toast for every switch to a backup model (main chat, projects, background tasks,
    // panels and Orbiter), shown once per pair of models a minute so a long task doesn't repeat it.
    if (e.type === 'model_switch') {
      const who = e.orbiter ? 'Orbiter' : e.project ? 'This project' : N();
      const k = `${who}|${e.from}>${e.model}>${e.reason || ''}`; const seen = window.__mswitch || (window.__mswitch = new Map());
      if (e.reason !== 'picked' && Date.now() - (seen.get(k) || 0) < 60000) return; seen.set(k, Date.now());
      toast(e.reason === 'picked' ? `Now using ${e.model}. The task carries on from where it was.` : e.reason === 'cooldown' ? `${e.from} hit a limit a few minutes ago, so ${who} is using ${e.model} for now.` : `${e.from} isn't answering right now, so ${who} switched to ${e.model}.`);
      return;
    }
    // v14-A end
    if (e.type === 'models_changed') { paintModelChip(); return; }
    if (e.type === 'thread_reset') { if (e.scope === scope) openScope(scope); return; }
    if (e.type === 'orbiter_answered') { $('#orbAsk')?.classList.remove('show'); return; }
    if (e.type === 'orbiter_needs_you') { const pf = document.getElementById('projOrbiter'); const inOrb = document.querySelector('#view-orbiter.active') || (e.project && scope === e.project && pf && pf.offsetParent && document.querySelector('#view-chat.active')); if (!inOrb) orbAsk(e); return; }
    if (e.type === 'stream_reset') { const sg = segs.get(e.id); if (sg) { sg.el.remove(); segs.delete(e.id); } return; }
    if (e.type === 'approval' || e.type === 'question') pendingCards.set(e.id, { scope: e.project || 'main', e });
    if (e.type === 'approval_done' || e.type === 'question_done') pendingCards.delete(e.id);
    if (GLOBAL.has(e.type)) { window.dispatchEvent(new CustomEvent('orbit-hub', { detail: e })); if (!['panels_changed', 'projects_changed', 'updates_changed'].includes(e.type)) handleEvent(e); return; }
    if (e.project) {
      if (e.type === 'busy') { busyMap[e.project] = e.busy; window.dispatchEvent(new CustomEvent('orbit-hub', { detail: { type: 'projects_changed' } })); }
      if (scope === e.project) handleEvent(e);
      else if (e.type === 'approval' || e.type === 'question') toast('A project needs your answer. Open it from Projects.');
      return;
    }
    if (e.type === 'busy') busyMap.main = e.busy;
    if (scope !== 'main') {
      if (e.type === 'worker') { workers.set(e.id, { ...(workers.get(e.id) || {}), ...e }); if (['done', 'failed', 'stopped'].includes(e.state)) workers.delete(e.id); renderTray(); }
      if (e.type === 'approval' || e.type === 'question') toast(`${N()} needs your answer in Chat.`);
      return;
    }
    const lane = e.lane && e.lane !== 'main' ? e.lane : null;
    if (!lane) return handleEvent(e);
    const saved = turn;
    turn = laneTurns.get(lane) || null;
    if (e.type === 'worker') {
      workers.set(e.id, { ...(workers.get(e.id) || {}), ...e });
      if (e.state === 'running' && !turn) turn = newTurn(`${e.via === 'voice' ? 'From your call' : 'Background'} · ${e.label}`);
      if (['done', 'failed', 'stopped'].includes(e.state)) { if (turn) $('.thinking', turn)?.remove(); laneTurns.delete(lane); turn = saved; if (e.state !== 'stopped') setTimeout(() => { workers.delete(e.id); renderTray(); }, 400); else workers.delete(e.id); renderTray(); return; }
      renderTray();
    } else if (e.type === 'user_message') {
      addUser(e.text, e.images, e.via, e.side ? null : e.id); turn = newTurn(e.worker ? `${e.via === 'voice' ? 'From your call' : 'Background'} · ${e.worker}` : (e.side ? 'Quick reply · your task keeps running' : ''));
    } else if (e.type === 'lane_done') {
      if (turn) $('.thinking', turn)?.remove(); laneTurns.delete(lane); turn = saved; return;
    } else handleEvent(e);
    laneTurns.set(lane, turn);
    turn = saved;
  });
  function handleEvent(e) {
    switch (e.type) {
      case 'busy': setBusy(e.busy); break;
      case 'user_message': addUser(e.text, e.images, e.via, e.id); turn = newTurn(); break;
      case 'proactive_start': turn = newTurn(e.task.name); break;
      case 'proactive_quiet': if (turn) { turn.remove(); turn = null; } break;
      case 'assistant_start': {
        const d = document.createElement('div'); d.className = 'md';
        placeBeforeThinking(d);
        segs.set(e.id, { el: d, text: '' });
        break;
      }
      case 'delta': { const s = segs.get(e.id); if (s) { s.text += e.text; renderSeg(e.id); } break; }
      case 'assistant_end': {
        let s = segs.get(e.id);
        if (!s) { const d = document.createElement('div'); d.className = 'md'; placeBeforeThinking(d); s = { el: d, text: '' }; segs.set(e.id, s); }
        s.text = e.text; s.el.innerHTML = md(e.text); s.el.classList.remove('cursor'); wireCode(s.el); if (!e.interim) s.done = true;
        if (!e.interim) { addListen(s.el, e.text); if (window.OrbitCompanion) OrbitCompanion.react(e.text); }
        if (!e.interim) $('.thinking', turn || document.createElement('div'))?.remove();
        scrollDown();
        break;
      }
      case 'assistant_full': {
        if (turn) { $('.thinking', turn)?.remove(); const d = document.createElement('div'); d.className = 'md'; d.innerHTML = md(e.text); $('.body', turn).appendChild(d); wireCode(d); addListen(d, e.text); }
        if (window.OrbitCompanion) OrbitCompanion.react(e.text);
        else addAssistantStatic(e.text, e.proactive);
        scrollDown(true);
        break;
      }
      case 'tool_start': {
        const act = currentActivity();
        const st = document.createElement('div');
        st.className = 'step';
        st.innerHTML = `<span class="ico"><span class="spin"></span></span><span class="lbl">${escapeHtml(e.label)}</span>`;
        const det = document.createElement('div'); det.className = 'step-detail';
        det.textContent = JSON.stringify(e.args, null, 2);
        st.onclick = () => st.classList.toggle('open');
        act.appendChild(st); act.appendChild(det);
        steps.set(e.id, { st, det });
        scrollDown();
        break;
      }
      case 'tool_end': {
        const s = steps.get(e.id); if (!s) break;
        s.st.classList.add(e.ok ? 'ok' : 'err');
        $('.ico', s.st).innerHTML = e.ok ? ICONS.check : ICONS.x;
        s.det.textContent += '\n\n→ ' + e.preview;
        if (e.image) { const img = document.createElement('img'); img.className = 'step-shot'; img.src = e.image; s.det.after(img); }
        if (e.file) { placeBeforeThinking(fileCard(e.file)); scrollDown(true); }
        if (e.report) { placeBeforeThinking(reportCard(e.report)); scrollDown(true); }
        if (e.card && window.OrbitStudy) { placeBeforeThinking(window.OrbitStudy.card(e.card)); scrollDown(true); } // v14-C
        if (e.checkpoint && window.OrbitCheckpoints) OrbitCheckpoints.chip(s.st, e.checkpoint); // v14-E
        break;
      }
      case 'approval': {
        const c = document.createElement('div');
        c.className = 'card-inline'; c.id = 'p-' + e.id;
        c.innerHTML = `<div class="ci-title">${ICONS.shield}${escapeHtml(e.title)}</div><pre>${escapeHtml(e.detail)}</pre>
          <div class="ci-actions"><button class="primary sm" data-a="1">Approve</button><button class="ghost" data-a="0">Don't</button></div>`;
        $$('button', c).forEach(b => b.onclick = () => api.answerApproval(e.id, b.dataset.a === '1'));
        placeBeforeThinking(c); scrollDown(true);
        break;
      }
      case 'approval_done': {
        const c = $('#p-' + e.id); if (!c) break;
        c.classList.add('resolved');
        $('.ci-actions', c).outerHTML = `<div class="ci-done">${e.approved ? 'Approved' : 'Declined'}</div>`;
        break;
      }
      case 'question': {
        const c = document.createElement('div');
        c.className = 'card-inline'; c.id = 'p-' + e.id;
        c.innerHTML = `<div class="ci-title">${ICONS.ask}${escapeHtml(e.question)}</div>
          ${e.choices.length ? `<div class="ci-actions">${e.choices.map(ch => `<button class="choice">${escapeHtml(ch)}</button>`).join('')}</div>` : ''}
          <div class="q-row"><input placeholder="Type your answer…" /><button class="primary sm">Send</button></div>`;
        const submit = (v) => { if (v && v.trim()) api.answerQuestion(e.id, v.trim()); };
        $$('.choice', c).forEach(b => b.onclick = () => submit(b.textContent));
        const inp = $('input', c);
        $('.q-row button', c).onclick = () => submit(inp.value);
        inp.onkeydown = (k) => { if (k.key === 'Enter') submit(inp.value); };
        placeBeforeThinking(c); scrollDown(true); setTimeout(() => inp.focus(), 50);
        break;
      }
      case 'question_done': {
        const c = $('#p-' + e.id); if (!c) break;
        c.classList.add('resolved');
        $$('.ci-actions, .q-row', c).forEach(n => n.remove());
        c.insertAdjacentHTML('beforeend', `<div class="ci-done">You said: ${escapeHtml(e.answer)}</div>`);
        break;
      }
      case 'notice': {
        const n = document.createElement('div'); n.className = 'notice';
        n.innerHTML = `${ICONS.bell}<span><b>${escapeHtml(e.title)}</b> · ${escapeHtml(e.text)}</span>`;
        placeBeforeThinking(n);
        break;
      }
      case 'error': {
        const n = document.createElement('div'); n.className = 'err-line';
        const needsSetup = /Settings/.test(e.message);
        n.innerHTML = `${ICONS.x}<span>${escapeHtml(e.message)} ${needsSetup ? '<button data-go="settings">Open Settings</button>' : ''}</span>`;
        const g = $('[data-go]', n); if (g) g.onclick = () => show('settings');
        placeBeforeThinking(n); $('.thinking', body())?.remove(); scrollDown(true);
        break;
      }
      case 'speak': speak(e.text); break;
      case 'tasks_changed': loadTasks(); break;
      case 'memory_changed': if ($('#view-memory').classList.contains('active')) loadMemory(); break;
    }
  }
  api.on('tasks:changed', loadTasks);
  api.on('ui:focusInput', () => { show('chat'); $('#input').focus(); });

  // ---------- composer ----------
  const input = $('#input');
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 200) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (busy && !input.value.trim()) { scope === 'main' ? api.stop() : api.projects.stop(scope); return; }
    const text = input.value.trim();
    if (!text && !attachments.length) return;
    const sOpts = window.OrbitStudy ? window.OrbitStudy.opts() : undefined; // v14-C: Study Mode flag
    if (scope === 'main') api.send(text, attachments, sOpts); else api.projects.send(scope, text, attachments, sOpts);
    input.value = ''; attachments = []; renderAttachments(); autosize();
  });
  $$('#chips .chip').forEach(c => c.onclick = () => { input.value = c.textContent; $('#composer').requestSubmit(); });

  // attachments (paste or pick)
  function addFile(file) {
    if (!file || !file.type.startsWith('image/')) return;
    const r = new FileReader();
    r.onload = () => { attachments.push({ name: file.name, dataUrl: r.result }); renderAttachments(); };
    r.readAsDataURL(file);
  }
  function renderAttachments() {
    $('#attachments').innerHTML = attachments.map((a, i) => `<div class="att"><img src="${a.dataUrl}"><button data-i="${i}">×</button></div>`).join('');
    $$('#attachments button').forEach(b => b.onclick = () => { attachments.splice(+b.dataset.i, 1); renderAttachments(); });
  }
  $('#attachBtn').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = (e) => { [...e.target.files].forEach(addFile); e.target.value = ''; };
  input.addEventListener('paste', (e) => { [...(e.clipboardData?.files || [])].forEach(addFile); });

  // ---------- voice ----------
  let rec = null, chunks = [];
  // auto=true (after "Hey Orbit"): stops by itself once you've finished talking.
  function startVoice({ auto = false, isCancelled = () => false } = {}) {
    return new Promise(async (done) => {
      const btn = $('#micBtn');
      if (rec && rec.state === 'recording') { rec.stop(); return done(); }
      let stream, vadTimer = null, actx = null;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch { toast('Microphone not available.'); return done(); }
      rec = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = async () => {
        clearInterval(vadTimer); try { actx && actx.close(); } catch {}
        stream.getTracks().forEach(t => t.stop());
        btn.classList.remove('recording');
        if (isCancelled()) return done();
        btn.classList.add('working');
        try {
          const blob = new Blob(chunks, { type: 'audio/webm' });
          const text = (await api.transcribe(await blob.arrayBuffer(), 'audio/webm')).trim().replace(wakeRe(), '');
          if (text) { input.value = text; autosize(); $('#composer').requestSubmit(); }
          else toast("I didn't catch that.");
        } catch (err) { toast(String(err.message || err).replace(/^Error invoking remote method[^:]*:\s*/, '')); }
        btn.classList.remove('working');
        done();
      };
      rec.start();
      btn.classList.add('recording');
      if (auto) {
        // Simple voice-activity check: stop after ~1.4 s of quiet once speech started, or 15 s max.
        actx = new AudioContext();
        const an = actx.createAnalyser(); an.fftSize = 1024;
        actx.createMediaStreamSource(stream).connect(an);
        const buf = new Float32Array(an.fftSize);
        let spoke = false, quietSince = Date.now(); const started = Date.now();
        vadTimer = setInterval(() => {
          an.getFloatTimeDomainData(buf);
          let sum = 0; for (const v of buf) sum += v * v;
          const rms = Math.sqrt(sum / buf.length);
          if (rms > 0.02) { spoke = true; quietSince = Date.now(); }
          const quiet = Date.now() - quietSince;
          if ((spoke && quiet > 1400) || (!spoke && Date.now() - started > 6000) || Date.now() - started > 15000) { clearInterval(vadTimer); if (rec.state === 'recording') rec.stop(); }
        }, 100);
      }
    });
  }
  $('#micBtn').onclick = () => startVoice();
  $('#liveBtn').onclick = () => startLive();
  async function startLive() {
    if (window.OrbitWake && OrbitWake.on) OrbitWake.pause();
    speechSynthesis.cancel();
    await OrbitLive.start();
  }
  window.addEventListener('orbit-live-ended', () => { if (window.OrbitWake && OrbitWake.on) OrbitWake.resume(); });
  window.addEventListener('orbit-live-needs-setup', () => {
    toast('Live voice needs a Gemini or OpenAI key first.');
    show('settings'); setTimeout(() => $('#liveCard').scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
  });
  // "Hey Orbit, …" (or "Hey <your assistant's name>, …") is dropped from dictation.
  function wakeRe() {
    const n = N().toLowerCase(); const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^(hey|okay|hi),?\\s+${n === 'orbit' ? 'orbit' : `(?:orbit|${esc})`}[,.!]?\\s*`, 'i');
  }
  // Read aloud in Orbit's own voice; falls back to the Windows voice if it can't load.
  async function speak(text) {
    if (window.OrbitVoice && (await OrbitVoice.say(text))) return;
    if (!('speechSynthesis' in window)) return;
    const clean = text.replace(/```[\s\S]*?```/g, ' code block ').replace(/[#*_`>|]/g, '').replace(/https?:\/\/\S+/g, 'link').slice(0, 900);
    const u = new SpeechSynthesisUtterance(clean);
    const v = speechSynthesis.getVoices().find(v => /Natural|Aria|Jenny|Guy|Google UK English/i.test(v.name));
    if (v) u.voice = v;
    u.rate = 1.03;
    if (window.OrbitCompanion) u.onboundary = () => OrbitCompanion.boundary(); // lip sync for the Windows voice
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }

  // ---------- navigation ----------
  function show(view, opts = {}) {
    if (view === 'chat' && opts.scope !== undefined && opts.scope !== scope) openScope(opts.scope);
    const railView = view === 'chat' && scope !== 'main' ? 'projects' : view;
    $$('.rail-btn').forEach(b => b.classList.toggle('active', b.dataset.view === railView));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    api.ui.scope(view === 'chat' ? scope : 'none');
    window.dispatchEvent(new CustomEvent('orbit-view', { detail: { view, scope } }));
    if (view === 'tasks') loadTasks();
    if (view === 'memory') loadMemory();
    if (view === 'settings') loadSettings();
    if (view === 'chat') { setTimeout(() => input.focus(), 50); paintModelChip(); }
    if (view === 'orbiter') $('#orbAsk')?.classList.remove('show');
    if (view === 'orbiter') { orbFrame($('#orbiterFrame'), 'orbiter.html'); setTimeout(() => { try { $('#orbiterFrame').contentWindow.postMessage({ type: 'focus' }, '*'); } catch {} }, 80); }
  }
  $$('.rail-btn').forEach(b => b.onclick = () => show(b.dataset.view, b.dataset.view === 'chat' ? { scope: 'main' } : {}));
  // v14-D start
  window.orbitShow = show;
  // v14-D end
  // ---------- Orbiter, inside this window ----------
  function orbFrame(frame, src, session) {
    const want = src + (session ? (src.includes('?') ? '&' : '?') + 'session=' + encodeURIComponent(session) : '');
    if (!frame.dataset.src || frame.dataset.src !== src) { frame.dataset.src = src; frame.src = want; return; }
    if (session && frame.contentWindow) frame.contentWindow.postMessage({ type: 'open_session', session }, '*');
  }
  window.orbFrame = orbFrame;
  api.on('ui:orbiter', async (d) => {
    $('#orbAsk')?.classList.remove('show');
    if (d && d.project) { await openScope(d.project); show('chat'); window.dispatchEvent(new CustomEvent('orbit-proj-mode', { detail: { mode: 'orbiter', session: d.session } })); return; }
    show('orbiter'); orbFrame($('#orbiterFrame'), 'orbiter.html', d && d.session);
  });

  // ---------- one model picker: chat, projects and Orbiter share the same choices ----------
  let modelChoices = [];
  async function paintModelChip() {
    try { modelChoices = await api.models.choices(); } catch { modelChoices = []; }
    let tier = '';
    $('#modelChip').hidden = scope === 'main'; // main chat always runs the main model
    if (scope === 'main') return;
    else { const p = await api.projects.get(scope); tier = (p && p.tier) || ''; }
    const c = modelChoices.find(x => x.id === tier) || modelChoices[0] || { name: 'Main', model: '' };
    const main = modelChoices[0] || {};
    $('#modelChip span').textContent = `${c.name} · ${c.model || main.model || 'no model'}`;
    $('#modelChip').dataset.tier = tier;
  }
  window.paintModelChip = paintModelChip;
  $('#modelChip').onclick = (ev) => {
    ev.stopPropagation();
    document.querySelector('.model-menu')?.remove();
    const now = $('#modelChip').dataset.tier || '';
    const m = document.createElement('div'); m.className = 'model-menu';
    m.innerHTML = `<div class="hd">${scope === 'main' ? 'Model for chat' : 'Model for this project'} · switches running work too</div>` + modelChoices.map(c => `<button data-t="${c.id}" class="${c.id === now ? 'on' : ''}"><b>${escapeHtml(c.name)}</b><small class="${c.model ? '' : 'unset'}">${c.model ? escapeHtml(c.model) : 'not set · uses main'}</small></button>`).join('');
    document.body.appendChild(m);
    const r = $('#modelChip').getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.top = (r.top - m.offsetHeight - 8) + 'px';
    m.querySelectorAll('button').forEach(b => b.onclick = async () => {
      m.remove();
      const res = await api.models.pick(scope === 'main' ? 'main' : 'proj:' + scope, b.dataset.t);
      if (scope === 'main' && settings) settings.chatTier = b.dataset.t;
      paintModelChip(); toast(`Now using ${res.label}`);
    });
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
  };

  // ---------- switching conversations (main chat or a project) ----------
  function msgText(m) {
    let text = m.display || (typeof m.content === 'string' ? m.content : ((m.content || []).find(p => p.type === 'text') || {}).text);
    if (text) text = text.replace(/\n\n\(Sent from Live voice[\s\S]*$/, '').replace(/\n\n\(Attached images? saved at: [^)]*\)$/, '');
    return text;
  }
  function renderThread(thread) {
    for (const m of thread) {
      if (m.role === 'user') {
        const imgs = Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url').map(p => p.image_url.url) : [];
        addUser(msgText(m), imgs, m.via, m.side ? null : m.id);
      } else if (m.role === 'tool' && m.card && window.OrbitStudy) { // v14-C: whiteboard / canvas cards
        const el = newTurn(); $('.thinking', el).remove(); $('.body', el).appendChild(window.OrbitStudy.card(m.card, { history: true }));
      } else if (m.role === 'tool' && reportFromText(m.content)) {
        const el = newTurn(); $('.thinking', el).remove(); $('.body', el).appendChild(reportCard(reportFromText(m.content)));
      } else if (m.role === 'tool' && fileFromText(m.content)) {
        const el = newTurn(); $('.thinking', el).remove(); $('.body', el).appendChild(fileCard(fileFromText(m.content)));
      } else if (m.role === 'assistant' && m.content) addAssistantStatic(m.content, m.proactive || (m.worker ? `Background · ${m.worker}` : ''));
    }
  }
  async function openScope(next) {
    scope = next || 'main';
    if (window.OrbitStudy) window.OrbitStudy.setScope(scope); // v14-C
    $('#messages').innerHTML = ''; segs.clear(); steps.clear(); laneTurns.clear(); turn = null;
    document.body.classList.toggle('in-project', scope !== 'main');
    $('#drawer').classList.remove('open');
    if (scope === 'main') {
      $('#welcome').classList.remove('gone');
      input.placeholder = `Message ${N()}…`;
      renderThread(await api.getThread());
    } else {
      $('#welcome').classList.add('gone');
      const p = await api.projects.get(scope);
      if (!p) { scope = 'main'; return openScope('main'); }
      window.dispatchEvent(new CustomEvent('orbit-scope', { detail: p }));
      input.placeholder = `Message ${N()} about ${p.name}…`;
      const t = await api.projects.thread(scope);
      if (!t.length) $('#messages').innerHTML = `<div class="proj-empty"><span class="proj-mono big" style="--c:${p.color}">${escapeHtml(p.name.slice(0, 1).toUpperCase())}</span><h2>${escapeHtml(p.name)}</h2><p>${escapeHtml(p.about || `A space of its own: chat here, and ${N()} keeps the brief and files for this project.`)}</p></div>`;
      renderThread(t);
    }
    for (const { scope: s, e } of pendingCards.values()) if (s === scope) handleEvent(e);
    paintModelChip();
    window.dispatchEvent(new CustomEvent('orbit-scope-opened', { detail: { scope } }));
    setBusy(!!busyMap[scope]);
    if (busyMap[scope]) turn = newTurn();
    scrollDown(true);
    api.ui.scope(scope);
  }
  $$('[data-win]').forEach(b => b.onclick = () => api.win[b.dataset.win]());

  // ---------- tasks ----------
  function describe(t) {
    if (t.kind === 'daily') return `Every day at ${t.time}`;
    if (t.kind === 'weekly') return `Weekly (${(t.days || []).map(d => 'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[d]).join(', ')}) at ${t.time}`;
    if (t.kind === 'interval') return `Every ${t.everyHours} hours`;
    if (t.kind === 'once') return `Once, ${new Date(t.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
    return t.kind;
  }
  async function loadTasks() {
    const tasks = await api.getTasks();
    const el = $('#taskList');
    if (!tasks.length) { el.innerHTML = `<div class="empty">No tasks yet. Ask ${escapeHtml(N())} to remind you of something.</div>`; return; }
    el.innerHTML = tasks.map((t, i) => `
      <div class="task ${t.enabled ? '' : 'off'}" style="animation-delay:${i * 40}ms">
        <div class="t-ico">${t.id === 'morning-brief' ? ICONS.sun : t.kind === 'interval' ? ICONS.repeat : ICONS.clock}</div>
        <div class="t-main">
          <div class="t-name">${escapeHtml(t.name)}</div>
          <div class="t-when">${escapeHtml(describe(t))}${t.lastRun ? ` · last ran ${new Date(t.lastRun).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}` : ''}</div>
          <div class="t-prompt">${escapeHtml(t.prompt)}</div>
        </div>
        <div class="t-actions">
          <button class="icon-btn" data-run="${t.id}" title="Run now">${ICONS.play}</button>
          <label class="toggle" title="On or off"><input type="checkbox" data-tog="${t.id}" ${t.enabled ? 'checked' : ''}/><span></span></label>
          <button class="icon-btn" data-del="${t.id}" title="Delete">${ICONS.trash}</button>
        </div>
      </div>`).join('');
    $$('[data-run]', el).forEach(b => b.onclick = () => { api.runTask(b.dataset.run); toast('Running now'); show('chat'); });
    $$('[data-tog]', el).forEach(b => b.onchange = async () => { await api.toggleTask(b.dataset.tog, b.checked); loadTasks(); });
    $$('[data-del]', el).forEach(b => b.onclick = async () => { await api.deleteTask(b.dataset.del); loadTasks(); toast('Task deleted'); });
  }

  // ---------- memory ----------
  let memCurrent = null;
  async function loadMemory() {
    const files = await api.listMemory();
    $('#memList').innerHTML = files.map(f => `<button class="mem-item ${f.name === memCurrent ? 'active' : ''}" data-n="${escapeHtml(f.name)}"><span>${escapeHtml(f.name)}</span><span>${new Date(f.updated).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span></button>`).join('');
    $$('#memList .mem-item').forEach(b => b.onclick = () => openMem(b.dataset.n));
    if (!memCurrent && files[0]) openMem(files.find(f => f.name === 'USER.md') ? 'USER.md' : files[0].name);
  }
  async function openMem(name) {
    memCurrent = name;
    $('#memName').textContent = name;
    $('#memText').value = (await api.readMemory(name)) || '';
    $('#memText').disabled = false; $('#memSave').disabled = true;
    $$('#memList .mem-item').forEach(b => b.classList.toggle('active', b.dataset.n === name));
  }
  $('#memText').addEventListener('input', () => ($('#memSave').disabled = false));
  $('#memSave').onclick = async () => { await api.writeMemory(memCurrent, $('#memText').value); $('#memSave').disabled = true; toast('Memory saved'); loadMemory(); };
  $('#newMemBtn').onclick = async () => {
    let n = $('#newMemName').value.trim(); if (!n) return;
    if (!n.endsWith('.md')) n += '.md';
    await api.writeMemory(n, `# ${n.replace(/\.md$/, '')}\n`); $('#newMemName').value = '';
    memCurrent = n; await loadMemory(); openMem(n);
  };
  $('#openMemFolder').onclick = () => api.openMemoryFolder();

  // ---------- settings ----------
  const FIELDS = ['assistantName', 'interfaceStyle', 'sandboxRamGb', 'orbitVoice', 'orbitStt', 'orbitTts', 'orbitPhononVoice', 'orbitWinVoice', 'orbitPauseMs', 'liveEngine', 'liveGeminiVoice', 'liveOpenaiVoice', 'baseUrl', 'model', 'fastModel', 'voiceModel', 'browserChannel', 'phoneWhen', 'phoneIdleMinutes', 'ntfyServer', 'transcribeModel', 'userName', 'approvalMode', 'dailyTokenCap', 'contextBudget', 'maxSteps', 'chatThinking', 'orbiterThinking', 'orbiterHandoffMode', 'hotkey', 'maxWorkers', 'imageModel', 'imageBaseUrl', 'googleClientId', 'visionModel'];
  // v14-D start
  FIELDS.push('pptTemplate');
  $('#pptTemplatePick') && ($('#pptTemplatePick').onclick = async () => { const f = await api.artifacts.pickTemplate(); if (f && typeof f === 'string') { const el = $('#s-pptTemplate'); el.value = f; el.dispatchEvent(new Event('input', { bubbles: true })); } });
  // v14-D end
  const TOGGLES = ['sandboxOn', 'autoUpdate', 'talkFirst', 'autoCall', 'orbitGpu', 'wakeOpensLive', 'voiceReplies', 'closeToTray', 'startWithWindows', 'wakeWord', 'ntfyEnabled', 'telegramEnabled', 'osintBeta'];
  // Edits you haven't saved yet survive any refresh of this screen (a new ntfy topic,
  // Telegram pairing, Google connect...). Before, those refreshes wiped the whole form.
  const dirty = new Set();
  let backupsDirty = false;
  $('#view-settings').addEventListener('input', (e) => { if (e.target.id) dirty.add(e.target.id); if (e.target.closest('#backupList')) backupsDirty = true; });
  $('#view-settings').addEventListener('change', (e) => { if (e.target.id) dirty.add(e.target.id); if (e.target.closest('#backupList')) backupsDirty = true; });
  async function loadSettings() {
    const keep = [...dirty].map(id => { const el = document.getElementById(id); return el && (el.type === 'checkbox' ? [el, 'checked', el.checked] : [el, 'value', el.value]); }).filter(Boolean);
    settings = await api.getSettings();
    FIELDS.forEach(f => { const el = $('#s-' + f); if (!el) return; el.value = settings[f] ?? ''; if (el.tagName === 'SELECT' && el.selectedIndex < 0) el.selectedIndex = 0; });
    TOGGLES.forEach(f => { $('#s-' + f).checked = !!settings[f]; });
    $('#s-apiKey').value = '';
    for (const k of ['googleClientSecret', 'netlifyToken', 'imageApiKey', 'hibpKey']) { $('#k-' + k).value = ''; $('#k-' + k + 'State').textContent = settings['has_' + k] ? `Saved and encrypted (${settings[k + 'Preview']}).` : ''; }
    // v14-B start
    for (const k of ['braveSearchKey', 'tavilyKey', 'serperKey']) { const el = $('#k-' + k); if (!el) continue; el.value = ''; $('#k-' + k + 'State').textContent = settings['has_' + k] ? `Saved and encrypted (${settings[k + 'Preview']}).` : ''; }
    // v14-B end
    $('#googleState').textContent = settings.has_googleRefresh ? `Connected as ${settings.googleEmail || 'your account'}.` : 'Not connected.';
    $('#googleState').style.color = settings.has_googleRefresh ? 'var(--ok)' : '';
    $('#googleDisconnect').style.display = settings.has_googleRefresh ? '' : 'none';
    for (const k of ['liveGeminiKey', 'liveOpenaiKey']) {
      $('#k-' + k).value = '';
      $('#k-' + k + 'State').textContent = settings['has_' + k] ? `Saved and encrypted (${settings[k + 'Preview']}).` : (k === 'liveGeminiKey' && /generativelanguage/.test(settings.baseUrl || '')) || (k === 'liveOpenaiKey' && /api\.openai\.com/.test(settings.baseUrl || '')) ? 'Using your main API key.' : 'No key yet.';
    }
    syncLiveEngine();
    $('#keyState').textContent = settings.hasKey ? `Saved and encrypted on this laptop (${settings.keyPreview}). Paste a new one to replace it.` : 'No key saved yet.';
    const u = await api.getUsage();
    $('#usageNote').textContent = `Used today: ${u.tokensToday.toLocaleString()} tokens. ${N()} pauses when it hits the cap.`;
    const info = await api.info();
    $('#appInfo').textContent = `Orbit ${info.version}`;
    applyTheme(settings.theme);
    applyName(assistantName(settings)); applyInterface(settings.interfaceStyle);
    $('#ntfyTopicShow').textContent = settings.ntfyTopic || '(save to create)';
    $('#ntfyReplyShow').textContent = settings.ntfyTopic ? settings.ntfyTopic + '-reply' : '';
    $('#pairCode').textContent = settings.telegramPairCode || '------';
    $('#s-telegramToken').value = '';
    $('#tgState').textContent = !settings.hasTelegramToken ? 'No bot token yet.' : settings.telegramChatId ? 'Paired with your Telegram. ' : 'Token saved. Waiting for you to send the pairing code to your bot.';
    $('#tgState').style.color = settings.telegramChatId ? 'var(--ok)' : '';
    if (settings.telegramChatId && !$('#unpairTg')) { const b = document.createElement('button'); b.id = 'unpairTg'; b.className = 'link-btn'; b.textContent = 'Unpair'; b.onclick = async () => { await api.phoneUnpairTelegram(); loadSettings(); }; $('#tgState').appendChild(b); }
    if (!backupsDirty) renderBackups(settings.backupModels || []);
    for (const t of ['spark', 'pulse', 'surge']) {
      const m = (settings.modelTiers || {})[t] || {};
      if (!dirty.has(`t-${t}-model`)) $(`#t-${t}-model`).value = m.model || '';
      $(`#t-${t}-model`).placeholder = settings.model ? `Main (${settings.model})` : 'Main model';
    }
    for (const [el, prop, v] of keep) el[prop] = v;
    if (keep.length) syncLiveEngine();
    syncWake();
  }
  // ---------- backup models ----------
  function renderBackups(list) {
    const box = $('#backupList'); box.innerHTML = '';
    list.forEach((b) => addBackupRow(b));
  }
  function addBackupRow(b = {}) {
    const box = $('#backupList');
    const row = document.createElement('div'); row.className = 'backup-row'; row.dataset.id = b.id || '';
    row.innerHTML = `<span class="n"></span><input class="bm-model" list="modelList" placeholder="Model name" /><input class="bm-base" placeholder="Base URL (same as above)" /><input class="bm-key" type="password" autocomplete="off" placeholder="${b.hasKey ? 'Key saved (' + escapeHtml(b.keyPreview) + ')' : 'API key (same as above)'}" /><button type="button" title="Remove">×</button>`;
    row.querySelector('.bm-model').value = b.model || '';
    row.querySelector('.bm-base').value = b.baseUrl || '';
    row.querySelector('button').onclick = () => { row.remove(); backupsDirty = true; numberBackups(); };
    box.appendChild(row); numberBackups();
    return row;
  }
  function numberBackups() { $$('#backupList .backup-row').forEach((r, i) => (r.querySelector('.n').textContent = i + 1)); }
  $('#addBackup').onclick = () => { backupsDirty = true; addBackupRow().querySelector('.bm-model').focus(); };
  function readBackups() {
    return $$('#backupList .backup-row').map(r => ({ id: r.dataset.id || undefined, model: r.querySelector('.bm-model').value.trim(), baseUrl: r.querySelector('.bm-base').value.trim(), apiKey: r.querySelector('.bm-key').value.trim() })).filter(b => b.model);
  }
  // ---------- updates ----------
  function showUpdate(st) {
    if (!st) return;
    const el = $('#updateState'), go = $('#installUpdate');
    el.style.color = st.status === 'error' ? 'var(--danger)' : st.status === 'latest' ? 'var(--ok)' : '';
    el.textContent = st.status === 'checking' ? 'Checking…'
      : st.status === 'latest' ? `You're on the latest version (${st.current}).`
      : st.status === 'available' ? `Orbit ${st.latest} is ready to install (you have ${st.current}).`
      : st.status === 'downloading' ? `Downloading ${st.latest}… ${st.progress || 0}%`
      : st.status === 'ready' ? `Orbit ${st.latest} is downloaded. It installs by itself when Orbit is idle, or install it now.`
      : st.status === 'installing' ? 'Installing. Orbit will close and reopen in a few seconds.'
      : st.status === 'updated' ? `Updated to ${st.current}. You're all set.`
      : st.status === 'error' ? st.error : '';
    if (st.lastFailure && st.status === 'available') { el.textContent += ` Last try didn't install: ${st.lastFailure}`; el.style.color = 'var(--danger)'; }
    go.style.display = st.status === 'available' || st.status === 'ready' || (st.status === 'error' && st.url) ? '' : 'none';
    const bar = $('#updateBar');
    if (st.status === 'available' && !showUpdate.later) { $('#updateBarText').textContent = `Orbit ${st.latest} is out.`; $('#updateBarGo').style.display = ''; bar.classList.add('show'); }
    else if (st.status === 'ready' && !showUpdate.later) { $('#updateBarText').textContent = `Orbit ${st.latest} is ready. It installs when Orbit is idle.`; $('#updateBarGo').style.display = ''; bar.classList.add('show'); }
    else if (st.status === 'downloading' && bar.classList.contains('show')) { $('#updateBarText').textContent = `Downloading ${st.latest}… ${st.progress || 0}%`; $('#updateBarGo').style.display = 'none'; }
    else if (st.status === 'updated' && !showUpdate.shown) { showUpdate.shown = true; toast(`Updated to Orbit ${st.current}`); }
    else if (st.status === 'error' && st.lastFailure && !showUpdate.later) { $('#updateBarText').textContent = `The update didn't install. Open Settings → Updates.`; $('#updateBarGo').style.display = 'none'; bar.classList.add('show'); }
    else if (st.status === 'installing') { $('#updateBarText').textContent = 'Installing. Orbit reopens in a few seconds.'; $('#updateBarGo').style.display = 'none'; bar.classList.add('show'); }
    else if (st.status !== 'downloading') bar.classList.remove('show');
  }
  api.on('update:state', showUpdate);
  api.update.state().then(showUpdate);
  $('#checkUpdate').onclick = async () => showUpdate(await api.update.check());

  // ---- Sandbox settings + Computer panel ----
  const SB_MODES = { read: 'Read only', ask: 'Ask first', full: 'Full access' };
  async function showSandbox(st) {
    st = st && st.shares ? st : await api.sandbox.status();
    const dot = { ready: 'ok', setting_up: 'busy', error: 'bad', broken: 'bad' }[st.state] || 'off';
    $('#sbDot').className = 'sb-dot ' + dot;
    $('#sbState').textContent = st.text || '';
    $('#sbSetup').textContent = st.state === 'ready' ? 'Repair' : st.state === 'setting_up' ? 'Setting up…' : 'Set up';
    $('#sbSetup').disabled = st.state === 'setting_up' || st.state === 'unsupported';
    $('#sbClean').style.display = $('#sbReset').style.display = st.state === 'ready' ? '' : 'none';
    $('#computerBtn').style.display = st.on ? '' : 'none';
    const box = $('#sbShares'); box.innerHTML = '';
    if (!st.shares.length) box.innerHTML = '<p class="muted sm">Nothing shared yet. The sandbox can\'t see any of your files.</p>';
    for (const sh of st.shares) {
      const row = document.createElement('div'); row.className = 'sb-share';
      row.innerHTML = `<svg viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg><span class="sb-path"></span><select>${Object.entries(SB_MODES).map(([k, v]) => `<option value="${k}"${k === sh.mode ? ' selected' : ''}>${v}</option>`).join('')}</select><button class="ghost sm" title="Stop sharing">Remove</button>`;
      row.querySelector('.sb-path').textContent = sh.path;
      row.querySelector('select').onchange = async (e) => { await api.sandbox.share(sh.path, e.target.value); showSandbox(); };
      row.querySelector('button').onclick = async () => { await api.sandbox.unshare(sh.path); showSandbox(); };
      box.appendChild(row);
    }
  }
  $('#sbSetup').onclick = async () => { $('#sbSetup').disabled = true; $('#sbState').textContent = 'Starting…'; await api.sandbox.setup(); showSandbox(); };
  $('#sbReset').onclick = async () => { await api.sandbox.reset(); showSandbox(); };
  $('#sbClean').onclick = async () => { $('#sbClean').disabled = true; const mb = await api.sandbox.cleanup(); $('#sbClean').disabled = false; $('#sbState').textContent = `Cleaned up${mb != null ? `, ${mb} MB freed` : ''}.`; };
  $('#sbAdd').onclick = async () => { const r = await api.sandbox.share(null, 'read'); if (r) showSandbox(); };
  $('#s-sandboxOn').addEventListener('change', () => setTimeout(showSandbox, 600));
  setTimeout(() => showSandbox().catch(() => {}), 1500);

  const compLog = $('#compLog');
  const addLog = (line) => { compLog.textContent += line + '\n'; if (compLog.textContent.length > 40000) compLog.textContent = compLog.textContent.slice(-30000); compLog.scrollTop = compLog.scrollHeight; };
  $('#computerBtn').onclick = async () => { $('#computer').hidden = false; compLog.textContent = ''; const r = await api.computer.start(); (r.log || []).forEach(e => addLog(e.line)); };
  const closeComp = () => { $('#computer').hidden = true; api.computer.stop(); };
  $('#compClose').onclick = closeComp;
  $('#computer').addEventListener('click', (e) => { if (e.target.id === 'computer') closeComp(); });
  api.on('computer:frame', (f) => {
    if (f.idle) { $('#compImg').style.display = 'none'; $('#compIdle').style.display = ''; $('#compUrl').textContent = ''; return; }
    $('#compImg').src = 'data:image/jpeg;base64,' + f.data; $('#compImg').style.display = 'block'; $('#compIdle').style.display = 'none'; $('#compUrl').textContent = f.url || '';
  });
  window.__sbEvent = (e) => { if (e.type === 'computer_log' && !$('#computer').hidden) addLog(e.line); if (e.type === 'sandbox_state') showSandbox(); };
  const doUpdate = async () => { await saveSettings(); showUpdate(await api.update.install()); };
  $('#installUpdate').onclick = doUpdate;
  $('#updateBarGo').onclick = doUpdate;
  $('#updateBarLater').onclick = () => { showUpdate.later = true; $('#updateBar').classList.remove('show'); };
  async function fillWinVoices() {
    const sel = $('#s-orbitWinVoice'); if (!sel || !window.OrbitVoice || sel.dataset.filled) return;
    const list = await OrbitVoice.winVoiceList(); if (!list.length) return;
    sel.dataset.filled = '1';
    for (const v of list) { const o = document.createElement('option'); o.value = v.name; o.textContent = `${v.name.replace(/^Microsoft\s+/, '').replace(/\s+-\s+.*$/, '')} (${v.lang})`; sel.appendChild(o); }
    if (settings && settings.orbitWinVoice) sel.value = settings.orbitWinVoice;
  }
  fillWinVoices();
  function syncLiveEngine() { const v = $('#s-liveEngine').value; $$('.live-eng').forEach(d => (d.style.display = d.dataset.eng === v ? '' : 'none')); }
  $('#s-liveEngine').onchange = syncLiveEngine;
  $('#voicePreview').onclick = async () => {
    await saveSettings();
    const st = $('#voiceState'); st.style.color = '';
    const off = OrbitVoice.onStatus((x) => { if (x.text) st.textContent = x.text; });
    try {
      await OrbitVoice.ensure(); OrbitVoice.setVoice($('#s-orbitVoice').value);
      OrbitVoice.setWinVoice($('#s-orbitWinVoice').value); OrbitVoice.setPhononVoice($('#s-orbitPhononVoice').value);
      st.textContent = OrbitVoice.engine === 'phonon' ? `Ready: Phonon, first sound in ${OrbitVoice.firstMs || '?'} ms, ${OrbitVoice.rtf ? (1 / OrbitVoice.rtf).toFixed(1) + '× real time' : ''}${OrbitVoice.device === 'webgpu' ? ' on your GPU' : ''}.` : OrbitVoice.windows ? `Ready, using the Windows voice${OrbitVoice.rtf > 0.8 ? ' (the natural voice is too slow on this laptop)' : ''}.` : `Ready${OrbitVoice.device === 'webgpu' ? ', using your GPU' : ''}.`; st.style.color = 'var(--ok)';
      OrbitVoice.say(`Hey${settings.userName ? ' ' + settings.userName : ''}! This is how I'll sound. Pretty natural, right?`);
    } catch (e) { st.textContent = `Couldn't load the voice: ${e.message}`; st.style.color = 'var(--danger)'; }
    off();
  };
  // ---------- Voice check: every step out loud and on screen, with a report to copy ----------
  $('#voiceCheck').onclick = async () => {
    await saveSettings();
    const out = $('#voiceCheckOut'); out.innerHTML = '';
    const lines = [`Orbit voice check, ${new Date().toString()}`, `Engine: ${settings.liveEngine || 'orbit'}, speaks: ${settings.orbitTts || 'auto'}, hearing: ${settings.orbitStt || 'moonshine'}, model: ${settings.model || '(none)'}`];
    const row = (ok, title, detail) => { const d = document.createElement('div'); d.className = 'vc-row ' + (ok === null ? 'run' : ok ? 'ok' : 'bad'); d.innerHTML = `<b>${ok === null ? '…' : ok ? '✓' : '✗'}</b> ${escapeHtml(title)}<small>${escapeHtml(detail || '')}</small>`; out.appendChild(d); return d; };
    const done = (d, ok, title, detail) => { d.className = 'vc-row ' + (ok ? 'ok' : 'bad'); d.innerHTML = `<b>${ok ? '✓' : '✗'}</b> ${escapeHtml(title)}<small>${escapeHtml(detail || '')}</small>`; lines.push(`${ok ? 'OK ' : 'FAIL'} ${title}: ${detail || ''}`); };
    // 1. Speakers, with the Windows voice (no download)
    let d = row(null, 'Speakers', 'Saying a test line with the Windows voice…');
    try {
      const n = typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices().length : 0;
      window.OrbitWinSayNow && OrbitWinSayNow('Voice check. If you can hear this, your speakers work.');
      const outs = (await navigator.mediaDevices.enumerateDevices()).filter(x => x.kind === 'audiooutput').length;
      done(d, true, 'Speakers', `Test line played (${n} Windows voices, ${outs} output devices). If you heard nothing, check the volume and output device.`);
    } catch (e) { done(d, false, 'Speakers', e.message); }
    // 2. Microphone level
    d = row(null, 'Microphone', 'Say something now, for 4 seconds…');
    try {
      const ms = await Promise.race([navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }), new Promise((_, r) => setTimeout(() => r(new Error('no answer from the mic in 15 s')), 15000))]);
      const ac = new AudioContext(); const an = ac.createAnalyser(); ac.createMediaStreamSource(ms).connect(an);
      const buf = new Float32Array(an.fftSize); let peak = 0; const t0 = Date.now();
      while (Date.now() - t0 < 4000) { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; peak = Math.max(peak, Math.sqrt(s / buf.length)); await new Promise(r => setTimeout(r, 50)); }
      ms.getTracks().forEach(t => t.stop()); ac.close();
      const label = ms.getAudioTracks()[0]?.label || 'default mic';
      done(d, peak > 0.01, 'Microphone', peak > 0.01 ? `Heard you on "${label}" (level ${peak.toFixed(3)}).` : `"${label}" is on but silent (level ${peak.toFixed(4)}). Pick another mic in Windows sound settings, or check it isn't muted.`);
    } catch (e) { done(d, false, 'Microphone', `${e.name || ''} ${e.message}. In Windows Settings → Privacy & security → Microphone, turn on "Let desktop apps access your microphone".`); }
    // 3. Orbit's own voice
    d = row(null, 'Orbit voice', 'Loading (first time downloads about 200 MB)…');
    const off = OrbitVoice.onStatus((x) => { if (x.text) d.querySelector('small').textContent = x.text; });
    try {
      const t0 = Date.now(); await OrbitVoice.ensure(); off();
      OrbitVoice.setPhononVoice(settings.orbitPhononVoice || 'Easton');
      await OrbitVoice.say(`Hey${settings.userName ? ' ' + settings.userName : ''}, this is ${N()}'s own voice.`);
      done(d, true, 'Orbit voice', `${OrbitVoice.engine} on ${OrbitVoice.device}, ready in ${Math.round((Date.now() - t0) / 1000)} s${OrbitVoice.firstMs ? `, first sound ${OrbitVoice.firstMs} ms` : ''}${OrbitVoice.rtf ? `, ${(1 / OrbitVoice.rtf).toFixed(1)}× real time` : ''}.`);
    } catch (e) { off(); done(d, false, 'Orbit voice', e.message); }
    // 4. Brain
    d = row(null, 'Brain (your model)', 'Asking your model to reply…');
    try {
      if (!settings.hasKey || !settings.model) throw new Error('No model set. Calls still work and repeat back what they hear.');
      const r = await api.voice.brainTest();
      const ok = r ? r.ok !== false : true;
      done(d, ok, 'Brain (your model)', ok ? `${settings.model} answered in ${r.ms} ms.` : (r.error || 'no answer'));
    } catch (e) { done(d, false, 'Brain (your model)', e.message); }
    const rep = document.createElement('div'); rep.className = 'row';
    rep.innerHTML = '<button type="button" class="ghost sm">Copy report</button><span class="muted small">Paste it to Hark if anything failed.</span>';
    rep.querySelector('button').onclick = () => { navigator.clipboard.writeText(lines.join('\n')); toast('Voice report copied'); };
    out.appendChild(rep);
  };
  $('#copyTopic').onclick = () => { navigator.clipboard.writeText(settings.ntfyTopic || ''); toast('Topic copied'); };
  $('#newTopic').onclick = async () => { await api.phoneNewTopic(); await loadSettings(); toast('New topic made. Re-subscribe on your phone.'); };
  $('#phoneTest').onclick = async () => { await saveSettings(); $('#phoneResult').textContent = 'Sending…'; const r = await api.phoneTest(); $('#phoneResult').textContent = r.message; $('#phoneResult').style.color = r.ok ? 'var(--ok)' : 'var(--danger)'; };
  api.on('settings:changed', (p) => { loadSettings(); if (p && p.why === 'telegram') toast('Telegram paired'); });

  // ---------- Hey Orbit ----------
  function syncWake() {
    const want = !!(settings && settings.wakeWord);
    if (!window.OrbitWake) return;
    if (want && !OrbitWake.on) { $('#wakeState').textContent = 'Loading the wake word model…'; OrbitWake.start(); }
    if (!want && OrbitWake.on) OrbitWake.stop();
  }
  window.addEventListener('orbit-wake-state', (e) => {
    const d = e.detail;
    $('#wakeState').textContent = d.error ? `Couldn't start: ${d.error}` : d.on ? 'Listening for "Hey Orbit".' : '';
    $('#wakeState').style.color = d.error ? 'var(--danger)' : d.on ? 'var(--ok)' : '';
    document.body.classList.toggle('wake-on', !!d.on);
  });
  let wakeCancelled = false;
  const wakeLive = async () => settings && settings.wakeOpensLive !== false && (await api.live.status()).ready;
  window.addEventListener('orbit-wake', async () => {
    if (OrbitLive.on || await wakeLive()) return; // a confirmed wake opens the live call instead
    if (rec && rec.state === 'recording') return;
    wakeCancelled = false;
    await startVoice({ auto: true, isCancelled: () => wakeCancelled });
    OrbitWake.resume();
  });
  window.addEventListener('orbit-wake-confirm', async () => {
    if (OrbitLive.on) return;
    OrbitWake.pause(); chime(); await api.wakeHeard(); show('chat');
    if (await wakeLive()) startLive();
  });
  window.addEventListener('orbit-wake-cancel', () => { wakeCancelled = true; if (rec && rec.state === 'recording') rec.stop(); });
  function chime() {
    try {
      const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(660, c.currentTime); o.frequency.exponentialRampToValueAtTime(990, c.currentTime + 0.12);
      g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.18, c.currentTime + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.35);
      o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.4); setTimeout(() => c.close(), 600);
    } catch {}
  }
  $('#preset').onchange = (e) => {
    if (!e.target.value) return;
    $('#s-baseUrl').value = e.target.value; $('#s-model').value = ''; dirty.add('s-baseUrl'); dirty.add('s-model');
    $('#modelList').innerHTML = '';
    $('#modelState').textContent = 'Paste this provider\'s key, then tap List models.';
  };
  $('#listModels').onclick = async () => {
    await saveSettings();
    $('#modelState').textContent = 'Asking the provider…'; $('#modelState').style.color = '';
    const r = await api.listModels();
    if (!r.ok) { $('#modelState').textContent = r.error; $('#modelState').style.color = 'var(--danger)'; return; }
    $('#modelList').innerHTML = r.models.map(m => `<option value="${m.replace(/"/g, '&quot;')}"></option>`).join('');
    $('#modelState').textContent = `${r.models.length} models available. Click the Model box to pick one.`;
    $('#modelState').style.color = 'var(--ok)';
    if (!$('#s-model').value && r.models.length) $('#s-model').focus();
  };
  // Interface style applies the moment you pick it, like the theme (and is saved with the rest too).
  $('#s-interfaceStyle').addEventListener('change', (e) => { const v = e.target.value === 'companion' ? 'companion' : 'classic'; applyInterface(v); settings.interfaceStyle = v; api.saveSettings({ interfaceStyle: v }); });
  $$('#themePick .sw').forEach(b => b.onclick = () => { applyTheme(b.dataset.theme); settings.theme = b.dataset.theme; api.saveSettings({ theme: b.dataset.theme }); });
  async function saveSettings() {
    const out = {};
    FIELDS.forEach(f => { const el = $('#s-' + f); if (el) out[f] = el.type === 'number' ? Number(el.value) : el.value.trim(); });
    TOGGLES.forEach(f => (out[f] = $('#s-' + f).checked));
    const key = $('#s-apiKey').value.trim(); if (key) out.apiKey = key;
    out.backupModels = readBackups();
    out.modelTiers = {};
    for (const t of ['spark', 'pulse', 'surge']) {
      out.modelTiers[t] = { model: $(`#t-${t}-model`).value.trim(), baseUrl: '', clearKey: true }; // same provider and key as the Brain
    }
    const tg = $('#s-telegramToken').value.trim(); if (tg) out.telegramToken = tg;
    for (const k of ['liveGeminiKey', 'liveOpenaiKey', 'googleClientSecret', 'netlifyToken', 'imageApiKey', 'hibpKey']) { const v = $('#k-' + k).value.trim(); if (v) out[k] = v; }
    // v14-B start
    for (const k of ['braveSearchKey', 'tavilyKey', 'serperKey']) { const el = $('#k-' + k); const v = el && el.value.trim(); if (v) out[k] = v; }
    // v14-B end
    const prevTts = settings.orbitTts || 'auto', prevStt = settings.orbitStt || 'moonshine';
    try { settings = await api.saveSettings(out); document.body.classList.toggle('osint-on', !!settings.osintBeta); }
    catch (e) { toast(`Couldn't save settings: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`); throw e; }
    // Switching who speaks (or how Orbit hears) reloads the voice next time it's needed.
    if (window.OrbitVoice && !(window.OrbitLive && OrbitLive.on) && ((settings.orbitTts || 'auto') !== prevTts || (settings.orbitStt || 'moonshine') !== prevStt)) OrbitVoice.unload();
    if (window.OrbitVoice) { OrbitVoice.setPhononVoice(settings.orbitPhononVoice || 'Easton'); OrbitVoice.setWinVoice(settings.orbitWinVoice || ''); OrbitVoice.setPauseMs(Number(settings.orbitPauseMs) || 900); }
    dirty.clear(); backupsDirty = false;
    await loadSettings(); greeting();
  }
  $('#saveSettings').onclick = async () => { await saveSettings(); toast('Settings saved'); };
  $('#googleConnect').onclick = async () => {
    await saveSettings();
    $('#googleState').textContent = 'Finish signing in in your browser…'; $('#googleState').style.color = '';
    const r = await api.googleConnect();
    if (!r.ok) { $('#googleState').textContent = r.error; $('#googleState').style.color = 'var(--danger)'; return; }
    await loadSettings(); toast('Google connected');
  };
  $('#googleDisconnect').onclick = async () => { await api.googleDisconnect(); await loadSettings(); toast('Google disconnected'); };
  $('#testBtn').onclick = async () => {
    await saveSettings();
    $('#testResult').textContent = 'Testing…'; $('#testResult').style.color = '';
    const r = await api.testConnection();
    $('#testResult').textContent = r.message;
    $('#testResult').style.color = r.ok ? 'var(--ok)' : 'var(--danger)';
  };
  $('#clearThread').onclick = async () => {
    if (!confirm('Clear the whole chat history? Memory stays.')) return;
    await api.clearThread(); $('#messages').innerHTML = ''; $('#welcome').classList.remove('gone'); toast('Chat cleared');
  };

  window.OrbitApp = {
    show, openScope, toast, escapeHtml, md, ICONS,
    get scope() { return scope; }, get settings() { return settings; },
    busy: (id) => !!busyMap[id],
    send: (text) => { openScope('main').then(() => { show('chat'); api.send(text, []); }); },
    compose: (text, attach) => { openScope('main').then(() => { show('chat'); input.value = text; input.dispatchEvent(new Event('input')); input.focus(); input.setSelectionRange(text.length, text.length); if (attach) $('#fileInput').click(); }); },
  };

  // ---------- boot ----------
  (async function boot() {
    settings = await api.getSettings();
    applyTheme(settings.theme);
    applyName(assistantName(settings)); applyInterface(settings.interfaceStyle);
    if (window.OrbitVoice && window.OrbitCompanion) OrbitVoice.onVoice((m) => { if (m.type === 'win_boundary') OrbitCompanion.boundary(); });
    if ($('#cmpTalk')) $('#cmpTalk').onclick = () => startLive();
    greeting();
    syncWake();
    renderThread(await api.getThread());
    scrollDown(true);
    if (!settings.hasKey) {
      const el = newTurn(); $('.thinking', el).remove();
      $('.body', el).insertAdjacentHTML('beforeend', `<div class="md"><p>Hi${settings.userName ? ' ' + escapeHtml(settings.userName) : ''}, I'm ${escapeHtml(N())}. Give me a brain first: add your base URL, API key and model in Settings, and I'm ready.</p></div><div style="margin-top:10px"><button class="primary sm" id="goSetup">Open Settings</button></div>`);
      $('#goSetup').onclick = () => show('settings');
      $('#welcome').classList.remove('gone');
    }
    document.body.classList.toggle('osint-on', !!settings.osintBeta);
    window.dispatchEvent(new CustomEvent('orbit-ready', { detail: settings }));
    // Orbit comes up by itself: it opens a call and speaks first (Settings → Live voice to turn off).
    setTimeout(() => {
      if (settings.autoCall === false || !window.OrbitLive || OrbitLive.on) return;
      if (document.visibilityState !== 'visible') return; // started hidden in the tray at sign-in
      OrbitLive.start();
    }, 2500);
    // Warm up Orbit's voice quietly once its files are on this laptop, so calls connect right away.
    setTimeout(async () => {
      try {
        if (!window.OrbitVoice || OrbitVoice.ready || !(await api.voice.cached())) return;
        if ((settings.liveEngine || 'orbit') !== 'orbit' && !settings.voiceReplies) return;
        OrbitVoice.ensure().catch(() => {});
      } catch {}
    }, 6000);
  })();
})();
