// Orbit — memory recall. Indexes every memory file (chunked by heading and paragraph / list item),
// ranks chunks for a query with BM25 keyword scoring, and, when the configured provider offers an
// embeddings endpoint, blends in embedding similarity. Keyword-only always works: embeddings are an
// optional boost that is skipped silently when unavailable.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STOP = new Set(('a an and are as at be been but by can could did do does doing for from had has have having he her him his how i if in into is it its just me my of on or our out over she so some than that the their them then there these they this those to too up us was we were what when where which while who whom why will with would you your yours yourself am also about after again all any because before being below between both down during each few further here more most no nor not off once only other own same should such through under until very can\'t don\'t i\'m i\'ve it\'s let\'s ok okay please thanks thank hi hello hey yes yeah want need tell know like get got make'
).split(/\s+/));

// Lowercase word pieces; letters and digits of any script. Short tokens are kept when they hold a
// digit (so "TS 2", "v2", "11A" still match) or are two letters (abbreviations like "ts", "ml").
function tokenize(text) {
  const out = [];
  const raw = String(text || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
  for (let t of raw) {
    if (t.length < 2 && !/\d/.test(t)) continue;
    if (STOP.has(t)) continue;
    out.push(stem(t));
  }
  return out;
}
// A light, conservative suffix strip so "exams"/"exam", "planning"/"plan", "studied"/"study" meet.
function stem(t) {
  if (t.length <= 4 || /\d/.test(t)) return t;
  if (t.endsWith('ies') && t.length > 5) return t.slice(0, -3) + 'y';
  if (t.endsWith('ied') && t.length > 5) return t.slice(0, -3) + 'y';
  if (t.endsWith('ing') && t.length > 6) { const b = t.slice(0, -3); return /(.)\1$/.test(b) ? b.slice(0, -1) : b; }
  if (t.endsWith('ed') && t.length > 5) { const b = t.slice(0, -2); return /(.)\1$/.test(b) ? b.slice(0, -1) : b; }
  if (t.endsWith('es') && /(ss|sh|ch|x|z)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith('s') && !t.endsWith('ss') && !t.endsWith('us') && !t.endsWith('is')) return t.slice(0, -1);
  return t;
}

// Split one markdown file into chunks: each paragraph, and each list item (with its indented lines),
// carries the heading path above it. Long paragraphs are cut at ~700 characters.
function chunkFile(name, text) {
  const chunks = [];
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const heads = [];
  let buf = [], startLine = 0;
  // Front matter is metadata, not content.
  let i0 = 0;
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) i0 = end + 1; }
  const flush = () => {
    const body = buf.join('\n').trim(); buf = [];
    if (!body) return;
    const heading = heads.filter(Boolean).join(' › ');
    for (let k = 0; k < body.length; k += 700) {
      const piece = body.length > 700 ? body.slice(k, k + 700) : body;
      chunks.push({ file: name, heading, text: piece, line: startLine + 1 });
      if (body.length <= 700) break;
    }
  };
  for (let i = i0; i < lines.length; i++) {
    const l = lines[i];
    const h = l.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flush(); heads.length = h[1].length - 1; heads[h[1].length - 1] = h[2].trim(); continue; }
    if (!l.trim()) { flush(); continue; }
    const item = /^\s{0,3}([-*+]|\d+[.)])\s+/.test(l);
    if (item && buf.length) flush(); // each list item stands alone
    if (!buf.length) startLine = i;
    buf.push(l);
  }
  flush();
  return chunks;
}

