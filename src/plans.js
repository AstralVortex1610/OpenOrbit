// Orbit — pinned plans. A multi-step plan the agent makes (plan_set / plan_update) lives here, outside
// the chat history, so trimming old messages can never lose it. Every step of a lane that has an open
// plan gets it re-added at the end of the context.
const fs = require('fs');
const path = require('path');

const STATUSES = ['pending', 'in_progress', 'done', 'skipped'];
const MARK = { pending: '[ ]', in_progress: '[~]', done: '[x]', skipped: '[-]' };
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// Persistent scopes: the main chat and each project. Background tasks keep theirs in memory only.
const persistent = (scope) => scope === 'main' || /^proj-/.test(String(scope));

class Plans {
  constructor(dir) { this.file = dir ? path.join(dir, 'plans.json') : null; this.mem = new Map(); this.data = null; }
  _load() {
    if (this.data) return this.data;
    try { this.data = this.file ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; } catch { this.data = {}; }
    return this.data;
  }
  _save() { if (!this.file) return; try { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2)); fs.renameSync(this.file + '.tmp', this.file); } catch { try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch {} } }
  get(scope) { return persistent(scope) ? (this._load()[scope] || null) : (this.mem.get(scope) || null); }
  _put(scope, plan) {
    if (persistent(scope)) { const d = this._load(); if (plan) d[scope] = plan; else delete d[scope]; this._save(); }
    else if (plan) this.mem.set(scope, plan); else this.mem.delete(scope);
    return plan;
  }
  set(scope, { title, items }) {
    const list = (Array.isArray(items) ? items : []).map(x => (typeof x === 'string' ? { text: x } : x || {})).filter(x => clip(x.text, 300)).slice(0, 30);
    if (!list.length) { this._put(scope, null); return null; }
    return this._put(scope, { title: clip(title, 120) || 'Plan', updated: Date.now(), items: list.map((x, i) => ({ n: i + 1, text: clip(x.text, 300), status: STATUSES.includes(x.status) ? x.status : 'pending' })) });
  }
  // item: 1-based number or words from the item's text. status/text change it; add appends new items.
  update(scope, { item, status, text, add, note }) {
    const p = this.get(scope);
    if (!p) throw new Error('There is no plan yet. Make one with plan_set.');
    if (item !== undefined && item !== null && item !== '') {
      let it = null;
      const n = Number(item);
      if (Number.isFinite(n)) it = p.items.find(x => x.n === n);
      if (!it) { const w = String(item).toLowerCase(); it = p.items.find(x => x.text.toLowerCase().includes(w)); }
      if (!it) throw new Error(`No plan item "${item}". Items: ${p.items.map(x => x.n + '. ' + x.text).join('; ')}`);
      if (status) { if (!STATUSES.includes(status)) throw new Error('status is one of ' + STATUSES.join(', ')); it.status = status; }
      if (text) it.text = clip(text, 300);
      if (note !== undefined) it.note = clip(note, 200);
    }
    for (const a of (Array.isArray(add) ? add : add ? [add] : [])) if (clip(a, 300)) p.items.push({ n: p.items.length + 1, text: clip(a, 300), status: 'pending' });
    p.updated = Date.now();
    return this._put(scope, p);
  }
  clear(scope) { this._put(scope, null); }
  open(scope) { const p = this.get(scope); return !!(p && p.items.some(x => x.status === 'pending' || x.status === 'in_progress')); }
  // A finished plan is dropped when the next request starts in that scope.
  settle(scope) { const p = this.get(scope); if (p && !this.open(scope)) this.clear(scope); }
  static render(p) {
    if (!p) return '';
    const done = p.items.filter(x => x.status === 'done' || x.status === 'skipped').length;
    return `${p.title} (${done}/${p.items.length} done)\n` + p.items.map(x => `${MARK[x.status] || '[ ]'} ${x.n}. ${x.text}${x.note ? ` — ${x.note}` : ''}`).join('\n');
  }
}

module.exports = { Plans, PLAN_STATUSES: STATUSES };
