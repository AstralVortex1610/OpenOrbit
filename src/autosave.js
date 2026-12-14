// Orbit — auto-save. After each finished turn or background task, a small, cheap model call pulls out
// what is worth keeping (durable facts about the user, results, decisions, preferences, short forms
// the user defined, corrections) and appends it to memory. Lines already in memory are skipped, and a
// redefined short form replaces its old line. Runs in the background once Orbit is idle, one at a time.
const { tokenize } = require('./memory-index');
const { saveCorrection } = require('./corrections');

const GLOSSARY = 'glossary.md';
const GLOSSARY_HEADER = '# Glossary\n\nShort forms and abbreviations the user uses, and what they mean.\n';
const SECRET = /(password|passwd|passcode|api[ _-]?key|secret|bearer|token\b|\botp\b|one[- ]time code|cvv|\b\d{13,19}\b|\bsk-[A-Za-z0-9_-]{8,}|\bAIza[0-9A-Za-z_-]{20,}|\bAQ\.[0-9A-Za-z_-]{10,})/i;
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const norm = (s) => tokenize(s).join(' ');

function sameLine(a, b) {
  const A = new Set(tokenize(a)), B = new Set(tokenize(b));
  if (!A.size || !B.size) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  let n = 0; for (const t of A) if (B.has(t)) n++;
  // Same when nearly all of the shorter line is in the longer one and they are of similar size.
  return n / Math.min(A.size, B.size) >= 0.85 && n / Math.max(A.size, B.size) >= 0.6;
}
function safeFile(f, fallback) {
  let s = String(f || '').replace(/\\/g, '/').replace(/\.\.+/g, '').replace(/^\/+/, '').trim().toLowerCase().replace(/[^a-z0-9/_.-]+/g, '-').replace(/-+/g, '-');
  if (!s || s === '.md') s = fallback;
  if (!s.endsWith('.md')) s += '.md';
  if (/^orbit\.md$/i.test(s)) s = fallback; // Orbit's own notes are not for auto-save
  if (/^user\.md$/i.test(s)) s = 'USER.md';
  return s;
}
const glossKey = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const glossLine = (term, meaning) => `- **${clip(term, 60)}**: ${clip(meaning, 240)}`;
const glossParse = (line) => { const m = String(line).match(/^\s*[-*]\s*\**([^*:]+?)\**\s*[:=—-]\s*(.+)$/); return m ? { term: m[1].trim(), meaning: m[2].trim() } : null; };

