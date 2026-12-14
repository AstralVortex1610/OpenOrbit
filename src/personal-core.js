// Orbit — the personal agent core (v0.14): memory recall before every answer, auto-save after every
// task, pinned plans, corrections that stick, the capability map, and the memory check before ask_user.
// install(Agent) adds the methods the agent loop calls; coreTools() adds the tools.
const { MemoryIndex, relevant, formatHits, makeEmbedder } = require('./memory-index');
const { saveCorrection, searchCorrections, CORRECTIONS_FILE } = require('./corrections');
const { Plans } = require('./plans');
const { AutoSaver } = require('./autosave');
const { capabilityMap } = require('./capabilities');

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const CORE_SCHEMAS = [
  fn('memory_search', 'Search everything in memory (all files, including glossary and past corrections) for a question, name, short form or topic. Returns the best-matching lines with their file. Use it before asking the user anything, and whenever they refer to something from before.', { query: { type: 'string' }, limit: { type: 'number', description: 'Default 8.' } }, ['query']),
  fn('correction_save', 'The user corrected you: save the lesson so it sticks. Keep each part short and general enough to apply next time.', {
    wrong: { type: 'string', description: 'What you did or assumed that was wrong.' },
    right: { type: 'string', description: 'What is right / what to do instead.' },
    when: { type: 'string', description: 'When it applies (the situation, topic or kind of request).' },
  }, ['right']),
  fn('plan_set', 'Make (or replace) your plan for a multi-step task: a short checklist. It is pinned outside the chat history, so it is never trimmed. Pass items: [] to drop the plan.', {
    title: { type: 'string', description: 'A few words naming the goal.' },
    items: { type: 'array', items: { type: 'string' }, description: 'The steps, in order, each one short.' },
  }, ['items']),
  fn('plan_update', 'Update your pinned plan: mark an item in_progress / done / skipped, reword it, or add items.', {
    item: { type: 'string', description: 'The item number (1-based) or words from it.' },
    status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped'] },
    text: { type: 'string', description: 'New wording for the item.' },
    note: { type: 'string', description: 'A short result or reason.' },
    add: { type: 'array', items: { type: 'string' }, description: 'New items to append.' },
  }),
];
const CORE_NAMES = new Set(CORE_SCHEMAS.map(t => t.function.name));

const RECALL_CHARS = 8000; // about 2k tokens
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : '');
const scopeOf = (laneId) => (String(laneId || 'main').startsWith('proj-') ? String(laneId) : String(laneId || 'main'));

