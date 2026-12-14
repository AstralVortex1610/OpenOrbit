// Orbit — Study Mode in the renderer (v0.14): the Study / Work switch in the composer (remembered
// per conversation: main chat and each project), and the cards the study tools put in the chat
// (whiteboard lessons and canvas graphs, charts, flowcharts, images, animations).
(function () {
  const K = window.CanvasKit;
  let scope = 'main';
  const key = (s) => 'orbit.study.' + (s || 'main');
  const isOn = (s = scope) => { try { return localStorage.getItem(key(s)) === '1'; } catch { return false; } };
  const set = (on, s = scope) => { try { localStorage.setItem(key(s), on ? '1' : '0'); } catch {} paint(); };

  // ---------------- the switch ----------------
  let sw = null;
  function mount() {
    const form = document.getElementById('composer'); if (!form || sw) return;
    sw = document.createElement('button');
    sw.type = 'button'; sw.className = 'study-switch'; sw.id = 'studySwitch';
    sw.setAttribute('role', 'switch');
    sw.title = 'Study mode: short, checked answers, maths computed before it is shown, says when it isn\'t sure';
    sw.innerHTML = '<span class="ss-opt ss-work">Work</span><span class="ss-opt ss-study"><svg viewBox="0 0 16 16"><path d="M1.5 5.5 8 2.5l6.5 3L8 8.5z"/><path d="M4 7v3.2c1.2 1.1 2.5 1.6 4 1.6s2.8-.5 4-1.6V7M14.5 5.5v4"/></svg>Study</span><span class="ss-knob"></span>';
    sw.onclick = () => { set(!isOn()); document.getElementById('input')?.focus(); };
    const anchor = document.getElementById('modelChip') || document.getElementById('liveBtn');
    anchor ? form.insertBefore(sw, anchor) : form.appendChild(sw);
    paint();
  }
  function paint() {
    if (!sw) return;
    const on = isOn();
    sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on ? 'true' : 'false');
    document.body.classList.toggle('study-on', on);
    const input = document.getElementById('input');
    if (input) {
      if (on) { if (!input.dataset.workPh) input.dataset.workPh = input.placeholder; input.placeholder = 'Study mode: ask anything, answers are checked…'; }
      else if (input.dataset.workPh) { input.placeholder = input.dataset.workPh; delete input.dataset.workPh; }
    }
  }
  function setScope(s) { scope = s || 'main'; const input = document.getElementById('input'); if (input) delete input.dataset.workPh; paint(); }
  const opts = () => (isOn() ? { study: true } : undefined);

  // ---------------- cards ----------------
  function shell(kind, title, sub) {
    const c = document.createElement('div');
    c.className = 'cv-card cv-' + kind;
    c.innerHTML = `<div class="cv-head"><span class="cv-ic">${ICON[kind] || ICON.graph}</span><div class="cv-titles"><b>${K.esc(title || LABEL[kind] || 'Canvas')}</b>${sub ? `<span>${K.esc(sub)}</span>` : ''}</div><button class="cv-btn cv-expand" title="Expand"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div><div class="cv-body"></div>`;
    c.querySelector('.cv-expand').onclick = () => { c.classList.toggle('cv-full'); document.body.classList.toggle('wb-has-full', c.classList.contains('cv-full')); };
    return c;
  }
  const LABEL = { graph: 'Graph', chart: 'Chart', flow: 'Flowchart', image: 'Image', animation: 'Animation' };
  const ICON = {
    graph: '<svg viewBox="0 0 16 16"><path d="M2 13.5h12M2.5 14V2"/><path d="M3 11c2-6 4-7 5-4s3 2 5-4"/></svg>',
    animation: '<svg viewBox="0 0 16 16"><path d="M2 13.5h12M2.5 14V2"/><path d="M3 11c2-6 4-7 5-4s3 2 5-4"/><path d="M11 9.5v3l2.5-1.5z"/></svg>',
    chart: '<svg viewBox="0 0 16 16"><path d="M2 14h12M4 13V8M7.3 13V4M10.6 13V7M13.6 13V10"/></svg>',
    flow: '<svg viewBox="0 0 16 16"><rect x="5" y="1.5" width="6" height="3.5" rx="1"/><rect x="1.5" y="11" width="5" height="3.5" rx="1"/><rect x="9.5" y="11" width="5" height="3.5" rx="1"/><path d="M8 5v3M4 11V8h8v3"/></svg>',
    image: '<svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><circle cx="5.5" cy="6.5" r="1.3"/><path d="M2 12l4-3.5 3 2.5 2-1.5 3 2.5"/></svg>',
  };
  function canvasCard(spec) {
    const kind = spec.kind;
    const c = shell(kind, spec.title, kind === 'chart' ? (spec.chart || 'bar') + ' chart' : LABEL[kind]);
    const body = c.querySelector('.cv-body');
    try {
      if (kind === 'graph') body.appendChild(K.graph(spec).svg);
      else if (kind === 'chart') body.appendChild(K.chart(spec).svg);
      else if (kind === 'flow') body.appendChild(K.flow(spec).svg);
      else if (kind === 'image') { const img = document.createElement('img'); img.className = 'cv-img'; img.src = spec.src; img.alt = spec.caption || spec.title || ''; body.appendChild(img); }
      else if (kind === 'animation') {
        const g = K.graph(spec, { frame: 0 }); body.appendChild(g.svg);
        const p = spec.param, n = p.frames;
        const ctl = document.createElement('div'); ctl.className = 'cv-anim';
        ctl.innerHTML = `<button class="cv-btn cv-play" title="Play / pause"><svg class="i-play" viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg><svg class="i-pause" viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg></button><input type="range" min="0" max="${n - 1}" value="0" step="1" /><span class="cv-pval"></span>`;
        body.appendChild(ctl);
        const range = ctl.querySelector('input'), val = ctl.querySelector('.cv-pval');
        let k = 0, dir = 1, timer = 0;
        const show = (i) => { k = i; range.value = i; g.setFrame(i); val.textContent = `${p.name} = ${K.fmt(p.from + (p.to - p.from) * i / (n - 1))}`; };
        const stop = () => { clearInterval(timer); timer = 0; c.classList.remove('playing'); };
        const play = () => { stop(); c.classList.add('playing'); timer = setInterval(() => { if (!c.isConnected) return stop(); let nk = k + dir; if (nk >= n || nk < 0) { dir = -dir; nk = k + dir; } show(nk); }, 70); };
        ctl.querySelector('.cv-play').onclick = () => (timer ? stop() : play());
        range.oninput = () => { stop(); show(+range.value); };
        show(0);
        c._anim = { show, play, stop };
        setTimeout(play, 300);
      }
    } catch (e) { body.innerHTML = `<div class="cv-err">Couldn't draw this ${K.esc(kind)}: ${K.esc(e.message)}</div>`; }
    if (spec.caption) { const cap = document.createElement('div'); cap.className = 'cv-caption md'; cap.innerHTML = window.renderMarkdown ? window.renderMarkdown(spec.caption) : K.esc(spec.caption); c.appendChild(cap); }
    return c;
  }
  // A card from a tool result (live) or a saved tool message (history: no autoplay).
  function card(cardInfo, { history = false } = {}) {
    if (!cardInfo || !cardInfo.spec) return document.createElement('div');
    if (cardInfo.kind === 'whiteboard') return window.Whiteboard.create(cardInfo.spec, { autoplay: !history });
    return canvasCard(cardInfo.spec);
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const f = document.querySelector('.wb-full, .cv-full'); if (f) { f.classList.remove('wb-full', 'cv-full'); document.body.classList.remove('wb-has-full'); } } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.OrbitStudy = { isOn, set, setScope, opts, card, canvasCard, mount };
})();