class MemoryIndex {
  // store: the Orbit Store (memoryDir, listMemory, readMemory). opts.embed: async (texts[]) => vectors[] | null
  constructor(store, opts = {}) {
    this.store = store;
    this.embed = opts.embed || null;
    this.cacheFile = opts.cacheFile || null; // vectors kept on disk so a restart doesn't re-embed everything
    this.sig = '';
    this.chunks = [];
    this.df = new Map();
    this.avgLen = 1;
    this.vecs = new Map(); // chunk key -> vector (filled lazily when embeddings work)
    if (this.cacheFile) { try { const j = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); for (const [k, v] of Object.entries(j.vecs || {})) this.vecs.set(k, v); this.cacheModel = j.model || ''; } catch {} }
    this.embedOk = null; // null unknown, true works, false unsupported
    this._embedding = null;
  }
  _signature() {
    try { return this.store.listMemory().map(f => `${f.name}:${f.size}:${Math.round(f.updated)}`).sort().join('|'); } catch { return ''; }
  }
  // Rebuild when any memory file changed (cheap: memory is small, and the signature is just stat data).
  refresh(force) {
    const sig = this._signature();
    if (!force && sig === this.sig && this.chunks.length) return this;
    this.sig = sig;
    const chunks = [];
    for (const f of this.store.listMemory()) {
      const text = this.store.readMemory(f.name);
      if (!text) continue;
      for (const c of chunkFile(f.name, text)) chunks.push(c);
    }
    this.df = new Map(); let total = 0;
    for (const c of chunks) {
      const fileWords = f2words(c.file);
      c.toks = [...tokenize(c.text), ...tokenize(c.heading), ...fileWords];
      c.len = c.toks.length || 1; total += c.len;
      c.tf = new Map(); for (const t of c.toks) c.tf.set(t, (c.tf.get(t) || 0) + 1);
      for (const t of c.tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
      c.key = crypto.createHash('sha1').update(c.file + '\n' + c.heading + '\n' + c.text).digest('hex').slice(0, 16);
    }
    this.chunks = chunks;
    this.avgLen = chunks.length ? total / chunks.length : 1;
    this._checkModel();
    if (this.embed && this.embedOk !== false) this._embedMissing();
    return this;
  }
  // BM25 over the chunks. Returns [{ file, heading, text, score, coverage, bm25 }], best first.
  keywordSearch(query, { limit = 8, files } = {}) {
    this.refresh();
    const q = [...new Set(tokenize(query))];
    if (!q.length || !this.chunks.length) return [];
    const N = this.chunks.length, k1 = 1.2, b = 0.75;
    const out = [];
    for (const c of this.chunks) {
      if (files && !files(c.file)) continue;
      let s = 0, hit = 0;
      for (const t of q) {
        const f = c.tf.get(t); if (!f) continue;
        hit++;
        const df = this.df.get(t) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.len / this.avgLen));
      }
      if (s > 0) out.push({ file: c.file, heading: c.heading, text: c.text, key: c.key, line: c.line, bm25: s, coverage: hit / q.length, score: s });
    }
    out.sort((a, b2) => b2.score - a.score);
    return out.slice(0, limit);
  }
  // Keyword plus (when available) embeddings. Never throws; falls back to keywords.
  async search(query, { limit = 8, files, timeoutMs = 1200 } = {}) {
    const kw = this.keywordSearch(query, { limit: Math.max(limit * 3, 20), files });
    let qv = null;
    // Only worth a network call once some memory has vectors; keywords answer instantly meanwhile.
    if (this.embed && this.embedOk !== false && this.vecs.size && String(query || '').trim()) {
      try {
        qv = await withTimeout(this.embed([String(query).slice(0, 2000)]).then(v => (v && v[0]) || null), timeoutMs);
        if (qv) this.embedOk = true;
      } catch (e) { if (e && e.unsupported) this.embedOk = false; qv = null; }
    }
    if (!qv || !this.vecs.size) return kw.slice(0, limit);
    const max = kw.length ? kw[0].bm25 : 1;
    const by = new Map(kw.map(h => [h.key, { ...h, score: 0.6 * (h.bm25 / max) }]));
    for (const c of this.chunks) {
      if (files && !files(c.file)) continue;
      const v = this.vecs.get(c.key); if (!v) continue;
      const cos = cosine(qv, v);
      const cur = by.get(c.key);
      if (cur) { cur.score += 0.4 * Math.max(0, cos); cur.cos = cos; }
      else if (cos >= 0.5) by.set(c.key, { file: c.file, heading: c.heading, text: c.text, key: c.key, line: c.line, bm25: 0, coverage: 0, cos, score: 0.4 * cos });
    }
    return [...by.values()].sort((a, b2) => b2.score - a.score).slice(0, limit);
  }
  // Vectors from another embeddings model mean nothing to this one: start over when it changes.
  _checkModel() {
    if (!this.embed || !this.embed.currentModel) return;
    const mk = this.embed.currentModel() || '';
    if (mk !== (this.cacheModel || '')) { this.vecs.clear(); this.cacheModel = mk; this.embedOk = mk ? null : false; }
  }
  // Embed chunks that have no vector yet, in the background, in batches.
  _embedMissing() {
    if (this._embedding) return this._embedding;
    const todo = this.chunks.filter(c => !this.vecs.has(c.key)).slice(0, 600);
    if (!todo.length) return null;
    this._embedding = (async () => {
      try {
        for (let i = 0; i < todo.length; i += 64) {
          const batch = todo.slice(i, i + 64);
          const vs = await this.embed(batch.map(c => `${c.file} ${c.heading}\n${c.text}`.slice(0, 2000)));
          if (!vs) { this.embedOk = false; return; }
          batch.forEach((c, k) => vs[k] && this.vecs.set(c.key, vs[k]));
          this.embedOk = true;
        }
        if (this.cacheFile) {
          const live = new Set(this.chunks.map(c => c.key));
          const keep = {}; for (const [k, v] of this.vecs) if (live.has(k)) keep[k] = v;
          try { fs.writeFileSync(this.cacheFile, JSON.stringify({ model: this.cacheModel || '', vecs: keep })); } catch {}
        }
      } catch (e) { if (e && e.unsupported) this.embedOk = false; }
      finally { this._embedding = null; }
    })();
    return this._embedding;
  }
}