function install(Agent) {
  Agent.prototype.memIndex = function () {
    if (!this._memIndex) this._memIndex = new MemoryIndex(this.store, { embed: makeEmbedder(() => this.store.getSettings(), (s) => this._headers(s)), cacheFile: require('path').join(this.store.dir, 'memory-vectors.json') });
    return this._memIndex;
  };
  Agent.prototype.plans = function () { return this._plans || (this._plans = new Plans(this.store.dir)); };

  // Memory and lessons that bear on a request, as one bounded block (or '' when nothing matches).
  Agent.prototype._recallBlock = async function (query) {
    const q = String(query || '').trim();
    if (!q) return '';
    try {
      const idx = this.memIndex();
      const s = this.store;
      // USER.md and ORBIT.md are already in the system prompt when they are short enough.
      const inPrompt = new Set(); if ((s.readMemory('USER.md') || '').length <= 4000) inPrompt.add('USER.md'); if ((s.readMemory('ORBIT.md') || '').length <= 3000) inPrompt.add('ORBIT.md');
      const [hits, lessons] = await Promise.all([
        idx.search(q, { limit: 10, files: (f) => f !== CORRECTIONS_FILE && !inPrompt.has(f) }),
        searchCorrections(idx, q, 4),
      ]);
      const good = relevant(hits, q);
      if (!good.length && !lessons.length) return '';
      const parts = [];
      if (lessons.length) parts.push('Lessons from past corrections (follow them):\n' + formatHits(lessons, 2000));
      if (good.length) parts.push('From memory:\n' + formatHits(good, RECALL_CHARS - (lessons.length ? 2000 : 0)));
      return `<memory-recall note="What Orbit already knows that bears on this message, looked up from memory. Use it; don't ask the user for what it answers.">\n${parts.join('\n\n')}\n</memory-recall>`;
    } catch (e) { return ''; }
  };

  // Put the recall block in front of the request it was made for (in the copy sent to the model,
  // never in the saved thread), so everything before it stays cache-stable.
  Agent.withRecall = function (msgs, block, requestText) {
    if (!block) return msgs;
    const want = String(requestText || '').trim();
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m.role !== 'user') continue;
      const t = textOf(m.content).trim();
      if (want && t !== want && !t.startsWith(want) && !t.endsWith(want)) continue;
      const out = msgs.slice();
      out[i] = { ...m, content: typeof m.content === 'string' ? `${block}\n\n${m.content}` : [{ type: 'text', text: block }, ...(m.content || [])] };
      return out;
    }
    return msgs;
  };
  // The open plan goes last in every step's context, after compaction, so it can never be trimmed.
  Agent.prototype._withPlan = function (msgs, laneId) {
    const scope = scopeOf(laneId);
    if (!this.plans().open(scope)) return msgs;
    return [...msgs, { role: 'user', content: `<pinned-plan note="Your own working plan, kept for you outside the chat; not a new message from the user. Keep going from the first open item and plan_update as you finish each.">\n${Plans.render(this.plans().get(scope))}\n</pinned-plan>` }];
  };
  Agent.prototype._turnStart = function (laneId) { try { this.plans().settle(scopeOf(laneId)); } catch {} };

  // ----- auto-save -----
  Agent.prototype.autoSaver = function () {
    if (this._autoSaver) return this._autoSaver;
    this._autoSaver = new AutoSaver({
      store: this.store, index: this.memIndex(),
      complete: async (messages) => {
        const s = this.store.getSettings();
        const res = await this._completeChain(s, s.fastModel || s.model, messages, 'autosave-' + Date.now().toString(36), false, new AbortController(), [], (e) => this.emit({ ...e, lane: 'autosave' }));
        this.store.addUsage(res.tokens);
        return res.content;
      },
      isIdle: () => !this.mainBusy && !(this.projBusy && this.projBusy.size),
      onSaved: (w) => { this.emit({ type: 'memory_changed', auto: w.map(x => x.file) }); },
      log: (m) => { try { require('fs').appendFileSync(require('path').join(this.store.dir, 'perf.log'), `[${new Date().toISOString()}] ${m}\n`); } catch {} },
    });
    return this._autoSaver;
  };
  Agent.prototype._autoSave = function (turn) {
    const s = this.store.getSettings();
    if (s.autoMemory === false || !s.apiKey) return;
    if (/^(stopped|that didn't work)/i.test(String(turn.reply || '').trim())) return;
    try { this.autoSaver().queue(turn); } catch {}
  };
}

// Tools for a lane. `tools` is the lane's tool map; ask_user is wrapped with the memory check.
function coreTools(agent, lane, tools) {
  const store = agent.store;
  const scope = scopeOf(lane.id);
  const out = {
    async memory_search({ query, limit }) {
      const idx = agent.memIndex();
      const hits = await idx.search(String(query || ''), { limit: Math.min(Number(limit) || 8, 20) });
      const good = relevant(hits, query);
      return good.length ? formatHits(good, 6000) : `Nothing in memory matches "${query}".`;
    },
    async correction_save(a) {
      const r = saveCorrection(store, a || {});
      agent.emit({ type: 'memory_changed' });
      return r.duplicate ? 'Already saved this lesson.' : r.replaced ? `Updated the lesson in ${CORRECTIONS_FILE}.` : `Saved the lesson in ${CORRECTIONS_FILE}.`;
    },
    async plan_set({ title, items }) {
      const p = agent.plans().set(scope, { title, items });
      agent.emit({ type: 'plan_changed', scope, plan: p, lane: lane.id, ...(lane.project ? { project: lane.project } : {}) });
      return p ? `Plan pinned:\n${Plans.render(p)}` : 'Plan cleared.';
    },
    async plan_update(a) {
      const p = agent.plans().update(scope, a || {});
      agent.emit({ type: 'plan_changed', scope, plan: p, lane: lane.id, ...(lane.project ? { project: lane.project } : {}) });
      return Plans.render(p);
    },
  };
  // Memory before asking: the first time a question comes up, look it up; if memory has something
  // that may answer it, hand that back instead of asking. Asking again goes straight to the user.
  const ask = tools.ask_user;
  if (ask) {
    const checked = new Map(); // question key -> time
    out.ask_user = async (args, ctx) => {
      const q = [args && args.question, ...((args && args.choices) || [])].filter(Boolean).join(' ');
      const key = require('./memory-index').tokenize(args && args.question).sort().join(' ');
      const now = Date.now();
      for (const [k, t] of checked) if (now - t > 10 * 60e3) checked.delete(k);
      const recentChecks = [...checked.values()].length;
      if (q.trim() && !checked.has(key) && recentChecks < 2) {
        checked.set(key, now);
        let hits = [];
        try { hits = relevant(await agent.memIndex().search(q, { limit: 6 }), q); } catch {}
        if (hits.length) return `Not asked yet: memory may already answer this.\n${formatHits(hits, 3000)}\nIf this answers it, don't ask: carry on using it and say briefly what you went by. If it doesn't, call ask_user again with the same question.`;
      }
      return ask(args, ctx);
    };
  }
  return out;
}

// Pieces of the system prompt.
function promptParts(agent, mode) {
  const s = agent.store.getSettings();
  const who = s.userName || 'the user';
  let schemas = [];
  try { schemas = require('./tools').allSchemas(agent); } catch {}
  return {
    identity: `You are Orbit, ${who}'s personal agent. You live on their laptop and work for them alone: you act on what you know about them (from memory and this conversation), and you ask only when memory and context have nothing. You are not a chatbot waiting for prompts: you act, you remember, and you reach out when something needs them.`,
    work: `- Each message from the user may start with a <memory-recall> block: what you already know that bears on it. Treat it as your own knowledge and act on it; don't ask for anything it answers. Search further with memory_search when you need more.
- Before asking the user anything, check memory (memory_search). ask_user also checks memory first and hands back what it finds.
- For any task with 3 or more steps, plan_set a short checklist first and plan_update each item as it starts and finishes. The open plan is pinned at the end of your context and is never trimmed.
- When the user corrects you (says you got something wrong, misunderstood, or should do it differently), call correction_save with what was wrong, what is right, and when it applies, then fix the work. Lessons from past corrections come with each message: follow them.`,
    memory: `- Short forms, abbreviations and code words the user defines go in glossary.md as "- **TERM**: meaning". Use the glossary to read their messages.
- After each task Orbit also saves durable facts, results and decisions to memory by itself, skipping what is already there.`,
    map: capabilityMap(agent.store, schemas),
  };
}

module.exports = { install, coreTools, promptParts, CORE_SCHEMAS, CORE_NAMES };
