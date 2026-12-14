// Orbit — whiteboard (v0.14 Study Mode). Plays a lesson spec from whiteboard_show on a dark board:
// each step draws its strokes by hand (rough.js shapes, revealed stroke by stroke) while its caption
// plays word by word underneath. Play / pause / replay / step back and forward, and expand.
// The spec is already checked by src/study.js (board 1000 x 600, colours are names or #hex).
(function () {
  const K = window.CanvasKit;
  const el = K.el;
  const BW = 1000, BH = 600;
  const C = (c) => K.color(c, 'board');
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % 2147483646 + 1; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);

  // Caption time: about how long it takes to read it out loud.
  const captionMs = (t) => clamp(900 + String(t || '').length * 52, 1800, 14000);

  function makeOp(svg, layers, op, seed) {
    const rc = window.rough ? window.rough.svg(svg) : null;
    const col = C(op.color);
    const base = { stroke: col, strokeWidth: 2.4, roughness: 1.3, bowing: 1.4, seed, preserveVertices: false };
    const fillOpts = (f) => (f ? { fill: C(f), fillStyle: 'hachure', hachureGap: 7, fillWeight: 1.4, hachureAngle: -41 } : {});
    const g = el('g', { class: 'wb-op wb-' + op.type });
    let mode = 'stroke', node = null, extra = [];
    const rough = (fn) => { if (!rc) return null; const n = fn(rc); g.appendChild(n); return n; };
    const arrowHead = (x, y, ang, s = 16) => {
      rough(r => r.line(x, y, x - s * Math.cos(ang - 0.45), y - s * Math.sin(ang - 0.45), { ...base, roughness: 0.9 }));
      rough(r => r.line(x, y, x - s * Math.cos(ang + 0.45), y - s * Math.sin(ang + 0.45), { ...base, roughness: 0.9 }));
    };
    const handText = (x, y, text, size, cls = 'wb-text') => { const t = el('text', { x, y, class: cls, fill: col, 'font-size': size }, g); t.textContent = text; return t; };
    switch (op.type) {
      case 'text': mode = 'write'; node = handText(op.x, op.y, op.text, op.size); break;
      case 'label': {
        mode = 'write'; node = handText(op.x, op.y, op.text, op.size, 'wb-text wb-label');
        if (op.at) {
          const w = op.text.length * op.size * 0.43;
          const sx = op.at[0] >= op.x + w / 2 ? op.x + w + 8 : op.x - 8, sy = op.y - op.size * 0.3;
          const [ex, ey] = op.at, mx = (sx + ex) / 2, my = (sy + ey) / 2 - Math.min(40, Math.abs(ex - sx) * 0.15);
          const lg = el('g', {}, g); const r0 = rc && rc.curve([[sx, sy], [mx, my], [ex, ey]], { ...base, strokeWidth: 1.6, roughness: 0.8 }); if (r0) lg.appendChild(r0);
          if (rc) { const ang = Math.atan2(ey - my, ex - mx); lg.appendChild(rc.line(ex, ey, ex - 11 * Math.cos(ang - 0.5), ey - 11 * Math.sin(ang - 0.5), { ...base, strokeWidth: 1.6, roughness: 0.6 })); lg.appendChild(rc.line(ex, ey, ex - 11 * Math.cos(ang + 0.5), ey - 11 * Math.sin(ang + 0.5), { ...base, strokeWidth: 1.6, roughness: 0.6 })); }
          extra.push(lg);
        }
        break;
      }
      case 'math': {
        mode = 'write';
        const fo = el('foreignObject', { x: op.x, y: op.y - op.size * 1.15, width: Math.max(60, BW - op.x), height: op.size * 2.6 }, g);
        const div = document.createElement('div'); div.className = 'wb-math'; div.style.color = col; div.style.fontSize = op.size + 'px';
        div.innerHTML = K.katexHTML(op.tex, false); fo.appendChild(div); node = div;
        break;
      }
      case 'arrow': {
        const [x1, y1] = op.from, [x2, y2] = op.to;
        const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        const mx = (x1 + x2) / 2 - dy / len * op.bend, my = (y1 + y2) / 2 + dx / len * op.bend;
        if (op.dashed) mode = 'fade';
        rough(r => (op.bend ? r.curve([[x1, y1], [mx, my], [x2, y2]], { ...base, strokeLineDash: op.dashed ? [9, 8] : undefined }) : r.line(x1, y1, x2, y2, { ...base, strokeLineDash: op.dashed ? [9, 8] : undefined })));
        arrowHead(x2, y2, Math.atan2(y2 - (op.bend ? my : y1), x2 - (op.bend ? mx : x1)));
        if (op.label) { const t = el('text', { x: mx + (dy / len) * 14, y: my - (dx / len) * 14 - 4, class: 'wb-text wb-label', fill: col, 'font-size': 30, 'text-anchor': 'middle' }, el('g', {}, g)); t.textContent = op.label; extra.push(t.parentNode); }
        break;
      }
      case 'line': if (op.dashed) mode = 'fade'; rough(r => r.line(op.from[0], op.from[1], op.to[0], op.to[1], { ...base, strokeLineDash: op.dashed ? [9, 8] : undefined })); break;
      case 'circle': rough(r => r.circle(op.x, op.y, op.r * 2, { ...base, ...fillOpts(op.fill) })); break;
      case 'ellipse': rough(r => r.ellipse(op.x, op.y, op.rx * 2, op.ry * 2, { ...base, ...fillOpts(op.fill) })); break;
      case 'rect': rough(r => r.rectangle(op.x, op.y, op.w, op.h, { ...base, ...fillOpts(op.fill) })); break;
      case 'polygon': rough(r => r.polygon(op.points, { ...base, ...fillOpts(op.fill) })); break;
      case 'curve': rough(r => r.curve(op.points, base)); break;
      case 'dots': mode = 'pop'; for (const [x, y] of op.points) rough(r => r.circle(x, y, op.r * 2, { ...base, strokeWidth: 1.8, roughness: 0.7 })); break;
      case 'star': {
        const pts = []; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? op.r * 0.45 : op.r; pts.push([op.x + rr * Math.cos(a), op.y + rr * Math.sin(a)]); }
        rough(r => r.polygon(pts, base)); break;
      }
      case 'check': { const s = op.size; rough(r => r.linearPath([[op.x - s * 0.5, op.y], [op.x - s * 0.12, op.y + s * 0.4], [op.x + s * 0.55, op.y - s * 0.45]], { ...base, strokeWidth: 3.2 })); break; }
      case 'cross': { const s = op.size / 2; rough(r => r.line(op.x - s, op.y - s, op.x + s, op.y + s, { ...base, strokeWidth: 3 })); rough(r => r.line(op.x + s, op.y - s, op.x - s, op.y + s, { ...base, strokeWidth: 3 })); break; }
      case 'underline': rough(r => r.curve([[op.x, op.y], [op.x + op.w * 0.5, op.y + 3], [op.x + op.w, op.y - 1]], { ...base, strokeWidth: 2.6, roughness: 0.7 })); break;
      case 'highlight': {
        // A marker swash behind text: one fat translucent stroke, slightly wavy.
        const y = op.y + op.h / 2, p = el('path', { d: `M${op.x} ${y + 2}C${op.x + op.w * 0.3} ${y - 3} ${op.x + op.w * 0.7} ${y + 4} ${op.x + op.w} ${y - 1}`, stroke: col, 'stroke-width': op.h, 'stroke-linecap': 'round', fill: 'none', class: 'wb-marker' }, g);
        node = p; mode = 'stroke';
        break;
      }
    }
    (op.type === 'highlight' ? layers.under : layers.over).appendChild(g);
    // Prepare strokes for drawing: every path in the group gets a dash it can grow along.
    const paths = [...g.querySelectorAll('path')].filter(p => !(op.type === 'math'));
    const items = paths.map(p => {
      const solidFill = p.getAttribute('stroke') === 'none' || (p.getAttribute('fill') && p.getAttribute('fill') !== 'none' && !p.getAttribute('stroke'));
      let L = 0; try { L = p.getTotalLength(); } catch {}
      if (!solidFill && L > 0 && mode !== 'fade') { p.style.strokeDasharray = `${L} ${L}`; p.style.strokeDashoffset = L; }
      return { p, L: solidFill ? 0 : L, solid: solidFill };
    });
    const total = items.reduce((a, i) => a + i.L, 0);
    let dur;
    if (mode === 'write') dur = clamp((op.text || op.tex || '').length * (op.type === 'math' ? 38 : 48), 350, 2400) + (extra.length ? 380 : 0);
    else if (mode === 'pop') dur = clamp(op.points.length * 90, 300, 1600);
    else if (mode === 'fade') dur = 500;
    else dur = clamp(total / 1.1, 280, 1900);
    const textNodes = mode === 'write' ? (op.type === 'math' ? [node] : [node]) : [];
    const set = (p) => {
      g.style.visibility = p > 0 ? 'visible' : 'hidden';
      if (mode === 'write') {
        const tp = extra.length ? clamp(p / 0.78, 0, 1) : p;
        for (const n of textNodes) { const v = (1 - ease(tp)) * 100; n.style.clipPath = tp >= 1 ? 'none' : `inset(-30% ${v}% -40% -4%)`; }
        const lp = extra.length ? clamp((p - 0.7) / 0.3, 0, 1) : 1;
        for (const x of extra) { x.style.opacity = lp > 0 ? 1 : 0; for (const pth of x.querySelectorAll('path')) { let L = pth.__L; if (L === undefined) { try { L = pth.__L = pth.getTotalLength(); } catch { L = pth.__L = 0; } pth.style.strokeDasharray = `${L} ${L}`; } pth.style.strokeDashoffset = L * (1 - lp); } }
        for (const it of items.filter(i => !extra.some(x => x.contains(i.p)))) it.p.style.strokeDashoffset = 0;
        return;
      }
      if (mode === 'fade') { g.style.opacity = ease(p); return; }
      if (mode === 'pop') { const kids = [...g.children]; kids.forEach((k, i) => { const q = clamp(p * kids.length - i, 0, 1); k.style.opacity = q; for (const it of items) if (k.contains(it.p) && it.L) it.p.style.strokeDashoffset = it.L * (1 - q); }); return; }
      for (const x of extra) x.style.opacity = p >= 0.85 ? 1 : 0;
      // Strokes one after another, by length, like a pen.
      let left = ease(p) * total;
      for (const it of items) {
        if (it.solid) { it.p.style.opacity = p >= 1 ? 1 : p * 0.9; continue; }
        const d = clamp(left, 0, it.L); left -= it.L;
        it.p.style.strokeDashoffset = it.L - d;
      }
    };
    set(0);
    return { g, dur, set };
  }

  function create(spec, { autoplay = true } = {}) {
    const card = document.createElement('div');
    card.className = 'wb-card';
    card.innerHTML = `
      <div class="wb-head"><div class="wb-titles"><div class="wb-kicker">Whiteboard${spec.subject ? ' · ' + K.esc(spec.subject) : ''}${spec.chapter ? ' · ' + K.esc(spec.chapter) : ''}</div><div class="wb-title">${K.esc(spec.title)}</div>${spec.subtitle ? `<div class="wb-sub">${K.esc(spec.subtitle)}</div>` : ''}</div>
        <button class="wb-ic wb-expand" title="Expand"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button></div>
      <div class="wb-board"><div class="wb-stage"></div></div>
      <div class="wb-caption"><span class="wb-stepno"></span><span class="wb-words"></span></div>
      <div class="wb-bar">
        <button class="wb-ic" data-a="replay" title="Replay"><svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.5h4.5"/></svg></button>
        <button class="wb-ic" data-a="prev" title="Previous step"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
        <button class="wb-ic wb-play" data-a="play" title="Play / pause"><svg class="i-play" viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg><svg class="i-pause" viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg></button>
        <button class="wb-ic" data-a="next" title="Next step"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
        <div class="wb-dots"></div>
        <button class="wb-speed" data-a="speed" title="Speed">1×</button>
      </div>`;
    const stage = card.querySelector('.wb-stage');
    const svg = el('svg', { viewBox: `0 0 ${BW} ${BH}`, class: 'wb-svg', preserveAspectRatio: 'xMidYMid meet' });
    stage.appendChild(svg);
    const layers = { under: el('g', {}, svg), over: el('g', {}, svg) };
    const words = card.querySelector('.wb-words'), stepno = card.querySelector('.wb-stepno'), dots = card.querySelector('.wb-dots');
    const steps = spec.steps.map((s, i) => ({ caption: s.caption, ops: [], i }));
    dots.innerHTML = steps.map((_, i) => `<i data-i="${i}"></i>`).join('');
    let built = false, cur = 0, t = 0, playing = false, raf = 0, last = 0, speed = 1, done = false;

    function build() {
      if (built) return; built = true;
      spec.steps.forEach((s, i) => {
        let at = 0;
        steps[i].ops = s.ops.map((op, j) => { const o = makeOp(svg, layers, op, hash(`${spec.title}|${i}|${j}`)); o.start = at; at += o.dur + 110; return o; });
        steps[i].drawMs = at;
        steps[i].capMs = captionMs(s.caption);
        steps[i].ms = Math.max(at, steps[i].capMs) + 500;
      });
    }
    function caption(i, ms) {
      const s = steps[i];
      if (words.dataset.step !== String(i)) {
        words.dataset.step = String(i);
        words.innerHTML = String(s.caption || '').split(/\s+/).filter(Boolean).map(w => `<span>${K.esc(w)} </span>`).join('');
        stepno.textContent = `${i + 1}/${steps.length}`;
        [...dots.children].forEach((d, k) => { d.classList.toggle('on', k === i); d.classList.toggle('past', k < i); });
      }
      const spans = words.children, lead = 250, per = (s.capMs - lead) / Math.max(1, spans.length);
      for (let k = 0; k < spans.length; k++) spans[k].classList.toggle('said', ms >= lead + k * per);
    }
    function apply(stepChanged) {
      if (stepChanged) steps.forEach((s, i) => { if (i !== cur) s.ops.forEach(o => o.set(i < cur ? 1 : 0)); });
      const s = steps[cur];
      for (const o of s.ops) o.set(clamp((t - o.start) / o.dur, 0, 1));
      caption(cur, t);
    }
    function setPlaying(p) {
      playing = p; card.classList.toggle('playing', p);
      if (p) { if (done) { cur = 0; t = 0; done = false; apply(true); } last = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); }
      else cancelAnimationFrame(raf);
    }
    function tick(now) {
      if (!playing) return;
      t += (now - last) * speed; last = now;
      if (t >= steps[cur].ms) {
        if (cur < steps.length - 1) { cur++; t = 0; apply(true); }
        else { t = steps[cur].ms; apply(false); done = true; card.classList.add('done'); setPlaying(false); return; }
      } else apply(false);
      raf = requestAnimationFrame(tick);
    }
    const go = (i, play) => { build(); cur = clamp(i, 0, steps.length - 1); t = 0; done = false; card.classList.remove('done'); apply(true); if (play) setPlaying(true); };
    const finish = () => { build(); setPlaying(false); cur = steps.length - 1; t = steps[cur].ms; apply(true); done = true; card.classList.add('done'); };
    card.querySelector('.wb-bar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a;
      if (a === 'play') { build(); setPlaying(!playing); }
      else if (a === 'replay') go(0, true);
      else if (a === 'prev') go(t > 600 ? cur : cur - 1, playing);
      else if (a === 'next') { if (cur < steps.length - 1) go(cur + 1, playing); else finish(); }
      else if (a === 'speed') { speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : speed === 2 ? 0.75 : 1; b.textContent = speed + '×'; }
    });
    dots.addEventListener('click', (e) => { const d = e.target.closest('i'); if (d) go(+d.dataset.i, playing); });
    card.querySelector('.wb-expand').onclick = () => { card.classList.toggle('wb-full'); document.body.classList.toggle('wb-has-full', card.classList.contains('wb-full')); };
    card.addEventListener('keydown', (e) => { if (e.key === 'Escape' && card.classList.contains('wb-full')) card.querySelector('.wb-expand').click(); });

    // Draw only once the card is in the page (stroke lengths need layout) and the hand font is in.
    const start = () => {
      const fonts = document.fonts && document.fonts.load ? Promise.all([document.fonts.load('28px Caveat'), document.fonts.load('700 28px Caveat')]).catch(() => {}) : Promise.resolve();
      fonts.then(() => { build(); if (autoplay) go(0, true); else finish(); });
    };
    const mo = new MutationObserver(() => { if (card.isConnected) { mo.disconnect(); start(); } });
    requestAnimationFrame(() => { if (card.isConnected) start(); else mo.observe(document.body, { childList: true, subtree: true }); });

    card._wb = {
      // For tests and screenshots: jump to a moment without playing.
      seek(step, ms) { build(); setPlaying(false); cur = clamp(step, 0, steps.length - 1); t = ms; done = false; card.classList.remove('done'); apply(true); },
      finish, play: () => setPlaying(true), pause: () => setPlaying(false), get state() { return { step: cur, t, playing, done, steps: steps.length, ms: steps.map(s => s.ms) }; },
    };
    return card;
  }

  window.Whiteboard = { create, captionMs };
})();
