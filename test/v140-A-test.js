// v0.14.0 workstream A: the personal agent core.
// Memory search ranking, recall injection, auto-save dedupe (mock model), plan survives compaction,
// correction recall, ask_user memory pre-check, model_switch on every fallback path, capability map,
// chatThinking default. No real network: a local mock LLM.
const http = require('http'); const Module = require('module'); const path = require('path'); const fs = require('fs'); const os = require('os');
const origLoad = Module._load;
Module._load = function (req, ...rest) { if (req === 'electron') return { shell: { openExternal: async () => {}, openPath: async () => '' } }; return origLoad.call(this, req, ...rest); };
const { Store } = require('../src/store'); const { Agent } = require('../src/agent');
const { MemoryIndex, tokenize, chunkFile, relevant } = require('../src/memory-index');
const { AutoSaver } = require('../src/autosave'); const { Plans } = require('../src/plans');
const { hideAliases, capabilityMap } = require('../src/capabilities');
const { Orbiter } = require('../src/orbiter');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } else console.log('ok  ', m); };
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const wait = (fn, ms = 8000) => new Promise((r, x) => { const t0 = Date.now(); const t = setInterval(() => { if (fn()) { clearInterval(t); r(); } else if (Date.now() - t0 > ms) { clearInterval(t); x(new Error('timeout waiting')); } }, 20); });
const sse = (res, deltas) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const d of deltas) res.write('data: ' + JSON.stringify({ choices: [{ delta: d }] }) + '\n\n'); res.end('data: [DONE]\n\n'); };

function seedMemory(store) {
  store.writeMemory('USER.md', '# About me\n\n- Name: Affan\n- Class 11 student in Bengaluru\n');
  store.writeMemory('jee-prep.md', '# JEE prep\n\n## Target\n- Preparing for JEE Advanced 2027; weak topics are rotational dynamics and organic chemistry.\n\n## Coaching\n- Weekly mock tests every Sunday at the coaching centre.\n');
  store.writeMemory('glossary.md', '# Glossary\n\n- **TS 2**: Test Series 2, the second Allen mock test series\n- **RD**: rotational dynamics\n');
  store.writeMemory('people/rahul.md', '# Rahul\n\n- Affan\'s friend from school; plays cricket on Saturdays.\n');
  store.writeMemory('projects/orbit.md', '# Orbit\n\n- Desktop agent built with Electron. Release builds go to GitHub releases.\n\n## Decisions\n- Keep voice code untouched in v0.14.\n');
}