function f2words(file) { return tokenize(String(file).replace(/\.md$/, '').replace(/[\/_.-]+/g, ' ')); }
function cosine(a, b) { let d = 0, x = 0, y = 0; for (let i = 0; i < a.length && i < b.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; } return x && y ? d / Math.sqrt(x * y) : 0; }
function withTimeout(p, ms) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); }

// Hits that are really about the query: they share at least half of its meaningful words, or a
// rare word of it, or (with embeddings) are close in meaning. Used to decide "memory has nothing".
function relevant(hits, query) {
  const q = new Set(tokenize(query));
  if (!q.size) return hits.filter(h => (h.cos || 0) >= 0.5);
  return hits.filter(h => (h.cos || 0) >= 0.5 || h.coverage >= 0.5 || (q.size >= 3 && h.coverage >= 0.34 && h.bm25 >= 2.5) || (q.size <= 2 && h.coverage > 0));
}

// The memory block put in front of the user's message: bounded by characters (~4 chars a token).
function formatHits(hits, maxChars = 8000) {
  const out = []; let used = 0;
  for (const h of hits) {
    const line = `- [${h.file}${h.heading ? ' › ' + h.heading : ''}] ${h.text.replace(/\n+/g, ' ').trim()}`;
    if (used + line.length > maxChars) { if (!out.length) out.push(line.slice(0, maxChars)); break; }
    out.push(line); used += line.length + 1;
  }
  return out.join('\n');
}

// Embeddings through the provider's OpenAI-compatible /embeddings endpoint. The model comes from
// settings.embedModel; when empty, a known default is tried for providers that have one. A provider
// without embeddings is remembered as unsupported (keyword-only from then on).
function makeEmbedder(getSettings, headers) {
  const dead = new Set();
  const pick = () => {
    const s = getSettings();
    const base = String(s.embedBaseUrl || s.baseUrl || '').replace(/\/+$/, '');
    const model = s.memoryEmbeddings === false || s.memoryEmbeddings === 'off' ? '' : s.embedModel || (/api\.openai\.com/.test(base) ? 'text-embedding-3-small' : /generativelanguage\.googleapis\.com/.test(base) ? 'gemini-embedding-001' : '');
    return { s, base, model, key: base + '|' + model };
  };
  const embed = async (texts) => {
    const { s, base, model, key } = pick();
    if (!model) { const e = new Error('embeddings off'); e.unsupported = true; throw e; }
    if (!base || !model || dead.has(key)) { const e = new Error('no embeddings'); e.unsupported = true; throw e; }
    const r = await fetch(base + '/embeddings', { method: 'POST', headers: headers({ ...s, baseUrl: base, apiKey: s.embedApiKey || s.apiKey }), body: JSON.stringify({ model, input: texts }) });
    if (!r.ok) {
      if ([400, 401, 403, 404, 405, 422, 501].includes(r.status)) { dead.add(key); const e = new Error('embeddings unsupported (HTTP ' + r.status + ')'); e.unsupported = true; throw e; }
      throw new Error('embeddings HTTP ' + r.status);
    }
    const j = await r.json();
    return (j.data || []).sort((a, b) => (a.index || 0) - (b.index || 0)).map(d => d.embedding);
  };
  embed.currentModel = () => { const p = pick(); return p.model && !dead.has(p.key) ? p.key : ''; };
  return embed;
}

module.exports = { MemoryIndex, tokenize, chunkFile, relevant, formatHits, makeEmbedder, stem };
