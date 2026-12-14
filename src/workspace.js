// Orbit — Workspace: a live, infinite board Orbit works on while you watch (cards, arrows, frames),
// ending with a plan: a checklist plus an auto-laid-out flowchart, also saved as markdown.
// Boards live in <userData>/workspaces/<id>.json. Every change Orbit makes is streamed to the
// renderer as an agent event { type: 'workspace', board, op, ... } so cards animate in as it works.
const fs = require('fs');
const path = require('path');

const TYPES = ['note', 'text', 'image', 'code', 'link', 'checklist', 'frame', 'step'];
const SIZE = { note: [220, 170], text: [320, 150], image: [320, 230], code: [420, 230], link: [300, 92], checklist: [280, 200], frame: [640, 420], step: [230, 78] };
const COLORS = ['sand', 'clay', 'sage', 'sky', 'plum', 'paper'];
const GAP = 60;
const LIMIT = { title: 200, text: 8000, items: 60 };

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const safeFile = (s) => String(s || 'Board').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Board';
const overlaps = (a, b, m = 0) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;

function normItems(items) {
  if (!items) return undefined;
  const arr = Array.isArray(items) ? items : String(items).split('\n');
  return arr.map(it => (typeof it === 'object' && it ? { text: clip(it.text ?? it.title ?? '', 300), done: !!it.done } : { text: clip(String(it).replace(/^\s*(?:[-*]\s+)?(?:\[[ xX]\]\s*)?/, ''), 300), done: /^\s*[-*]?\s*\[[xX]\]/.test(String(it)) }))
    .filter(it => it.text.trim()).slice(0, LIMIT.items);
}

class Workspaces {
  constructor({ dir, workDir, emit } = {}) {
    this.dir = path.join(dir, 'workspaces');
    this.workDir = workDir || dir;
    this.emit = emit || (() => {});
    this.cache = new Map();
    this.activeId = null;
    this.delay = 90; // ms between cards of one batch, so they arrive one by one
    fs.mkdirSync(this.dir, { recursive: true });
    Workspaces.instance = this;
  }