(async () => {
  // ---------- 1. memory search ranking ----------
  {
    const store = new Store(tmp('v14a-idx-'), null); seedMemory(store);
    const idx = new MemoryIndex(store);
    const chunks = chunkFile('x.md', '---\nid: x\n---\n# A\n\npara one\n\n## B\n- item one\n- item two\n  more of two\n');
    ok(chunks.length === 3 && chunks[1].heading === 'A › B' && /more of two/.test(chunks[2].text), 'chunks by heading and list item, front matter skipped');
    ok(tokenize('What does TS 2 mean?').join(' ') === 'ts 2 mean', 'tokenizer keeps short forms and digits: ' + tokenize('What does TS 2 mean?').join(' '));
    let hits = idx.keywordSearch('what was TS 2 again');
    ok(hits[0] && hits[0].file === 'glossary.md' && /Test Series 2/.test(hits[0].text), 'short form ranks its glossary line first');
    hits = idx.keywordSearch('which topics am I weak in for JEE');
    ok(hits[0] && hits[0].file === 'jee-prep.md' && /weak topics/.test(hits[0].text), 'topic question ranks the right chunk first');
    hits = idx.keywordSearch('cricket with Rahul');
    ok(hits[0] && hits[0].file === 'people/rahul.md', 'person file found by name');
    ok(relevant(idx.keywordSearch('hello there'), 'hello there').length === 0, 'small talk finds nothing relevant');
    // index refreshes when a file changes
    store.writeMemory('travel.md', '# Travel\n\n- Prefers window seats on flights.\n');
    hits = idx.keywordSearch('window seat flight');
    ok(hits[0] && hits[0].file === 'travel.md', 'new memory file picked up without restart');
    // optional embeddings: semantic match with no shared words, keyword-only when embed fails
    const vec = (t) => { t = t.toLowerCase(); return [/(flight|seat|plane|fly)/.test(t) ? 1 : 0, /(jee|exam|test|mock)/.test(t) ? 1 : 0, /(cricket|friend)/.test(t) ? 1 : 0, 0.05]; };
    const idxE = new MemoryIndex(store, { embed: async (texts) => texts.map(vec) });
    idxE.refresh(); await idxE._embedding;
    const semantic = await idxE.search('when I fly somewhere', { limit: 3 });
    ok(semantic[0] && semantic[0].file === 'travel.md' && semantic[0].cos > 0.9, 'embeddings add a meaning match ("fly" → flights)');
    const idxBad = new MemoryIndex(store, { embed: async () => { const e = new Error('no'); e.unsupported = true; throw e; } });
    const kwOnly = await idxBad.search('TS 2');
    ok(kwOnly[0] && kwOnly[0].file === 'glossary.md' && idxBad.embedOk === false, 'provider without embeddings falls back to keywords');
  }

  // ---------- mock LLM ----------
  const reqs = []; const embReqs = [];
  const vec = (t) => { t = t.toLowerCase(); return [/(flight|seat|plane|fly)/.test(t) ? 1 : 0, /(jee|exam|test|mock)/.test(t) ? 1 : 0, /(cricket|friend)/.test(t) ? 1 : 0, 0.05]; };
  let extraction = '{"items":[]}';
  let failMain = false;
  const llm = http.createServer((req, res) => { let b = ''; req.on('data', d => (b += d)); req.on('end', () => {
    const j = JSON.parse(b);
    if (/\/embeddings$/.test(req.url)) { embReqs.push(j); if (j.model !== 'emb-1') { res.writeHead(404); return res.end('{}'); } res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: j.input.map((t, index) => ({ index, embedding: vec(t) })) })); }
    reqs.push(j);
    if (failMain && j.model === 'main-m') { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Rate limit reached' } })); }
    if (!j.tools) return sse(res, [{ content: extraction }]); // auto-save / compact: plain calls
    const last = j.messages[j.messages.length - 1];
    const lastText = typeof last.content === 'string' ? last.content : '';
    if (/^Panel on the user's Home/.test(lastText)) return sse(res, [{ content: '{"title":"T","kind":"stat","value":"1"}' }]);
    if (/please plan/.test(lastText) && last.role === 'user') return sse(res, [{ tool_calls: [{ index: 0, id: 'p1', type: 'function', function: { name: 'plan_set', arguments: JSON.stringify({ title: 'Big job', items: ['one', 'two'] }) } }] }]);
    sse(res, [{ content: 'Done: ' + j.model }]);
  }); });
  await new Promise(r => llm.listen(0, r));
  const base = `http://127.0.0.1:${llm.address().port}/v1`;

  // ---------- 1b. provider embeddings through /embeddings, cached on disk ----------
  {
    const { makeEmbedder } = require('../src/memory-index');
    const st = new Store(tmp('v14a-emb-'), null); seedMemory(st); st.writeMemory('travel.md', '# Travel\n\n- Prefers window seats on flights.\n');
    const cache = path.join(st.dir, 'memory-vectors.json');
    let S = { baseUrl: base, apiKey: 'k', embedModel: 'emb-1' };
    const emb = makeEmbedder(() => S, (s) => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.apiKey }));
    const ix = new MemoryIndex(st, { embed: emb, cacheFile: cache }); ix.refresh(); await ix._embedding;
    const h = await ix.search('when I fly somewhere', { limit: 2 });
    ok(h[0] && h[0].file === 'travel.md' && fs.existsSync(cache), 'provider embeddings used for recall and cached to disk');
    const before = embReqs.length; const ix2 = new MemoryIndex(st, { embed: emb, cacheFile: cache }); ix2.refresh();
    ok(!ix2._embedding && ix2.vecs.size > 0, 'restart reuses cached vectors (no re-embedding)');
    S = { baseUrl: base, apiKey: 'k', embedModel: 'nope' }; const n0 = embReqs.length;
    const ix3 = new MemoryIndex(st, { embed: emb, cacheFile: cache }); ix3.refresh(); await ix3._embedding;
    const h3 = await ix3.search('TS 2');
    ok(h3[0] && h3[0].file === 'glossary.md' && ix3.embedOk === false && ix3.vecs.size === 0, 'other model: old vectors dropped; unsupported model → keywords only');
    S = { baseUrl: base, apiKey: 'k' }; const n1 = embReqs.length;
    const ix4 = new MemoryIndex(st, { embed: emb }); ix4.refresh(); await ix4.search('TS 2');
    ok(embReqs.length === n1, 'unknown provider with no embed model: no embeddings calls at all');
    void before; void n0;
  }

  // ---------- 2. injection + 5. correction recall (through a real main turn) ----------
  const dir = tmp('v14a-agent-'); const store = new Store(dir, null); seedMemory(store);
  store.saveSettings({ baseUrl: base, model: 'main-m', apiKey: 'k', approvalMode: 'never', autoMemory: false, backupModels: [{ model: 'backup-m' }] });
  const events = []; const agent = new Agent({ store, emit: (e) => events.push(e), reachOut: () => {} });
  agent.postUpdate = () => {};
  await agent.tools.correction_save({ wrong: 'Read RD as Rahul Dravid', right: 'RD means rotational dynamics in study chats', when: 'study or JEE messages' });
  ok(/Rotational dynamics/i.test(store.readMemory('corrections.md')) && store.listMemory().some(f => f.name === 'corrections.md'), 'correction_save writes corrections.md (a normal memory file)');
  const dup = await agent.tools.correction_save({ wrong: 'x', right: 'RD means rotational dynamics in study chats', when: 'study or JEE messages' });
  ok(/Already saved|Updated/.test(dup) && (store.readMemory('corrections.md').match(/Right:/g) || []).length === 1, 'same lesson is not saved twice');
  agent.handleUser('How should I revise RD and TS 2 this week?', []);
  await wait(() => events.some(e => e.type === 'busy' && !e.busy));
  const r1 = reqs.filter(r => r.tools).pop();
  const lastUserMsg = [...r1.messages].reverse().find(m => m.role === 'user');
  const recall = typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '';
  ok(/<memory-recall/.test(recall) && /Test Series 2/.test(recall), 'memory recall injected in front of the user message');
  ok(/Lessons from past corrections/.test(recall) && /rotational dynamics/i.test(recall), 'matching correction injected as a lesson');
  ok(recall.length < 9000 + 200, 'recall block bounded (~2k tokens): ' + recall.length);
  ok(/How should I revise RD and TS 2 this week\?$/.test(recall), 'user words kept intact after the block');
  ok(!JSON.stringify(store.getThread()).includes('memory-recall'), 'recall never saved into the thread');
  const sys = r1.messages[0].content;
  ok(/You are Orbit, .*personal agent/.test(sys) && /ask only when memory and context have nothing/.test(sys), 'identity: personal agent that acts on what it knows');
  ok(/# What you can do/.test(sys) && /Web reading \(web_search, fetch_url\): FIRST choice/.test(sys) && /Browser \(browser_/.test(sys), 'capability map with tool groups and when to use them');
  ok(/example-skill: Example skill.*use when: the user asks for a study plan/.test(sys), 'skills listed with descriptions');
  ok(/make_file pptx/.test(sys) && /User templates/.test(sys), 'templates listed');
  ok(/Use browser_\* only when a page needs JavaScript/.test(sys), 'routing rule: web first, browser only when needed');
  ok(r1.tools.some(t => t.function.name === 'memory_search') && r1.tools.some(t => t.function.name === 'plan_set') && r1.tools.some(t => t.function.name === 'correction_save'), 'new tools offered to the model');
  ok(hideAliases([{ function: { name: 'fetch_url' } }, { function: { name: 'web_fetch' } }]).map(t => t.function.name).join() === 'fetch_url', 'redundant alias hidden when its canonical tool exists');
  ok(/Test Series 2/.test(await agent.tools.memory_search({ query: 'TS 2' })) && /Nothing in memory/.test(await agent.tools.memory_search({ query: 'quantum gravity' })), 'memory_search tool');

  // ---------- 4. plan survives compaction ----------
  {
    events.length = 0;
    agent.handleUser('please plan the release', []);
    await wait(() => events.some(e => e.type === 'busy' && !e.busy));
    ok(events.some(e => e.type === 'plan_changed' && e.scope === 'main' && e.plan.items.length === 2), 'plan_set stores the plan and emits plan_changed');
    ok(JSON.parse(fs.readFileSync(path.join(dir, 'plans.json'), 'utf8')).main.title === 'Big job', 'plan kept outside chat history (plans.json)');
    await agent.tools.plan_update({ item: 1, status: 'done', note: 'shipped' });
    // flood the thread so compaction trims the plan_set call away
    const t = store.getThread();
    for (let i = 0; i < 120; i++) t.push({ role: 'user', content: 'filler question ' + i + ' ' + 'x'.repeat(900), ui: true, at: Date.now() }, { role: 'assistant', content: 'filler answer ' + 'y'.repeat(900), ui: true, at: Date.now() });
    store.saveThread(t);
    const ctx = agent._withPlan(agent._contextMessages(store.getThread(), 50, 6000, 'plan-test'), 'main');
    ok(!JSON.stringify(ctx.slice(0, -1)).includes('plan_set'), 'the plan_set call itself was trimmed by compaction');
    const pin = ctx[ctx.length - 1];
    ok(pin.role === 'user' && /<pinned-plan/.test(pin.content) && /\[x\] 1\. one — shipped/.test(pin.content) && /\[ \] 2\. two/.test(pin.content), 'open plan re-injected after compaction');
    // finished plans are dropped when the next request starts
    await agent.tools.plan_update({ item: 2, status: 'done' });
    ok(agent._withPlan([], 'main').length === 0, 'a finished plan is not pinned');
    agent._turnStart('main'); ok(!agent.plans().get('main'), 'finished plan cleared at the next request');
    const P = new Plans(null); P.set('t9', { items: ['a'] }); ok(P.get('t9') && !fs.existsSync('plans.json'), 'background task plans live in memory only');
    store.saveThread([]);
  }

  // ---------- 6. ask_user memory pre-check ----------
  {
    events.length = 0;
    const first = await agent.tools.ask_user({ question: 'Which JEE exam are you preparing for, and what are your weak topics?', choices: ['JEE Main', 'JEE Advanced'] });
    ok(/Not asked yet/.test(first) && /JEE Advanced 2027/.test(first) && !events.some(e => e.type === 'question'), 'ask_user returns memory matches instead of asking');
    const second = agent.tools.ask_user({ question: 'Which JEE exam are you preparing for, and what are your weak topics?' });
    await wait(() => events.some(e => e.type === 'question'));
    const q = events.find(e => e.type === 'question'); agent.resolvePending(q.id, { answer: 'Advanced' });
    ok(/answered: Advanced/.test(await second), 'asking again goes to the user');
    events.length = 0;
    const fresh = agent.tools.ask_user({ question: 'Pizza or biryani for dinner?' });
    await wait(() => events.some(e => e.type === 'question'));
    agent.resolvePending(events.find(e => e.type === 'question').id, { answer: 'biryani' });
    ok(/biryani/.test(await fresh), 'nothing in memory: asks straight away');
  }

  // ---------- 3. auto-save dedupe (mock model) ----------
  {
    const st = new Store(tmp('v14a-auto-'), null); seedMemory(st);
    const idx = new MemoryIndex(st);
    let reply = '';
    const saver = new AutoSaver({ store: st, index: idx, complete: async () => reply, delayMs: 10 });
    reply = JSON.stringify({ items: [
      { kind: 'glossary', term: 'PYQ', meaning: 'previous year questions' },
      { kind: 'fact', file: 'jee-prep.md', text: 'Mock test score in TS 2 was 182/360.' },
      { kind: 'decision', file: 'projects/orbit.md', text: 'Keep voice code untouched in v0.14.' }, // already there
      { kind: 'preference', file: 'USER.md', text: 'Class 11 student in Bengaluru' }, // already there
      { kind: 'fact', text: 'His API key is sk-abcdefghijklmnop' }, // never saved
      { kind: 'correction', wrong: 'Called TS 2 a typescript version', right: 'TS 2 is Test Series 2', when: 'study chats' },
    ] });
    const w1 = await saver.run({ user: 'PYQ means previous year questions. I got 182 in TS 2', reply: 'Noted.' });
    ok(w1.length === 3, 'auto-save writes only the new items: ' + w1.map(x => x.file).join(', '));
    ok(/\*\*PYQ\*\*: previous year questions/.test(st.readMemory('glossary.md')), 'short form saved to glossary.md');
    ok(/182\/360/.test(st.readMemory('jee-prep.md')) && !/sk-abc/.test(JSON.stringify(st.listMemory().map(f => st.readMemory(f.name)))), 'fact appended to its topic file; secrets never saved');
    ok((st.readMemory('projects/orbit.md').match(/voice code/g) || []).length === 1, 'existing decision not duplicated');
    const w2 = await saver.run({ user: 'same again', reply: 'Noted.' });
    ok(w2.length === 0, 'running the same extraction again writes nothing (dedupe)');
    reply = JSON.stringify({ items: [{ kind: 'glossary', term: 'pyq', meaning: 'past year question papers from 2015 onwards' }, { kind: 'fact', file: 'jee-prep.md', text: 'mock test score in TS-2 was 182 / 360' }] });
    const w3 = await saver.run({ user: 'x', reply: 'y' });
    const g = st.readMemory('glossary.md');
    ok(w3.length === 1 && (g.match(/PYQ|pyq/g) || []).length === 1 && /2015 onwards/.test(g), 'redefined short form replaces its line; reworded fact deduped');
    reply = 'not json at all';
    ok((await saver.run({ user: 'hi', reply: 'hello' })).length === 0, 'unparseable extraction is ignored');
    // through the agent: a finished turn queues extraction on the fast/cheap path, once idle
    store.saveSettings({ autoMemory: true });
    extraction = JSON.stringify({ items: [{ kind: 'glossary', term: 'OSL', meaning: 'Orbit sandbox Linux' }] });
    events.length = 0; agent.handleUser('btw OSL = Orbit sandbox Linux', []);
    await wait(() => events.some(e => e.type === 'busy' && !e.busy));
    await new Promise(r => setTimeout(r, 50)); await agent.autoSaver().flush();
    ok(/\*\*OSL\*\*: Orbit sandbox Linux/.test(store.readMemory('glossary.md')) && events.some(e => e.type === 'memory_changed'), 'agent auto-saves after a turn (mock model)');
    const plain = reqs.filter(r => !r.tools).pop();
    ok(plain && !('tool_choice' in plain) && /OSL = Orbit sandbox Linux/.test(plain.messages[1].content), 'extraction is a plain call with no empty tool list');
    // background task results are auto-saved too
    extraction = JSON.stringify({ items: [{ kind: 'result', file: 'research/laptops.md', text: 'Best laptop under 60k found: Lenovo LOQ 15 (task result).' }] });
    const wk = agent.startWorker({ task: 'find the best laptop under 60k', label: 'laptops' });
    await wk.promise; await new Promise(r => setTimeout(r, 50)); await agent.autoSaver().flush();
    ok(/Lenovo LOQ/.test(store.readMemory('research/laptops.md') || ''), 'background task result auto-saved');
    store.saveSettings({ autoMemory: false }); extraction = '{"items":[]}';
  }

  // ---------- 10. model_switch on every fallback path ----------
  {
    failMain = true; agent._cool && agent._cool.clear(); events.length = 0;
    agent.handleUser('first', []);
    await wait(() => events.filter(e => e.type === 'busy' && !e.busy).length >= 1);
    const sw1 = events.filter(e => e.type === 'model_switch');
    ok(sw1.length >= 1 && sw1[0].model === 'backup-m' && sw1[0].reason === 'fallback' && sw1[0].lane === 'main', 'main chat: fallback after an error emits model_switch');
    events.length = 0; agent.handleUser('second', []);
    await wait(() => events.some(e => e.type === 'busy' && !e.busy));
    const sw2 = events.filter(e => e.type === 'model_switch');
    ok(sw2.length >= 1 && sw2[0].reason === 'cooldown', 'main chat: main model cooling down → still emitted (was silent before)');
    // background task
    agent._cool.clear(); events.length = 0;
    await agent.startWorker({ task: 'bg', label: 'bg' }).promise;
    ok(events.some(e => e.type === 'model_switch' && /^t\d+$/.test(e.lane)), 'background task emits model_switch');
    // project
    agent._cool.clear(); events.length = 0;
    const proj = agent.hub.createProject({ name: 'P1' });
    if (proj) {
      agent.projectSend(proj.id, 'hello project', []);
      await wait(() => events.some(e => e.type === 'busy' && !e.busy && e.project === proj.id));
      ok(events.some(e => e.type === 'model_switch' && e.project === proj.id), 'project chat emits model_switch');
    } else ok(false, 'could not create a project for the test');
    // panel (its lane used to swallow every event)
    agent._cool.clear(); events.length = 0;
    const panel = agent.hub.addPanel({ title: 'T', prompt: 'a number', everyMinutes: 0 });
    await agent.refreshPanel(panel.id);
    ok(events.some(e => e.type === 'model_switch' && /^panel-/.test(e.lane)), 'Home panel refresh emits model_switch');
    // Orbiter: its own loop and /compact
    agent._cool.clear();
    const oev = []; const orb = new Orbiter({ agent, store, emit: (e) => oev.push(e) }); agent.orbiter = orb;
    const sess = orb.createSession({ folder: tmp('v14a-orb-') });
    await orb.send(sess.id, 'hi orbiter');
    ok(oev.some(e => e.type === 'model_switch' && e.session === sess.id), 'Orbiter session emits model_switch');
    agent._cool.clear(); oev.length = 0;
    const th = orb.thread(sess.id); th.push({ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }); orb.saveThread(sess.id, th);
    await orb.compact(sess.id);
    ok(oev.some(e => e.type === 'model_switch' && e.session === sess.id), 'Orbiter /compact emits model_switch (was silent)');
    // auto-save extraction
    agent._cool.clear(); events.length = 0; store.saveSettings({ autoMemory: true });
    agent._autoSave({ user: 'u', reply: 'r' }); await agent.autoSaver().flush();
    ok(events.some(e => e.type === 'model_switch' && e.lane === 'autosave'), 'auto-save call emits model_switch');
    store.saveSettings({ autoMemory: false }); failMain = false;
  }

  // ---------- 9. chatThinking default + user-set tracking ----------
  {
    const st = new Store(tmp('v14a-set-'), null);
    ok(st.getSettings().chatThinking === 'default', 'chatThinking defaults to normal (model default)');
    st.saveSettings({ chatThinking: 'default', model: 'x' });
    ok(!(st._raw()._userSet || {}).chatThinking && st._raw()._userSet.model, 'saving the shown default is not counted as a user choice');
    st.saveSettings({ chatThinking: 'deep' });
    ok(st._raw()._userSet.chatThinking === true && st.getSettings().chatThinking === 'deep', 'a real change is remembered as the user\'s choice');
    const cm = capabilityMap(st, [{ function: { name: 'web_search' } }, { function: { name: 'browser_click' } }, { function: { name: 'weird_tool' } }]);
    ok(/Web reading \(web_search\)/.test(cm) && /Other \(weird_tool\)/.test(cm), 'capability map groups only available tools');
  }

  llm.close();
  console.log(fails ? `v140-A-test: ${fails} FAILED` : 'PASS v140-A-test');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
