// Orbit — canvas kit (v0.14 Study Mode): small SVG toolkit for exact visuals in chat cards:
// function graphs (with parameter-sweep animation), bar/line/pie charts and flowcharts with a
// simple layered auto-layout. Specs arrive already checked and sampled by src/study.js, so this
// file only draws numbers. No libraries, works offline.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    let style = '';
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      // Theme colours are CSS variables, so cards follow a theme switch; attributes can't take var().
      if ((k === 'stroke' || k === 'fill') && /^var\(/.test(String(v))) { style += `${k}:${v};`; continue; }
      if (k === 'style') { style += v + ';'; continue; }
      n.setAttribute(k, v);
    }
    if (style) n.setAttribute('style', style);
    if (parent) parent.appendChild(n);
    return n;
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Colour names the model may use. Three palettes: the chalk board, and charts on dark or light.
  const PALETTES = {
    board: { ink: '#efe7da', white: '#ffffff', muted: '#9d958a', accent: '#ec8b5a', orange: '#f0a86e', yellow: '#f2d36c', green: '#93d6a0', teal: '#6fd3c7', blue: '#86b6ee', purple: '#bba2f4', pink: '#f4a0bf', red: '#f27d6c' },
    dark: { ink: '#f3eee6', white: '#ffffff', muted: '#9a9286', accent: '#e07a48', orange: '#e4a270', yellow: '#e8c35a', green: '#7fc48f', teal: '#5fc0b4', blue: '#74a6e0', purple: '#a98fe6', pink: '#e48aab', red: '#e06b5a' },
    light: { ink: '#2b2723', white: '#2b2723', muted: '#857a6d', accent: '#c4673a', orange: '#c9803f', yellow: '#b8901d', green: '#3f8f55', teal: '#2a8f86', blue: '#3a72b8', purple: '#7356c2', pink: '#c0507c', red: '#c2463a' },
  };
  const mode = () => (/light/.test(document.documentElement.getAttribute('data-theme') || '') ? 'light' : 'dark');
  const color = (c, pal) => {
    if (/^#/.test(String(c || ''))) return c;
    if (pal) { const p = PALETTES[pal]; return p[c] || p.ink; }
    return `var(--ck-${PALETTES.dark[c] ? c : 'ink'})`;
  };

  // Nice tick values for an axis.
  function ticks(a, b, n = 6) {
    const span = b - a; if (!(span > 0)) return [a];
    const raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => span / s <= n) || 10 * mag;
    const out = []; for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(+v.toPrecision(10));
    return out;
  }
  const fmt = (v) => { const a = Math.abs(v); if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(1); return String(+v.toPrecision(6)); };

  function katexHTML(tex, display) {
    try { if (window.katex) return window.katex.renderToString(String(tex), { displayMode: !!display, throwOnError: false, strict: 'ignore', output: 'html' }); } catch {}
    return `<code>${esc(tex)}</code>`;
  }

  // ---------------- graph ----------------
  // opts.frame: which frame of an animation to draw. Returns { svg, setFrame }.
  function graph(spec, opts = {}) {
    const W = 640, H = 410, M = { l: 52, r: 18, t: 34, b: 46 };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ck-svg ck-graph', role: 'img', 'aria-label': spec.title || 'Graph' });
    const [x0, x1] = spec.x, [y0, y1] = spec.y;
    const X = (x) => M.l + (x - x0) / (x1 - x0) * (W - M.l - M.r);
    const Y = (y) => H - M.b - (y - y0) / (y1 - y0) * (H - M.t - M.b);
    const id = 'ck' + Math.random().toString(36).slice(2, 8);
    const clip = el('clipPath', { id: id + 'c' }, el('defs', {}, svg)); el('rect', { x: M.l, y: M.t, width: W - M.l - M.r, height: H - M.t - M.b }, clip);
    const grid = el('g', { class: 'ck-grid' }, svg);
    for (const t of ticks(x0, x1, 8)) { el('line', { x1: X(t), x2: X(t), y1: M.t, y2: H - M.b }, grid); el('text', { x: X(t), y: H - M.b + 16, 'text-anchor': 'middle', class: 'ck-tick' }, grid).textContent = fmt(t); }
    for (const t of ticks(y0, y1, 6)) { el('line', { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t) }, grid); el('text', { x: M.l - 6, y: Y(t) + 4, 'text-anchor': 'end', class: 'ck-tick' }, grid).textContent = fmt(t); }
    const axes = el('g', { class: 'ck-axes' }, svg);
    const ax = y0 <= 0 && y1 >= 0 ? Y(0) : H - M.b, ay = x0 <= 0 && x1 >= 0 ? X(0) : M.l;
    el('line', { x1: M.l, x2: W - M.r, y1: ax, y2: ax }, axes); el('line', { x1: ay, x2: ay, y1: M.t, y2: H - M.b }, axes);
    el('text', { x: M.l + (W - M.l - M.r) / 2, y: H - 8, 'text-anchor': 'middle', class: 'ck-axlabel' }, axes).textContent = spec.xlabel || 'x';
    const yc = M.t + (H - M.t - M.b) / 2;
    el('text', { x: 14, y: yc, transform: `rotate(-90 14 ${yc})`, 'text-anchor': 'middle', class: 'ck-axlabel' }, axes).textContent = spec.ylabel || 'y';
    const plot = el('g', { 'clip-path': `url(#${id}c)` }, svg);
    const pathFor = (ys) => {
      const n = ys.length - 1, span = y1 - y0; let d = '', pen = false, prev = null;
      ys.forEach((y, i) => {
        if (y === null || !Number.isFinite(y)) { pen = false; prev = null; return; }
        if (prev !== null && Math.abs(y - prev) > span * 1.5) pen = false; // asymptote: lift the pen
        const px = X(x0 + (x1 - x0) * i / n).toFixed(2), py = Y(Math.max(y0 - span * 3, Math.min(y1 + span * 3, y))).toFixed(2);
        d += (pen ? 'L' : 'M') + px + ' ' + py; pen = true; prev = y;
      });
      return d;
    };
    const lines = spec.functions.map(f => el('path', { d: pathFor(f.ys || f.frames[0]), class: 'ck-fn', stroke: color(f.color), fill: 'none' }, plot));
    for (const p of spec.points || []) {
      const g = el('g', { class: 'ck-pt' }, svg);
      el('circle', { cx: X(p.x), cy: Y(p.y), r: 4.5, fill: color(p.color) }, g);
      if (p.label) el('text', { x: X(p.x) + 8, y: Y(p.y) - 8, class: 'ck-ptlabel' }, g).textContent = p.label;
    }
    // legend
    // Legend in a row above the plot, so it never sits on a curve.
    const lg = el('g', { class: 'ck-legend' }, svg); let lx = M.l;
    for (const f of spec.functions) {
      const g = el('g', {}, lg);
      const txt = /=/.test(f.label) ? f.label : 'y = ' + f.label;
      el('line', { x1: lx, x2: lx + 18, y1: 14, y2: 14, stroke: color(f.color), 'stroke-width': 3, 'stroke-linecap': 'round' }, g);
      el('text', { x: lx + 24, y: 18, class: 'ck-legtext' }, g).textContent = txt;
      lx += 24 + txt.length * 7 + 22;
    }
    const setFrame = (k) => { spec.functions.forEach((f, i) => { if (f.frames) lines[i].setAttribute('d', pathFor(f.frames[Math.max(0, Math.min(f.frames.length - 1, k))])); }); };
    if (opts.frame !== undefined) setFrame(opts.frame);
    return { svg, setFrame };
  }

  // ---------------- charts ----------------
  function chart(spec) {
    const W = 640, H = 380;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ck-svg ck-chart', role: 'img', 'aria-label': spec.title || 'Chart' });
    const series = spec.series, labels = spec.labels;
    const multi = series.length > 1;
    if (spec.chart === 'pie') {
      const vals = series[0].values.map(v => Math.max(0, v || 0)); const sum = vals.reduce((a, b) => a + b, 0) || 1;
      const cx = 220, cy = H / 2, r = 140;
      const pal = ['accent', 'blue', 'green', 'purple', 'orange', 'pink', 'teal', 'yellow', 'red', 'muted'];
      let a = -Math.PI / 2;
      vals.forEach((v, i) => {
        const da = v / sum * Math.PI * 2; if (!da) return;
        const c = color(i === 0 && series[0].color !== 'accent' ? series[0].color : pal[i % pal.length]);
        const a2 = a + da, large = da > Math.PI ? 1 : 0;
        const d = da >= Math.PI * 2 - 1e-6 ? `M${cx} ${cy - r}A${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r}Z` : `M${cx} ${cy}L${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}A${r} ${r} 0 ${large} 1 ${cx + r * Math.cos(a2)} ${cy + r * Math.sin(a2)}Z`;
        el('path', { d, fill: c, class: 'ck-slice' }, svg);
        if (da > 0.25) { const m = a + da / 2; el('text', { x: cx + r * 0.62 * Math.cos(m), y: cy + r * 0.62 * Math.sin(m) + 4, 'text-anchor': 'middle', class: 'ck-slicepct' }, svg).textContent = Math.round(v / sum * 100) + '%'; }
        const ly = 40 + i * 24;
        el('rect', { x: 400, y: ly - 11, width: 14, height: 14, rx: 3, fill: c }, svg);
        el('text', { x: 422, y: ly, class: 'ck-legtext' }, svg).textContent = `${labels[i] || ''} · ${fmt(v)}`;
        a = a2;
      });
      return { svg };
    }
    const M = { l: 56, r: 18, t: multi ? 34 : 18, b: 56 };
    const all = series.flatMap(s => s.values).filter(v => v !== null);
    let lo = Math.min(0, ...all), hi = Math.max(0, ...all); if (hi === lo) hi = lo + 1;
    const tk = ticks(lo, hi, 6); lo = Math.min(lo, tk[0]); hi = Math.max(hi, tk[tk.length - 1]);
    const Y = (v) => H - M.b - (v - lo) / (hi - lo) * (H - M.t - M.b);
    const grid = el('g', { class: 'ck-grid' }, svg);
    for (const t of tk) { el('line', { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t) }, grid); el('text', { x: M.l - 6, y: Y(t) + 4, 'text-anchor': 'end', class: 'ck-tick' }, grid).textContent = fmt(t); }
    el('line', { x1: M.l, x2: W - M.r, y1: Y(0), y2: Y(0), class: 'ck-base' }, svg);
    const n = labels.length, slot = (W - M.l - M.r) / Math.max(1, n);
    const rot = n > 8 || labels.some(l => l.length * 6.5 > slot);
    labels.forEach((l, i) => {
      const x = M.l + slot * (i + 0.5);
      const t = el('text', { x, y: H - M.b + 16, 'text-anchor': rot ? 'end' : 'middle', class: 'ck-tick', transform: rot ? `rotate(-35 ${x} ${H - M.b + 16})` : null }, svg);
      t.textContent = l.length > 16 ? l.slice(0, 15) + '…' : l;
    });
    if (spec.chart === 'line') {
      series.forEach((s) => {
        let d = '', pen = false;
        s.values.forEach((v, i) => { if (v === null) { pen = false; return; } d += (pen ? 'L' : 'M') + (M.l + slot * (i + 0.5)) + ' ' + Y(v); pen = true; });
        el('path', { d, stroke: color(s.color), class: 'ck-fn', fill: 'none' }, svg);
        s.values.forEach((v, i) => { if (v !== null) el('circle', { cx: M.l + slot * (i + 0.5), cy: Y(v), r: 3.5, fill: color(s.color) }, svg); });
      });
    } else {
      const bw = Math.min(46, slot * 0.72 / series.length);
      series.forEach((s, k) => s.values.forEach((v, i) => {
        if (v === null) return;
        const x = M.l + slot * (i + 0.5) - bw * series.length / 2 + bw * k;
        const y = Math.min(Y(v), Y(0)), h = Math.abs(Y(v) - Y(0));
        el('rect', { x: x + 1, y, width: bw - 2, height: Math.max(1, h), rx: 3, fill: color(s.color), class: 'ck-bar' }, svg);
        if (!multi && n <= 14) el('text', { x: x + bw / 2, y: v >= 0 ? y - 5 : y + h + 13, 'text-anchor': 'middle', class: 'ck-barval' }, svg).textContent = fmt(v);
      }));
    }
    if (multi) { let lx = M.l; series.forEach(s => { el('rect', { x: lx, y: 10, width: 12, height: 12, rx: 3, fill: color(s.color) }, svg); const t = el('text', { x: lx + 17, y: 20, class: 'ck-legtext' }, svg); t.textContent = s.name; lx += 30 + s.name.length * 7; }); }
    if (spec.ylabel) el('text', { x: 14, y: M.t + (H - M.t - M.b) / 2, transform: `rotate(-90 14 ${M.t + (H - M.t - M.b) / 2})`, 'text-anchor': 'middle', class: 'ck-axlabel' }, svg).textContent = spec.ylabel;
    if (spec.xlabel) el('text', { x: M.l + (W - M.l - M.r) / 2, y: H - 6, 'text-anchor': 'middle', class: 'ck-axlabel' }, svg).textContent = spec.xlabel;
    return { svg };
  }

  // ---------------- flowchart: layered layout ----------------
  function wrap(text, max = 18) {
    const words = String(text).split(/\s+/); const lines = []; let cur = '';
    for (const w of words) { if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
    if (cur) lines.push(cur);
    return lines.slice(0, 4);
  }
  function layout(spec) {
    const nodes = spec.nodes.map(n => ({ ...n, lines: wrap(n.label, n.shape === 'diamond' ? 14 : 20) }));
    const byId = new Map(nodes.map(n => [n.id, n]));
    const out = new Map(nodes.map(n => [n.id, []])), inn = new Map(nodes.map(n => [n.id, []]));
    // Drop back edges (cycles) for layering with a DFS.
    const state = new Map(), forward = [];
    const dfs = (id) => { state.set(id, 1); for (const e of spec.edges.filter(e => e.from === id)) { const s = state.get(e.to); if (s === 1) { e.back = true; continue; } forward.push(e); if (!s) dfs(e.to); } state.set(id, 2); };
    for (const n of nodes) if (!state.get(n.id)) dfs(n.id);
    for (const e of forward) { out.get(e.from).push(e.to); inn.get(e.to).push(e.from); }
    const layer = new Map();
    const lay = (id, seen = new Set()) => { if (layer.has(id)) return layer.get(id); if (seen.has(id)) return 0; seen.add(id); const l = inn.get(id).length ? Math.max(...inn.get(id).map(p => lay(p, seen) + 1)) : 0; layer.set(id, l); return l; };
    nodes.forEach(n => lay(n.id));
    const layers = []; for (const n of nodes) (layers[layer.get(n.id)] = layers[layer.get(n.id)] || []).push(n);
    // Barycentre ordering, down then up.
    const pos = new Map(); layers.forEach(L => L.forEach((n, i) => pos.set(n.id, i)));
    for (let pass = 0; pass < 4; pass++) {
      const order = pass % 2 ? [...layers.keys()].reverse() : [...layers.keys()];
      for (const li of order) {
        const L = layers[li]; if (!L) continue;
        const nb = (n) => (pass % 2 ? out.get(n.id) : inn.get(n.id));
        L.forEach(n => { const ps = nb(n).map(id => pos.get(id)); n._b = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : pos.get(n.id); });
        L.sort((a, b) => a._b - b._b); L.forEach((n, i) => pos.set(n.id, i));
      }
    }
    const LR = spec.direction === 'LR';
    for (const n of nodes) { n.w = Math.max(...n.lines.map(l => l.length)) * 7.4 + 30; n.h = n.lines.length * 17 + 18; if (n.shape === 'diamond') { n.w *= 1.45; n.h *= 1.5; } }
    const gapMain = LR ? 70 : 56, gapCross = 26;
    const mainSize = layers.map(L => Math.max(...(L || []).map(n => (LR ? n.w : n.h)), 0));
    const crossSize = layers.map(L => (L || []).reduce((a, n) => a + (LR ? n.h : n.w), 0) + gapCross * Math.max(0, (L || []).length - 1));
    const maxCross = Math.max(...crossSize, 0);
    let m = 20;
    layers.forEach((L, li) => {
      let c = 20 + (maxCross - crossSize[li]) / 2;
      for (const n of L || []) {
        const cm = m + mainSize[li] / 2;
        if (LR) { n.cx = cm; n.cy = c + n.h / 2; c += n.h + gapCross; } else { n.cy = cm; n.cx = c + n.w / 2; c += n.w + gapCross; }
      }
      m += mainSize[li] + gapMain;
    });
    const W = LR ? m - gapMain + 20 : maxCross + 40, H = LR ? maxCross + 40 : m - gapMain + 20;
    return { nodes, byId, W: Math.max(W, 200), H: Math.max(H, 120), LR };
  }
  function flow(spec) {
    const L = layout(spec);
    const svg = el('svg', { viewBox: `0 0 ${L.W} ${L.H}`, class: 'ck-svg ck-flow', role: 'img', 'aria-label': spec.title || 'Flowchart' });
    const mid = 'ckm' + Math.random().toString(36).slice(2, 8);
    const mk = el('marker', { id: mid, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, el('defs', {}, svg));
    el('path', { d: 'M0 0L10 5L0 10z', class: 'ck-arrowhead' }, mk);
    const edges = el('g', { class: 'ck-edges' }, svg);
    const edgeLabels = el('g', {}, svg);
    for (const e of spec.edges) {
      const a = L.byId.get(e.from), b = L.byId.get(e.to); if (!a || !b) continue;
      let d, lx, ly;
      if (a === b) { const x = a.cx + a.w / 2, y = a.cy; d = `M${x} ${y - 8}C${x + 40} ${y - 30} ${x + 40} ${y + 30} ${x} ${y + 8}`; lx = x + 34; ly = y; }
      else if (L.LR) {
        const back = b.cx <= a.cx;
        const x1 = back ? a.cx : a.cx + a.w / 2, y1 = back ? a.cy - a.h / 2 : a.cy, x2 = back ? b.cx : b.cx - b.w / 2, y2 = back ? b.cy - b.h / 2 : b.cy;
        d = back ? `M${x1} ${y1}C${x1} ${y1 - 60} ${x2} ${y2 - 60} ${x2} ${y2}` : `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`;
        lx = (x1 + x2) / 2; ly = back ? Math.min(y1, y2) - 46 : (y1 + y2) / 2 - 6;
      } else {
        const back = b.cy <= a.cy;
        const x1 = back ? a.cx + a.w / 2 : a.cx, y1 = back ? a.cy : a.cy + a.h / 2, x2 = back ? b.cx + b.w / 2 : b.cx, y2 = back ? b.cy : b.cy - b.h / 2;
        d = back ? `M${x1} ${y1}C${x1 + 70} ${y1} ${x2 + 70} ${y2} ${x2} ${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
        lx = back ? Math.max(x1, x2) + 52 : (x1 + x2) / 2; ly = (y1 + y2) / 2;
      }
      el('path', { d, class: 'ck-edge', fill: 'none', 'marker-end': `url(#${mid})` }, edges);
      if (e.label) {
        const g = el('g', {}, edgeLabels); const w = e.label.length * 6.6 + 12;
        el('rect', { x: lx - w / 2, y: ly - 10, width: w, height: 18, rx: 9, class: 'ck-elabelbg' }, g);
        el('text', { x: lx, y: ly + 3, 'text-anchor': 'middle', class: 'ck-elabel' }, g).textContent = e.label;
      }
    }
    const ng = el('g', { class: 'ck-nodes' }, svg);
    for (const n of L.nodes) {
      const g = el('g', { class: 'ck-node' }, ng); const c = color(n.color);
      const x = n.cx - n.w / 2, y = n.cy - n.h / 2;
      if (n.shape === 'diamond') el('polygon', { points: `${n.cx},${y} ${x + n.w},${n.cy} ${n.cx},${y + n.h} ${x},${n.cy}`, stroke: c, class: 'ck-nodebox', style: `--c:${c}` }, g);
      else el('rect', { x, y, width: n.w, height: n.h, rx: n.shape === 'round' ? n.h / 2 : 8, stroke: c, class: 'ck-nodebox', style: `--c:${c}` }, g);
      n.lines.forEach((l, i) => { el('text', { x: n.cx, y: n.cy + (i - (n.lines.length - 1) / 2) * 17 + 4.5, 'text-anchor': 'middle', class: 'ck-nodetext' }, g).textContent = l; });
    }
    return { svg };
  }

  window.CanvasKit = { el, esc, color, PALETTES, mode, ticks, fmt, katexHTML, graph, chart, flow, layout };
})();