class AutoSaver {
  // complete: async (messages) => text. isIdle: () => bool. onSaved: (summary) => void.
  constructor({ store, index, complete, isIdle, onSaved, log, delayMs = 2000, maxWaitMs = 60000 }) {
    Object.assign(this, { store, index, complete, isIdle: isIdle || (() => true), onSaved: onSaved || (() => {}), log: log || (() => {}), delayMs, maxWaitMs });
    this.q = []; this.running = false; this.timer = null;
  }
  // turn: { user, reply, steps, kind: 'chat'|'task'|'scheduled'|'project', scope }
  queue(turn) {
    if (!turn || (!String(turn.user || '').trim() && !String(turn.reply || '').trim())) return;
    this.q.push({ ...turn, at: Date.now() });
    this._arm();
  }
  _arm() {
    if (this.timer || this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const head = this.q[0]; if (!head) return;
      if (!this.isIdle() && Date.now() - head.at < this.maxWaitMs) return this._arm();
      this._drain();
    }, this.delayMs);
  }
  async _drain() {
    if (this.running) return;
    this.running = true;
    try { while (this.q.length) { const t = this.q.shift(); try { await this.run(t); } catch (e) { this.log('autosave failed: ' + e.message); } } }
    finally { this.running = false; }
  }
  async flush() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this._drain(); }

  _prompt(turn) {
    const files = this.store.listMemory().map(f => f.name).slice(0, 80).join(', ');
    let known = '';
    try { known = (this.index ? this.index.keywordSearch(`${turn.user} ${turn.reply}`.slice(0, 3000), { limit: 12 }) : []).map(h => `- [${h.file}] ${clip(h.text, 220)}`).join('\n'); } catch {}
    const sys = `You keep the long-term memory of Orbit, a personal agent for one user. From the exchange below, pull out ONLY what is worth remembering for future conversations:
- durable facts about the user, their life, people, projects, plans, dates and deadlines
- preferences and standing instructions (how they want things done)
- decisions made and why, and results of finished tasks that they may ask about later (key numbers, names, what was found or made, file paths)
- short forms, abbreviations, nicknames or code words the user defined or used with a clear meaning (kind "glossary")
- corrections: the user said Orbit got something wrong (kind "correction", with wrong / right / when it applies)
Do NOT save: small talk, one-off details with no later use, anything already in "Already in memory", passwords, keys, codes or card numbers, or guesses. Keep each item one short self-contained line, as certain as the user said it. Use the user's own words for short forms.
Pick a file for each fact/decision/result/preference: an existing memory file that fits, or a new topic file named for its subject (e.g. projects/science-fair.md, people/rahul.md). Core profile facts (name, school, city, birthday) go in USER.md.
Reply with ONLY JSON, no prose: {"items":[{"kind":"fact|preference|decision|result|glossary|correction","file":"name.md","text":"…","term":"(glossary only)","meaning":"(glossary only)","wrong":"(correction only)","right":"(correction only)","when":"(correction only)"}]}
Return {"items":[]} when nothing is worth keeping (that is the usual case for chit-chat).`;
    const user = `Memory files: ${files || '(none)'}
Already in memory (closest lines):
${known || '(nothing close)'}

Exchange (${turn.kind || 'chat'}):
USER: ${clip(turn.user, 3000)}
${turn.steps && turn.steps.length ? `ORBIT'S STEPS: ${turn.steps.slice(-15).map(s => clip(s, 80)).join(' → ')}\n` : ''}ORBIT: ${clip(turn.reply, 4000)}`;
    return [{ role: 'system', content: sys }, { role: 'user', content: user }];
  }

  static parse(text) {
    const s = String(text || '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return [];
    try { const j = JSON.parse(s.slice(a, b + 1)); return Array.isArray(j.items) ? j.items.slice(0, 8) : []; } catch { return []; }
  }

  async run(turn) {
    const raw = await this.complete(this._prompt(turn));
    const items = AutoSaver.parse(raw);
    return this.apply(items);
  }

  // Write extracted items to memory, skipping what is already there. Returns what was written.
  apply(items) {
    const written = [];
    const allLines = () => {
      const out = [];
      for (const f of this.store.listMemory()) { const t = this.store.readMemory(f.name) || ''; for (const l of t.split('\n')) if (l.trim() && !/^#/.test(l)) out.push(l.replace(/^\s*[-*]\s*/, '').replace(/\(\d{4}-\d\d-\d\d\)\s*$/, '')); }
      return out;
    };
    let lines = null;
    for (const it of items || []) {
      if (!it || typeof it !== 'object') continue;
      const kind = String(it.kind || 'fact').toLowerCase();
      const blob = [it.text, it.term, it.meaning, it.wrong, it.right, it.when].filter(Boolean).join(' ');
      if (!blob.trim() || SECRET.test(blob)) continue;
      if (kind === 'glossary') {
        const term = clip(it.term || (glossParse('- ' + (it.text || '')) || {}).term, 60);
        const meaning = clip(it.meaning || (glossParse('- ' + (it.text || '')) || {}).meaning, 240);
        if (!term || !meaning) continue;
        const cur = this.store.readMemory(GLOSSARY) || GLOSSARY_HEADER;
        const ls = cur.replace(/\s*$/, '').split('\n');
        const i = ls.findIndex(l => { const p = glossParse(l); return p && glossKey(p.term) === glossKey(term); });
        if (i >= 0) {
          const old = glossParse(ls[i]);
          if (sameLine(old.meaning, meaning) || norm(old.meaning) === norm(meaning)) continue;
          ls[i] = glossLine(term, meaning); // the user redefined it: newest meaning wins
        } else ls.push(glossLine(term, meaning));
        this.store.writeMemory(GLOSSARY, ls.join('\n') + '\n');
        written.push({ file: GLOSSARY, text: glossLine(term, meaning) });
        lines = null;
        continue;
      }
      if (kind === 'correction') {
        const right = it.right || it.text; if (!right) continue;
        try { const r = saveCorrection(this.store, { wrong: it.wrong, right, when: it.when }); if (r.saved) written.push({ file: 'corrections.md', text: r.line }); } catch {}
        lines = null;
        continue;
      }
      const text = clip(it.text, 300);
      if (!text) continue;
      lines = lines || allLines();
      if (lines.some(l => sameLine(l, text))) continue;
      const file = safeFile(it.file, kind === 'preference' ? 'preferences.md' : 'notes.md');
      const cur = this.store.readMemory(file) || `# ${file.replace(/\.md$/, '').split('/').pop().replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())}\n`;
      this.store.writeMemory(file, cur.replace(/\s*$/, '\n') + `- ${text}\n`);
      lines.push(text);
      written.push({ file, text });
    }
    if (written.length) this.onSaved(written);
    return written;
  }
}

module.exports = { AutoSaver, sameLine, GLOSSARY };