  // ---------- boards ----------
  _path(id) { if (!/^[a-z0-9]+$/i.test(String(id || ''))) throw new Error(`Bad board id ${id}`); return path.join(this.dir, `${id}.json`); }
  list() {
    let files = []; try { files = fs.readdirSync(this.dir).filter(f => f.endsWith('.json')); } catch {}
    return files.map(f => { try { const b = this.get(f.slice(0, -5)); return { id: b.id, name: b.name, updated: b.updated, created: b.created, cards: b.cards.length }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.updated - a.updated);
  }
  get(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    const b = JSON.parse(fs.readFileSync(this._path(id), 'utf8'));
    b.cards = Array.isArray(b.cards) ? b.cards : []; b.edges = Array.isArray(b.edges) ? b.edges : []; b.seq = b.seq || b.cards.length + b.edges.length;
    this.cache.set(id, b); return b;
  }
  has(id) { try { return !!this.get(id); } catch { return false; } }
  create(name) {
    const b = { id: uid(), name: clip(name || 'Untitled board', 80).trim() || 'Untitled board', created: Date.now(), updated: Date.now(), view: { x: 0, y: 0, z: 1 }, seq: 0, cards: [], edges: [] };
    this.cache.set(b.id, b); this.save(b); this.activeId = b.id;
    this.emit({ type: 'workspace', op: 'boards', board: b.id });
    return b;
  }
  save(b) {
    b.updated = Date.now();
    const p = this._path(b.id); const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(b)); fs.renameSync(tmp, p);
    return b;
  }
  rename(id, name) { const b = this.get(id); b.name = clip(name, 80).trim() || b.name; this.save(b); this.emit({ type: 'workspace', op: 'boards', board: id }); return b; }
  remove(id) {
    try { fs.unlinkSync(this._path(id)); } catch {}
    this.cache.delete(id); if (this.activeId === id) this.activeId = null;
    this.emit({ type: 'workspace', op: 'boards', board: id }); return true;
  }
  setActive(id) { if (id && this.has(id)) this.activeId = id; return this.activeId; }
  // The board a tool call means: the one given, else the one open, else the newest, else a new one.
  board(id, createName) {
    if (id && this.has(id)) { this.activeId = id; return this.get(id); }
    if (id) { const byName = this.list().find(b => b.name.toLowerCase() === String(id).toLowerCase()); if (byName) return this.board(byName.id); }
    if (this.activeId && this.has(this.activeId)) return this.get(this.activeId);
    const l = this.list(); if (l.length) { this.activeId = l[0].id; return this.get(l[0].id); }
    return this.create(createName || 'Untitled board');
  }
  card(b, id) { const c = b.cards.find(x => x.id === String(id)); if (!c) throw new Error(`No card ${id} on "${b.name}". Cards: ${b.cards.map(x => x.id).join(', ') || 'none'}.`); return c; }

  // ---------- placement ----------
  // Free spot for a w×h card: next to `near`, inside a frame, right of Orbit's newest card, or a new row.
  place(b, w, h, { near, frame } = {}) {
    const blocked = (r) => b.cards.some(c => c.id !== frame && overlaps(r, c, 24));
    const tryAt = (x, y) => { const r = { x: Math.round(x), y: Math.round(y), w, h }; return blocked(r) ? null : r; };
    if (frame) {
      const f = b.cards.find(c => c.id === frame && c.type === 'frame');
      if (f) {
        for (let y = f.y + 64; y + h <= f.y + f.h - 16; y += 40) for (let x = f.x + 24; x + w <= f.x + f.w - 16; x += 40) { const r = tryAt(x, y); if (r) return r; }
        return { x: f.x + 24, y: f.y + f.h + 24, w, h };
      }
    }
    if (near) { const n = b.cards.find(c => c.id === String(near)); if (n) for (const [x, y] of [[n.x + n.w + GAP, n.y], [n.x, n.y + n.h + GAP], [n.x - w - GAP, n.y], [n.x, n.y - h - GAP]]) { const r = tryAt(x, y); if (r) return r; } }
    if (!b.cards.length) return { x: 0, y: 0, w, h };
    const free = b.cards.filter(c => !c.frame);
    const last = free[free.length - 1]; // the newest card (cards keep their insertion order)
    if (last && last.type !== 'frame' && last.x + last.w + GAP + w <= 1500) { const r = tryAt(last.x + last.w + GAP, last.y); if (r) return r; }
    const minX = Math.min(...free.map(c => c.x), 0); const rowTop = last ? last.y : 0;
    const rowBottom = Math.max(...free.filter(c => c.y < rowTop + 400 && c.y + c.h > rowTop).map(c => c.y + c.h), rowTop);
    for (let y = rowBottom + GAP; ; y += 40) { const r = tryAt(minX, y); if (r) return r; if (y > rowBottom + 8000) return { x: minX, y, w, h }; }
  }

  // ---------- changes (Orbit's and the user's) ----------
  _card(b, spec, by) {
    const type = TYPES.includes(spec.type) ? spec.type : 'note';
    const [dw, dh] = SIZE[type];
    const items = type === 'checklist' ? (normItems(spec.items) || []) : normItems(spec.items);
    let h = num(spec.h, dh);
    if (type === 'checklist' && spec.h == null) h = Math.max(dh, 58 + (items.length || 1) * 30);
    if (type === 'code' && spec.h == null) h = Math.min(520, Math.max(110, 64 + String(spec.text || '').split('\n').length * 20));
    if ((type === 'note' || type === 'text') && spec.h == null) h = Math.min(420, Math.max(type === 'note' ? 150 : 110, (spec.title ? 64 : 40) + Math.ceil(String(spec.text || '').length / (type === 'note' ? 24 : 40)) * 22));
    const w = num(spec.w, dw);
    const frame = spec.frame ? String(spec.frame) : undefined;
    const pos = spec.x != null && spec.y != null ? { x: num(spec.x, 0), y: num(spec.y, 0) } : this.place(b, w, h, { near: spec.near, frame });
    const c = { id: spec.id && !b.cards.some(x => x.id === spec.id) ? String(spec.id) : `c${++b.seq}`, type, x: pos.x, y: pos.y, w, h, by: by || 'orbit', at: Date.now() };
    if (spec.title) c.title = clip(spec.title, LIMIT.title);
    if (spec.text != null) c.text = clip(spec.text, LIMIT.text);
    if (items) c.items = items;
    if (spec.src) c.src = clip(spec.src, 2000);
    if (spec.url) c.url = clip(spec.url, 2000);
    if (spec.lang) c.lang = clip(spec.lang, 20);
    if (spec.color) c.color = COLORS.includes(spec.color) ? spec.color : 'sand';
    else if (type === 'note') c.color = 'sand';
    if (frame) c.frame = frame;
    if (spec.group) c.group = String(spec.group);
    return c;
  }
  add(boardId, spec, by = 'orbit') {
    const b = this.board(boardId); const c = this._card(b, spec || {}, by);
    b.cards.push(c); this.save(b);
    this.emit({ type: 'workspace', op: 'add', board: b.id, card: c, by });
    return c;
  }
  async addMany(boardId, specs, by = 'orbit') {
    const out = [];
    for (const s of specs) { out.push(this.add(boardId, s, by)); if (this.delay && specs.length > 1) await new Promise(r => setTimeout(r, this.delay)); }
    return out;
  }
  update(boardId, id, patch = {}, by = 'orbit') {
    const b = this.board(boardId); const c = this.card(b, id);
    const dx = patch.x != null ? num(patch.x, c.x) - c.x : 0; const dy = patch.y != null ? num(patch.y, c.y) - c.y : 0;
    for (const k of ['x', 'y', 'w', 'h']) if (patch[k] != null) c[k] = num(patch[k], c[k]);
    for (const k of ['title', 'text', 'src', 'url', 'lang']) if (patch[k] != null) c[k] = clip(patch[k], k === 'text' ? LIMIT.text : 2000);
    if (patch.color) c.color = COLORS.includes(patch.color) ? patch.color : c.color;
    if (patch.items != null) c.items = normItems(patch.items);
    if (patch.check != null && c.items) { const i = num(patch.check, -1); if (c.items[i]) c.items[i].done = patch.done !== false; }
    if (patch.type && TYPES.includes(patch.type)) c.type = patch.type;
    // Moving a frame carries what is inside it.
    if (c.type === 'frame' && (dx || dy)) for (const k of b.cards) if (k.frame === c.id) { k.x += dx; k.y += dy; }
    c.at = Date.now(); if (by === 'orbit') c.by = 'orbit';
    this.save(b);
    this.emit({ type: 'workspace', op: 'update', board: b.id, card: c, by, moved: c.type === 'frame' && (dx || dy) ? b.cards.filter(k => k.frame === c.id) : undefined });
    return c;
  }
  removeCard(boardId, id, by = 'orbit') {
    const b = this.board(boardId); const c = this.card(b, id);
    const gone = new Set([c.id, ...b.cards.filter(k => k.frame === c.id).map(k => k.id)]);
    b.cards = b.cards.filter(k => !gone.has(k.id)); b.edges = b.edges.filter(e => !gone.has(e.from) && !gone.has(e.to));
    this.save(b); this.emit({ type: 'workspace', op: 'remove', board: b.id, ids: [...gone], by });
    return [...gone];
  }
  connect(boardId, from, to, label, by = 'orbit', extra = {}) {
    const b = this.board(boardId); this.card(b, from); this.card(b, to);
    const dup = b.edges.find(e => e.from === String(from) && e.to === String(to));
    if (dup) { if (label != null) dup.label = clip(label, 80); this.save(b); this.emit({ type: 'workspace', op: 'edge', board: b.id, edge: dup, by }); return dup; }
    const e = { id: `e${++b.seq}`, from: String(from), to: String(to), by, ...extra };
    if (label) e.label = clip(label, 80);
    b.edges.push(e); this.save(b);
    this.emit({ type: 'workspace', op: 'edge', board: b.id, edge: e, by });
    return e;
  }
  disconnect(boardId, edgeId, by = 'orbit') { const b = this.board(boardId); b.edges = b.edges.filter(e => e.id !== edgeId); this.save(b); this.emit({ type: 'workspace', op: 'unedge', board: b.id, id: edgeId, by }); }
  clear(boardId, by = 'orbit') {
    const b = this.board(boardId); const n = b.cards.length; b.cards = []; b.edges = []; this.save(b);
    this.emit({ type: 'workspace', op: 'clear', board: b.id, by }); return n;
  }
  setView(boardId, view) { const b = this.get(boardId); b.view = { x: num(view.x, 0), y: num(view.y, 0), z: Math.min(3, Math.max(0.15, num(view.z, 1))) }; this.save(b); return b.view; }
  // A change the user made on the board (already shown in their window, so it isn't echoed back).
  userOp(boardId, op = {}) {
    const silent = this.emit; this.emit = () => {};
    try {
      if (op.op === 'add') return this.add(boardId, op.card || {}, 'user');
      if (op.op === 'update') return this.update(boardId, op.id, op.patch || {}, 'user');
      if (op.op === 'remove') return this.removeCard(boardId, op.id, 'user');
      if (op.op === 'connect') return this.connect(boardId, op.from, op.to, op.label, 'user');
      if (op.op === 'unedge') return this.disconnect(boardId, op.id, 'user');
      if (op.op === 'view') return this.setView(boardId, op.view || {});
      throw new Error('Unknown op ' + op.op);
    } finally { this.emit = silent; }
  }

  // ---------- what Orbit sees ----------
  contextText(b, max = 4000) {
    if (!b.cards.length) return `Board "${b.name}" (id ${b.id}) is empty.`;
    const lines = b.cards.map(c => {
      const body = c.items ? c.items.map(i => `[${i.done ? 'x' : ' '}] ${i.text}`).join('; ') : (c.text || c.url || c.src || '');
      return `- ${c.id} ${c.type}${c.by === 'user' ? ' (by user)' : ''}${c.frame ? ` in ${c.frame}` : ''} @${c.x},${c.y}${c.title ? ` "${c.title}"` : ''}: ${String(body).replace(/\s+/g, ' ').slice(0, 220)}`;
    });
    const edges = b.edges.map(e => `${e.from}→${e.to}${e.label ? ` (${e.label})` : ''}`).join(', ');
    return `Board "${b.name}" (id ${b.id}), ${b.cards.length} cards:\n${lines.join('\n')}${edges ? `\nArrows: ${edges}` : ''}`.slice(0, max);
  }

  // ---------- wrap-up: checklist + flowchart in a frame, and a markdown copy ----------
  static layoutSteps(steps, opt = {}) {
    const W = opt.w || SIZE.step[0]; const H = opt.h || SIZE.step[1]; const HX = opt.hx || 46; const VY = opt.vy || 64;
    const list = (steps || []).filter(s => s && (s.title || s.text || typeof s === 'string')).slice(0, 40).map((s, i) => typeof s === 'string' ? { title: s } : { ...s })
      .map((s, i) => ({ ...s, key: String(s.id || `s${i + 1}`), title: clip(s.title || s.text, 120), detail: clip(s.detail || '', 400) }));
    const byKey = new Map(list.map(s => [s.key, s]));
    const resolve = (ref) => {
      if (ref == null) return null; const r = String(ref).trim();
      if (byKey.has(r)) return r;
      if (/^\d+$/.test(r) && list[Number(r) - 1]) return list[Number(r) - 1].key;
      const t = list.find(s => s.title.toLowerCase() === r.toLowerCase()); return t ? t.key : null;
    };
    const anyDeps = list.some(s => s.after && [].concat(s.after).length);
    const parents = new Map(list.map((s, i) => [s.key, anyDeps ? [].concat(s.after || []).map(resolve).filter(k => k && k !== s.key) : (i ? [list[i - 1].key] : [])]));
    // Longest-path layering (Kahn); anything left in a cycle goes one layer further down.
    const layer = new Map(); const indeg = new Map(list.map(s => [s.key, parents.get(s.key).length]));
    const kids = new Map(list.map(s => [s.key, []])); for (const [k, ps] of parents) for (const p of ps) kids.get(p).push(k);
    const q = list.filter(s => !indeg.get(s.key)).map(s => s.key); q.forEach(k => layer.set(k, 0));
    while (q.length) { const k = q.shift(); for (const c of kids.get(k)) { layer.set(c, Math.max(layer.get(c) || 0, layer.get(k) + 1)); indeg.set(c, indeg.get(c) - 1); if (!indeg.get(c)) q.push(c); } }
    let maxL = Math.max(-1, ...layer.values());
    for (const s of list) if (!layer.has(s.key)) layer.set(s.key, ++maxL);
    maxL = Math.max(0, ...layer.values());
    const rows = Array.from({ length: maxL + 1 }, () => []);
    for (const s of list) rows[layer.get(s.key)].push(s.key);
    // Order each row by where its parents sit, to keep arrows from crossing.
    const xIndex = new Map();
    rows.forEach((row, li) => {
      if (li) row.sort((a, b) => { const m = (k) => { const ps = parents.get(k).filter(p => xIndex.has(p)); return ps.length ? ps.reduce((s, p) => s + xIndex.get(p), 0) / ps.length : 1e9; }; return m(a) - m(b); });
      row.forEach((k, i) => xIndex.set(k, i - (row.length - 1) / 2));
    });
    const widest = Math.max(...rows.map(r => r.length), 1);
    const width = widest * W + (widest - 1) * HX;
    const nodes = [];
    rows.forEach((row, li) => {
      const rw = row.length * W + (row.length - 1) * HX; const x0 = (width - rw) / 2;
      row.forEach((k, i) => { const s = byKey.get(k); nodes.push({ key: k, title: s.title, detail: s.detail, x: Math.round(x0 + i * (W + HX)), y: li * (H + VY), w: W, h: H, layer: li }); });
    });
    const edges = []; for (const [k, ps] of parents) for (const p of ps) edges.push({ from: p, to: k });
    return { nodes, edges, width, height: rows.length * H + (rows.length - 1) * VY, order: list.map(s => s.key) };
  }

  async wrapup(boardId, { title, summary, checklist, steps } = {}) {
    const b = this.board(boardId);
    // Replace an earlier plan on this board instead of stacking copies.
    const old = b.cards.find(c => c.type === 'frame' && c.group === 'plan');
    if (old) { const gone = new Set([old.id, ...b.cards.filter(k => k.frame === old.id).map(k => k.id)]); b.cards = b.cards.filter(k => !gone.has(k.id)); b.edges = b.edges.filter(e => !gone.has(e.from) && !gone.has(e.to)); this.save(b); this.emit({ type: 'workspace', op: 'remove', board: b.id, ids: [...gone], by: 'orbit' }); }
    const items = normItems(checklist) || [];
    const lay = Workspaces.layoutSteps(steps || []);
    if (!lay.nodes.length && !items.length) throw new Error('Give the plan some steps or checklist items.');
    const PAD = 32; const HEAD = 92; const CW = 300;
    const chkH = items.length ? 58 + items.length * 30 : 0;
    const chartX = items.length ? PAD + CW + 56 : PAD;
    const fw = chartX + lay.width + PAD; const fh = HEAD + Math.max(chkH, lay.height) + PAD;
    const content = b.cards.filter(c => !c.frame);
    const fx = content.length ? Math.max(...content.map(c => c.x + c.w)) + 140 : 0;
    const fy = content.length ? Math.min(...content.map(c => c.y)) : 0;
    const planTitle = clip(title || `${b.name}: plan`, 120);
    const frame = this.add(b.id, { type: 'frame', title: planTitle, text: clip(summary || '', 600), x: fx, y: fy, w: Math.max(fw, 520), h: fh, group: 'plan' });
    const made = [frame];
    if (items.length) made.push(this.add(b.id, { type: 'checklist', title: 'Checklist', items, x: fx + PAD, y: fy + HEAD, w: CW, h: chkH, frame: frame.id, group: 'plan' }));
    const ids = new Map();
    for (const n of lay.nodes) {
      const c = this.add(b.id, { type: 'step', title: n.title, text: n.detail, x: fx + chartX + n.x, y: fy + HEAD + n.y, w: n.w, h: n.h, frame: frame.id, group: 'plan' });
      ids.set(n.key, c.id); made.push(c);
      if (this.delay) await new Promise(r => setTimeout(r, Math.min(60, this.delay)));
    }
    for (const e of lay.edges) this.connect(b.id, ids.get(e.from), ids.get(e.to), null, 'orbit', { kind: 'flow' });
    const file = this.writePlan(b, { title: planTitle, summary, items, lay });
    b.planFile = file; this.save(b);
    this.emit({ type: 'workspace', op: 'wrapup', board: b.id, frame: frame.id, file });
    return { frame, cards: made, file, layout: lay };
  }
  writePlan(b, { title, summary, items, lay }) {
    const dir = path.join(this.workDir, 'workspaces'); fs.mkdirSync(dir, { recursive: true });
    const byKey = new Map(lay.nodes.map(n => [n.key, n]));
    const num = new Map(lay.order.map((k, i) => [k, i + 1]));
    const q = (s) => String(s).replace(/"/g, "'").replace(/[\[\]{}()<>|]/g, ' ').trim();
    let md = `# ${title}\n\n`;
    if (summary) md += `${summary}\n\n`;
    if (items.length) md += `## Checklist\n\n${items.map(i => `- [${i.done ? 'x' : ' '}] ${i.text}`).join('\n')}\n\n`;
    if (lay.nodes.length) {
      md += `## Steps\n\n${lay.order.map(k => { const n = byKey.get(k); const deps = lay.edges.filter(e => e.to === k).map(e => num.get(e.from)); return `${num.get(k)}. **${n.title}**${n.detail ? ` — ${n.detail}` : ''}${deps.length && !(deps.length === 1 && deps[0] === num.get(k) - 1) ? ` _(after ${deps.join(', ')})_` : ''}`; }).join('\n')}\n\n`;
      md += `## Flowchart\n\n\`\`\`mermaid\nflowchart TD\n${lay.order.map(k => `  ${k}["${q(byKey.get(k).title)}"]`).join('\n')}\n${lay.edges.map(e => `  ${e.from} --> ${e.to}`).join('\n')}\n\`\`\`\n`;
    }
    md += `\n_From the Orbit workspace "${b.name}", ${new Date().toLocaleString('en-IN')}._\n`;
    const file = path.join(dir, `${safeFile(b.name)} - plan.md`);
    fs.writeFileSync(file, md);
    return file;
  }
}

// ---------- chat from the board ----------
// The board's composer talks to the main agent, with the board as context.
function sendFromBoard(agent, ws, boardId, text, { wrapup = false } = {}) {
  const b = ws.board(boardId); ws.activeId = b.id;
  const ask = wrapup
    ? 'Wrap up this workspace session now. Call workspace_wrapup once with: a short title, a one-line summary, a checklist of the concrete decisions and to-dos, and the plan as ordered steps (use "after" for steps that depend on others or run in parallel). Base it on everything on the board and in this conversation. Then give the headline in a line.'
    : String(text || '').trim();
  if (!ask) return false;
  const ctx = `[Workspace: the user is on the board "${b.name}" (id ${b.id}) and wrote this from its composer. Put your work ON the board with workspace_* tools as you go (notes, checklists, code, links, frames, arrows), keep the chat reply short.\n${ws.contextText(b, 3000)}]`;
  const display = wrapup ? 'Wrap up this session' : ask;
  if (agent.mainBusy) { agent.forwardToMain(`${display}\n${ctx}`, 'workspace'); return 'forwarded'; }
  agent.queue.push({ type: 'user', text: `${ask}\n\n${ctx}`, display, source: 'app' });
  agent._drain();
  return true;
}

// ---------- agent tools ----------
const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const CARD_PROPS = {
  type: { type: 'string', enum: TYPES.filter(t => t !== 'step'), description: 'note (sticky), text, image (src: file path or URL), code, link (url), checklist (items), frame (a titled area that groups cards).' },
  title: { type: 'string' },
  text: { type: 'string', description: 'Body text (markdown-ish), or the code for a code card.' },
  items: { type: 'array', items: { type: 'string' }, description: 'Checklist items. Start one with "[x] " if done.' },
  src: { type: 'string' }, url: { type: 'string' }, lang: { type: 'string' },
  color: { type: 'string', enum: COLORS },
  near: { type: 'string', description: 'Card id to place it next to. Omit x/y and Orbit finds a free spot.' },
  frame: { type: 'string', description: 'Frame card id to put it inside.' },
  x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' },
};
const SCHEMAS = [
  fn('workspace_add', 'Put cards on the Workspace board (a live canvas the user watches while you work). One card, or several with cards:[...]. Returns their ids for workspace_connect/update.', { board: { type: 'string', description: 'Board id or name. Default: the open board (a new one if none).' }, ...CARD_PROPS, cards: { type: 'array', items: { type: 'object', properties: CARD_PROPS }, description: 'Several cards at once, in order.' } }),
  fn('workspace_update', 'Change a card on the Workspace board: text, title, items, position, size, colour. check=<item index> ticks a checklist item.', { board: { type: 'string' }, id: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' }, items: { type: 'array', items: { type: 'string' } }, check: { type: 'number' }, done: { type: 'boolean' }, color: { type: 'string', enum: COLORS }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' }, remove: { type: 'boolean', description: 'Delete the card instead.' } }, ['id']),
  fn('workspace_connect', 'Draw an arrow between two cards on the Workspace board.', { board: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } }, ['from', 'to']),
  fn('workspace_clear', 'Remove every card and arrow from a Workspace board. Only when the user asks to start over.', { board: { type: 'string' } }),
  fn('workspace_read', 'See what is on a Workspace board now, including notes the user added. Without board: lists boards and reads the open one.', { board: { type: 'string' } }),
  fn('workspace_wrapup', 'Finish a Workspace session with a plan: a checklist summary plus an auto-laid-out flowchart of the steps, placed as a frame on the board and saved as markdown.', {
    board: { type: 'string' }, title: { type: 'string' }, summary: { type: 'string', description: 'One or two lines: the decision / outcome.' },
    checklist: { type: 'array', items: { type: 'string' }, description: 'Concrete to-dos and decisions.' },
    steps: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, detail: { type: 'string' }, after: { type: 'array', items: { type: 'string' }, description: 'ids (or 1-based numbers) of steps this one follows. Omit everywhere for a straight sequence.' } }, required: ['title'] } },
  }, ['steps']),
];
const PROMPT = `
# Workspace
- The Workspace (rail) is a live infinite board. When the user is on it, or asks you to brainstorm, map, plan or lay out something visually, work ON the board with workspace_add (note, text, image, code, link, checklist, frame), workspace_connect for arrows, workspace_update to revise. Add cards as you go so they watch it build; keep chat replies short.
- workspace_read shows the board, including stickies the user added. When they say "wrap up", call workspace_wrapup: a checklist plus ordered steps (with "after" for branches) become a flowchart frame and a markdown plan.`;

function buildWorkspaceTools(agent) {
  const ws = () => agent.workspaces || Workspaces.instance;
  const desc = (c) => `${c.id} (${c.type}${c.title ? ` "${c.title.slice(0, 40)}"` : ''} at ${c.x},${c.y})`;
  return {
    async workspace_add(a = {}) {
      const w = ws(); const b = w.board(a.board, a.title);
      const specs = Array.isArray(a.cards) && a.cards.length ? a.cards : [a];
      const made = await w.addMany(b.id, specs.map(s => { const { board, cards, ...rest } = s; return rest; }));
      return `Added to "${b.name}": ${made.map(desc).join(', ')}.`;
    },
    async workspace_update(a = {}) {
      const w = ws(); const b = w.board(a.board);
      if (a.remove) { const gone = w.removeCard(b.id, a.id); return `Removed ${gone.join(', ')}.`; }
      const { board, id, remove, ...patch } = a; const c = w.update(b.id, id, patch); return `Updated ${desc(c)}.`;
    },
    async workspace_connect({ board, from, to, label } = {}) { const w = ws(); const b = w.board(board); const e = w.connect(b.id, from, to, label); return `Arrow ${e.id}: ${e.from} → ${e.to}${e.label ? ` (${e.label})` : ''}.`; },
    async workspace_clear({ board } = {}) { const w = ws(); const b = w.board(board); const n = w.clear(b.id); return `Cleared "${b.name}" (${n} cards).`; },
    async workspace_read({ board } = {}) {
      const w = ws(); const l = w.list(); const b = w.board(board);
      return `${w.contextText(b, 8000)}\n\nBoards: ${l.map(x => `${x.name} (${x.id}, ${x.cards} cards)`).join('; ') || 'none'}`;
    },
    async workspace_wrapup(a = {}) {
      const w = ws(); const b = w.board(a.board); const r = await w.wrapup(b.id, a);
      return `Plan placed on "${b.name}" as frame ${r.frame.id} (${r.layout.nodes.length} steps, ${r.layout.edges.length} arrows) and saved to ${r.file}. Tell the user in a line.`;
    },
  };
}

// IPC for the renderer's Workspace view.
function registerIpc(ipcMain, agent, ws) {
  const h = (ch, f) => ipcMain.handle(ch, async (_e, ...a) => { try { return await f(...a); } catch (e) { return { error: e.message }; } });
  h('workspace:list', () => ws.list());
  h('workspace:get', (id) => ws.get(id));
  h('workspace:create', (name) => ws.create(name));
  h('workspace:rename', (id, name) => ws.rename(id, name));
  h('workspace:delete', (id) => ws.remove(id));
  h('workspace:active', (id) => ws.setActive(id));
  h('workspace:op', (id, op) => ws.userOp(id, op));
  h('workspace:send', (id, text) => sendFromBoard(agent, ws, id, text));
  h('workspace:wrapup', (id) => sendFromBoard(agent, ws, id, '', { wrapup: true }));
  h('workspace:openPlan', (id) => { const b = ws.get(id); if (b.planFile && fs.existsSync(b.planFile)) { require('electron').shell.openPath(b.planFile); return true; } return false; });
}

module.exports = { registerIpc, Workspaces, sendFromBoard, buildWorkspaceTools, SCHEMAS, PROMPT, TYPES, SIZE };
