// Orbit — local storage: settings (API key encrypted), thread, tasks, memory files, usage.
const fs = require('fs');
const path = require('path');

const DEFAULT_SETTINGS = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4.1',
  fastModel: '',
  voiceModel: '',
  browserChannel: 'msedge',
  transcribeModel: 'whisper-1',
  userName: '',
  assistantName: 'Orbit', // what the assistant is called in the UI and prompts (the app itself stays "Orbit")
  interfaceStyle: 'classic', // 'classic' | 'companion' (anime avatar with lip sync beside the chat)
  voiceReplies: false,
  closeToTray: true,
  startWithWindows: false,
  hotkey: 'Control+Shift+O',
  approvalMode: 'risky', // 'risky' | 'always' | 'never'
  dailyTokenCap: 2000000,
  chatThinking: 'default', // quick | default | deep: how long reasoning models think in chat, projects and tasks (v14-A: back to the model's normal thinking)
  orbiterThinking: 'quick', // same, for Orbiter coding sessions (quick since 0.12.4)
  contextBudget: 24000, // max input tokens Orbit sends a model per step (older history is trimmed)
  maxSteps: 25,
  theme: 'dark',
  wakeWord: false,
  phoneWhen: 'away', // 'away' (idle or locked) | 'always' | 'never'
  phoneIdleMinutes: 3,
  ntfyEnabled: false,
  ntfyServer: 'https://ntfy.sh',
  ntfyTopic: '',
  telegramEnabled: false,
  telegramChatId: '',
  telegramPairCode: '',
  liveEngine: 'orbit', // 'orbit' (built in) | 'gemini' | 'openai'
  orbitVoice: 'af_heart',
  orbitGpu: false, // voice runs on the CPU unless turned on
  orbitTts: 'auto', // 'auto' (Phonon, Windows voice if slow/fails) | 'phonon' | 'kokoro' | 'windows'
  orbitPhononVoice: 'Easton',
  orbitWinVoice: '', // a Microsoft voice name; empty = best English one on this PC
  orbitPauseMs: 900, // silence that ends your turn
  orbitStt: 'moonshine', // 'moonshine' (fast, English) | 'whisper' (multilingual)
  readAloudButtons: true,
  liveGeminiModel: 'gemini-3.8-live',
  liveGeminiVoice: 'Aoede',
  liveOpenaiModel: 'gpt-live-1',
  liveOpenaiVoice: 'marin',
  wakeOpensLive: true,
  talkFirst: true, // Orbit speaks first on a call and checks in when it goes quiet
  autoCall: true, // open a voice call by itself when Orbit starts
  checkinSecs: 45,
  maxWorkers: 3,
  imageModel: '',
  imageBaseUrl: '',
  googleClientId: '',
  googleEmail: '',
  backupModels: [], // [{ id, model, baseUrl, apiKeyEnc }]: tried in order when the main model hits a limit
  autoUpdate: true,
  visionModel: '', // used to read images when the main model can't see
  osintBeta: false, // hidden beta: Osint toolkit
  mcpServers: [], // [{ id, name, type: 'stdio'|'http', command, args, url, enabled, secretEnc }] secret = { env, headers }
  apiConnectors: [], // [{ id, name, baseUrl, auth, authHeader, headers, description, enabled, apiKeyEnc }]
  // Orbit's own model line: aliases over any provider. Empty model = use the main model.
  modelTiers: {}, // { spark|pulse|surge: { model, baseUrl, apiKeyEnc } }
  chatTier: '', // '' = main model, else a tier id
  orbiterTier: '', // '' = main model
  orbiterMode: 'ask', // ask | acceptEdits | plan | auto | bypass
  orbiterTheme: 'orbit-dark',
  orbiterLastFolder: '',
  orbiterAllow: [], // command prefixes Orbiter may run without asking
  orbiterHandoff: true, // (old, unused since 0.12.4)
  sandboxOn: false, // run Orbit's work in its own Linux (WSL2) instead of on this PC
  sandboxRamGb: 4,
  sandboxShares: [], // [{ path, mode: read | ask | full }]
  sandboxCleanedAt: 0,
  // Phone Link (0.13.1): the Orbit Remote phone app. Everything runs here; the phone is a remote screen.
  phoneLinkEnabled: false, // off by default: no server, no tunnel, nothing listening
  phoneLinkLan: true, // let phones on the same network connect directly
  phoneLinkPort: 47821,
  phoneLinkRemote: 'cloudflare', // how a phone on another network reaches this PC: 'cloudflare' (quick tunnel + ntfy rendezvous) | 'relay' (your own relay) | 'off' (same network only)
  phoneLinkRelayUrl: '', // wss://your-relay.example.com (relay/ in this repo)
  phoneLinkNoThirdParty: false, // true: never use Cloudflare or ntfy.sh for Phone Link, whatever else is set
  phoneLinkRendezvous: 'https://ntfy.sh', // ntfy server for the encrypted "where is my laptop" note (self-hosted ntfy works too)
  // v14-D start
  pptTemplate: '', // a .pptx/.potx whose colours, fonts and background PPTX exports use
  // v14-D end
  orbiterHandoffMode: 'off', // off: only when the user asks for Orbiter by name | suggest: may offer, hands off only after a yes
  // v14-A start
  autoMemory: true, // after each task, save durable facts, results, decisions and short forms to memory
  memoryEmbeddings: 'auto', // 'auto' (use the provider's embeddings when it has them) | 'off' (keywords only)
  embedModel: '', // embeddings model; empty = a known default for OpenAI / Google, else keywords only
  // v14-A end
};
// The assistant's display name: trimmed, at most 24 characters, "Orbit" when empty.
function assistantNameOf(s) {
  const n = String((s && s.assistantName) || '').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
  return n || 'Orbit';
}
const LIST_KEYS = new Set(['backupModels', 'mcpServers', 'apiConnectors', 'modelTiers']);
const TIER_IDS = ['spark', 'pulse', 'surge'];
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {} }

// Google AI Studio: people paste the native base URL (or a "models/..." name). Orbit speaks the
// OpenAI-compatible API, which lives under /v1beta/openai, so fix both quietly.
function fixGoogleUrl(u) {
  const s = String(u || '').trim();
  if (!/generativelanguage\.googleapis\.com/i.test(s) || /\/openai\/?$/i.test(s)) return s;
  return 'https://generativelanguage.googleapis.com/v1beta/openai';
}
function fixModelName(m, u) {
  const s = String(m || '').trim();
  return /generativelanguage\.googleapis\.com/i.test(String(u || '')) ? s.replace(/^models\//, '') : s;
}

const SECRET_KEYS = ['liveGeminiKey', 'liveOpenaiKey', 'googleClientSecret', 'googleRefresh', 'netlifyToken', 'imageApiKey', 'hibpKey', 'phoneLinkRelayToken'];
// v14-B start
SECRET_KEYS.push('braveSearchKey', 'tavilyKey', 'serperKey'); // optional keyed search providers
// v14-B end

const DEFAULT_TASKS = [
  {
    id: 'morning-brief',
    name: 'Morning brief',
    kind: 'daily',
    time: '08:00',
    enabled: false,
    prompt: 'Give me my morning brief. Check memory for what I am working on and anything due soon, note the date, and tell me the 3 things most worth my attention today. Keep it short.',
    lastRun: null,
  },
  {
    id: 'check-in',
    name: 'Check-in',
    kind: 'interval',
    everyHours: 3,
    enabled: false,
    prompt: 'Quiet check-in. Look at memory and open tasks. If something genuinely needs me (a deadline today, a task stuck waiting on me), message me in one or two lines. If nothing does, reply with exactly NOTHING_TO_REPORT.',
    lastRun: null,
  },
];

const SEED_MEMORY = {
  'USER.md': '# About me\n\n- Name: \n- What I am working on: \n- How I like answers: short, answer first.\n',
  'ORBIT.md': '# Orbit\n\nThings Orbit has learned about how to work with me. Orbit keeps this file up to date.\n',
};

class Store {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.safe = safeStorage;
    this.memoryDir = path.join(dir, 'memory');
    this.skillsDir = path.join(dir, 'skills');
    this.workDir = path.join(dir, 'workspace');
    for (const d of [dir, this.memoryDir, this.skillsDir, this.workDir]) fs.mkdirSync(d, { recursive: true });
    for (const [f, c] of Object.entries(SEED_MEMORY)) {
      const p = path.join(this.memoryDir, f);
      if (!fs.existsSync(p)) fs.writeFileSync(p, c);
    }
    const skill = path.join(this.skillsDir, 'example-skill.md');
    if (!fs.existsSync(skill)) fs.writeFileSync(skill, '# Example skill\nWhen: the user asks for a study plan.\n\nSteps:\n1. Ask which exam and how many days are left.\n2. Split topics by weight.\n3. Give a day-by-day table.\n');
  }

  _file(name) { return path.join(this.dir, name); }
  // Windows can briefly lock a file (antivirus, search indexer, backup tools). A failed read
  // must never look like an empty file, or the next save writes a tiny patch over everything.
  _read(name, fallback) {
    const p = this._file(name);
    for (let i = 0; i < 6; i++) {
      try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
      catch (e) {
        if (e.code === 'ENOENT') break;
        if (i < 5) { sleepSync(40 * (i + 1)); continue; }
        try { return JSON.parse(fs.readFileSync(p + '.bak', 'utf8')); } catch {}
        const err = new Error(`Couldn't read ${name}: ${e.message}`); err.unreadable = true; throw err;
      }
    }
    try { return JSON.parse(fs.readFileSync(p + '.bak', 'utf8')); } catch {}
    return fallback;
  }
  _write(name, data) {
    const p = this._file(name);
    const text = JSON.stringify(data, null, 2);
    let lastErr;
    for (let i = 0; i < 6; i++) {
      try {
        fs.writeFileSync(p + '.tmp', text);
        fs.renameSync(p + '.tmp', p);
        lastErr = null; break;
      } catch (e) { lastErr = e; sleepSync(40 * (i + 1)); }
    }
    if (lastErr) fs.writeFileSync(p, text); // last resort: write in place
    try { fs.writeFileSync(p + '.bak', text); } catch {}
  }
  _raw(forWrite) {
    // Settings are owned by this process: read once, then keep the last good copy in memory.
    if (!this._settingsRaw) {
      try { this._settingsRaw = this._read('settings.json', {}); }
      catch (e) { if (!forWrite) { this._log('read failed: ' + e.message); return {}; } throw e; } // retried next time; never saved over
    }
    return this._settingsRaw;
  }
  _log(line) { try { fs.appendFileSync(this._file('settings.log'), `[${new Date().toISOString()}] ${line}\n`); } catch {} }

  // ----- settings -----
  getSettings() {
    const raw = this._raw();
    // 0.12.4: Orbiter thinks Quick by default (it was too slow on Model default). Applied once.
    if (!raw._m124 && raw === this._settingsRaw && Object.keys(raw).length) { raw._m124 = true; if (raw.orbiterThinking === 'default') raw.orbiterThinking = 'quick'; try { this._write('settings.json', raw); } catch {} }
    // v14 start: 0.12.3 made chat think Quick by default, which made answers shallow. Move a saved 'quick'
    // back to the model's normal thinking once; the user can pick Quick again in Settings.
    if (!raw._m140 && raw === this._settingsRaw && Object.keys(raw).length) { raw._m140 = true; if (raw.chatThinking === 'quick') raw.chatThinking = 'default'; try { this._write('settings.json', raw); } catch {} }
    // v14 end
    const s = { ...DEFAULT_SETTINGS, ...raw };
    s.assistantName = assistantNameOf(s);
    if (s.interfaceStyle !== 'companion') s.interfaceStyle = 'classic';
    s.apiKey = '';
    if (s.apiKeyEnc) {
      try {
        const buf = Buffer.from(s.apiKeyEnc, 'base64');
        s.apiKey = this.safe && this.safe.isEncryptionAvailable() ? this.safe.decryptString(buf) : buf.toString('utf8');
      } catch { s.apiKey = ''; }
    }
    s.baseUrl = fixGoogleUrl(s.baseUrl); s.model = fixModelName(s.model, s.baseUrl);
    for (const k of SECRET_KEYS) { s[k] = ''; if (s[k + 'Enc']) { try { s[k] = this._dec(s[k + 'Enc']); } catch { s[k] = ''; } } }
    s.backupModels = (Array.isArray(s.backupModels) ? s.backupModels : []).filter(b => b && b.model).map(b => {
      let apiKey = ''; if (b.apiKeyEnc) { try { apiKey = this._dec(b.apiKeyEnc); } catch {} }
      const bu = fixGoogleUrl(b.baseUrl || '');
      return { id: b.id, model: fixModelName(b.model, bu || s.baseUrl), baseUrl: bu, apiKey };
    });
    const tiers = {};
    for (const id of TIER_IDS) {
      const t = (s.modelTiers || {})[id]; if (!t || !t.model) continue;
      let apiKey = ''; if (t.apiKeyEnc) { try { apiKey = this._dec(t.apiKeyEnc); } catch {} }
      const bu = fixGoogleUrl(t.baseUrl || '');
      tiers[id] = { model: fixModelName(t.model, bu || s.baseUrl), baseUrl: bu, apiKey };
    }
    s.modelTiers = tiers;
    s.mcpServers = (Array.isArray(s.mcpServers) ? s.mcpServers : []).map(m => {
      let sec = {}; if (m.secretEnc) { try { sec = JSON.parse(this._dec(m.secretEnc)); } catch {} }
      const { secretEnc, ...rest } = m; return { ...rest, env: sec.env || {}, headers: sec.headers || {} };
    });
    s.apiConnectors = (Array.isArray(s.apiConnectors) ? s.apiConnectors : []).map(a => {
      let apiKey = ''; if (a.apiKeyEnc) { try { apiKey = this._dec(a.apiKeyEnc); } catch {} }
      const { apiKeyEnc, ...rest } = a; return { ...rest, apiKey };
    });
    s.telegramToken = '';
    if (s.telegramTokenEnc) { try { s.telegramToken = this._dec(s.telegramTokenEnc); } catch { s.telegramToken = ''; } }
    return s;
  }
  _enc(v) { return (this.safe && this.safe.isEncryptionAvailable() ? this.safe.encryptString(v) : Buffer.from(v, 'utf8')).toString('base64'); }
  _dec(b64) { const buf = Buffer.from(b64, 'base64'); return this.safe && this.safe.isEncryptionAvailable() ? this.safe.decryptString(buf) : buf.toString('utf8'); }
  getSettingsForUI() {
    const s = this.getSettings();
    s.hasTelegramToken = !!s.telegramToken; delete s.telegramToken; delete s.telegramTokenEnc;
    for (const k of SECRET_KEYS) { const v = s[k]; s['has_' + k] = !!v; s[k + 'Preview'] = v ? v.slice(0, 4) + '…' + v.slice(-4) : ''; delete s[k]; delete s[k + 'Enc']; }
    const hasKey = !!s.apiKey;
    const masked = hasKey ? s.apiKey.slice(0, 4) + '…' + s.apiKey.slice(-4) : '';
    delete s.apiKey; delete s.apiKeyEnc;
    s.backupModels = s.backupModels.map(b => ({ id: b.id, model: b.model, baseUrl: b.baseUrl, hasKey: !!b.apiKey, keyPreview: b.apiKey ? b.apiKey.slice(0, 4) + '…' + b.apiKey.slice(-4) : '' }));
    s.modelTiers = Object.fromEntries(Object.entries(s.modelTiers).map(([id, t]) => [id, { model: t.model, baseUrl: t.baseUrl, hasKey: !!t.apiKey, keyPreview: t.apiKey ? t.apiKey.slice(0, 4) + '…' + t.apiKey.slice(-4) : '' }]));
    s.mcpServers = s.mcpServers.map(({ env, headers, ...m }) => ({ ...m, envKeys: Object.keys(env || {}), headerKeys: Object.keys(headers || {}) }));
    s.apiConnectors = s.apiConnectors.map(({ apiKey, ...a }) => ({ ...a, hasKey: !!apiKey, keyPreview: apiKey ? apiKey.slice(0, 4) + '…' + apiKey.slice(-4) : '' }));
    return { ...s, hasKey, keyPreview: masked };
  }
  saveSettings(incoming) {
    const cur = this._raw(true);
    const next = { ...cur };
    for (const k of Object.keys(DEFAULT_SETTINGS)) if (!LIST_KEYS.has(k) && incoming[k] !== undefined) next[k] = incoming[k];
    if (incoming.assistantName !== undefined) next.assistantName = assistantNameOf(incoming);
    if (incoming.interfaceStyle !== undefined) next.interfaceStyle = incoming.interfaceStyle === 'companion' ? 'companion' : 'classic';
    // v14-A start: remember which settings the user actually changed from what they had, so a later
    // change of a default can move only the settings nobody chose.
    const changed = Object.keys(DEFAULT_SETTINGS).filter(k => !LIST_KEYS.has(k) && incoming[k] !== undefined && JSON.stringify(incoming[k]) !== JSON.stringify(cur[k] !== undefined ? cur[k] : DEFAULT_SETTINGS[k]));
    next._m140 = true; // v14: settings saved by this version are the user's choice; the one-time thinking move skips them
    if (changed.length) next._userSet = { ...(cur._userSet || {}), ...Object.fromEntries(changed.map(k => [k, true])) };
    // v14-A end
    if (typeof incoming.apiKey === 'string' && incoming.apiKey.trim()) {
      const key = incoming.apiKey.trim();
      const enc = this.safe && this.safe.isEncryptionAvailable() ? this.safe.encryptString(key) : Buffer.from(key, 'utf8');
      next.apiKeyEnc = enc.toString('base64');
    }
    if (incoming.clearKey) delete next.apiKeyEnc;
    if (Array.isArray(incoming.backupModels)) {
      const old = new Map((Array.isArray(cur.backupModels) ? cur.backupModels : []).map(b => [b.id, b]));
      next.backupModels = incoming.backupModels.filter(b => b && String(b.model || '').trim()).slice(0, 8).map(b => {
        const id = b.id || Math.random().toString(36).slice(2, 10);
        const row = { id, model: String(b.model).trim(), baseUrl: String(b.baseUrl || '').trim() };
        if (typeof b.apiKey === 'string' && b.apiKey.trim()) row.apiKeyEnc = this._enc(b.apiKey.trim());
        else if (!b.clearKey && old.get(id) && old.get(id).apiKeyEnc) row.apiKeyEnc = old.get(id).apiKeyEnc;
        return row;
      });
    }
    if (incoming.modelTiers && typeof incoming.modelTiers === 'object') {
      const old = cur.modelTiers || {}; const out = {};
      for (const id of TIER_IDS) {
        const t = incoming.modelTiers[id]; if (t === undefined) { if (old[id]) out[id] = old[id]; continue; }
        if (!t || !String(t.model || '').trim()) continue;
        const row = { model: String(t.model).trim(), baseUrl: String(t.baseUrl || '').trim() };
        if (typeof t.apiKey === 'string' && t.apiKey.trim()) row.apiKeyEnc = this._enc(t.apiKey.trim());
        else if (!t.clearKey && row.baseUrl && old[id] && old[id].apiKeyEnc) row.apiKeyEnc = old[id].apiKeyEnc; // no own base URL = the Brain's provider and key
        out[id] = row;
      }
      next.modelTiers = out;
    }
    const rid = () => Math.random().toString(36).slice(2, 10);
    if (Array.isArray(incoming.mcpServers)) {
      const old = new Map((Array.isArray(cur.mcpServers) ? cur.mcpServers : []).map(m => [m.id, m]));
      next.mcpServers = incoming.mcpServers.filter(m => m && String(m.name || '').trim() && (m.command || m.url)).slice(0, 20).map(m => {
        const id = m.id || rid();
        const row = { id, name: String(m.name).trim().slice(0, 40), type: m.type === 'http' ? 'http' : 'stdio', command: String(m.command || '').trim(), args: String(m.args || '').trim(), url: String(m.url || '').trim(), enabled: m.enabled !== false };
        let sec = null;
        if (m.env || m.headers) sec = { env: m.env || {}, headers: m.headers || {} };
        if (sec && (Object.keys(sec.env).length || Object.keys(sec.headers).length)) row.secretEnc = this._enc(JSON.stringify(sec));
        else if (!m.clearSecret && old.get(id) && old.get(id).secretEnc) row.secretEnc = old.get(id).secretEnc;
        return row;
      });
    }
    if (Array.isArray(incoming.apiConnectors)) {
      const old = new Map((Array.isArray(cur.apiConnectors) ? cur.apiConnectors : []).map(a => [a.id, a]));
      next.apiConnectors = incoming.apiConnectors.filter(a => a && String(a.name || '').trim() && String(a.baseUrl || '').trim()).slice(0, 20).map(a => {
        const id = a.id || rid();
        const row = { id, name: String(a.name).trim().slice(0, 40), baseUrl: String(a.baseUrl).trim(), auth: ['bearer', 'raw', 'header', 'query', 'none'].includes(a.auth) ? a.auth : 'bearer', authHeader: String(a.authHeader || '').trim(), headers: a.headers && typeof a.headers === 'object' ? a.headers : {}, description: String(a.description || '').slice(0, 600), enabled: a.enabled !== false };
        if (typeof a.apiKey === 'string' && a.apiKey.trim()) row.apiKeyEnc = this._enc(a.apiKey.trim());
        else if (!a.clearKey && old.get(id) && old.get(id).apiKeyEnc) row.apiKeyEnc = old.get(id).apiKeyEnc;
        return row;
      });
    }
    for (const k of SECRET_KEYS) {
      if (typeof incoming[k] === 'string' && incoming[k].trim()) next[k + 'Enc'] = this._enc(incoming[k].trim());
      if (incoming['clear_' + k]) delete next[k + 'Enc'];
    }
    if (typeof incoming.telegramToken === 'string' && incoming.telegramToken.trim()) {
      next.telegramTokenEnc = this._enc(incoming.telegramToken.trim());
      next.telegramChatId = ''; // a new bot needs pairing again
    }
    const lost = ['baseUrl', 'model', 'apiKeyEnc'].filter(k => cur[k] && !next[k]);
    if (lost.length && !incoming.clearKey) this._log(`warning: save would drop ${lost.join(', ')}; keeping them`), lost.forEach(k => (next[k] = cur[k]));
    this._settingsRaw = next;
    this._write('settings.json', next);
    this._log('saved ' + Object.keys(incoming).filter(k => !/key|token|secret|refresh/i.test(k)).join(', '));
  }

  // ----- thread -----
  getThread() { return this._read('thread.json', []); }
  saveThread(t) { this._write('thread.json', t.slice(-400)); }
  clearThread() { this._write('thread.json', []); }

  // ----- tasks -----
  getTasks() {
    const saved = this._read('tasks.json', null);
    if (!saved) { this._write('tasks.json', DEFAULT_TASKS); return DEFAULT_TASKS; }
    return saved;
  }
  saveTasks(t) { this._write('tasks.json', t); }
  addTask(task) { const t = this.getTasks(); t.push(task); this.saveTasks(t); return task; }
  updateTask(id, patch) { const t = this.getTasks().map(x => (x.id === id ? { ...x, ...patch } : x)); this.saveTasks(t); }
  deleteTask(id) { this.saveTasks(this.getTasks().filter(x => x.id !== id)); }

  // ----- memory -----
  _safeName(name) {
    const clean = String(name).replace(/\\/g, '/').replace(/\.\.+/g, '').replace(/^\/+/, '');
    return clean.endsWith('.md') ? clean : clean + '.md';
  }
  listMemory() {
    const out = [];
    const walk = (d, rel) => {
      for (const f of fs.readdirSync(d)) {
        const full = path.join(d, f);
        const r = rel ? rel + '/' + f : f;
        if (fs.statSync(full).isDirectory()) walk(full, r);
        else if (f.endsWith('.md')) out.push({ name: r, size: fs.statSync(full).size, updated: fs.statSync(full).mtimeMs });
      }
    };
    walk(this.memoryDir, '');
    return out.sort((a, b) => b.updated - a.updated);
  }
  readMemory(name) {
    try { return fs.readFileSync(path.join(this.memoryDir, this._safeName(name)), 'utf8'); } catch { return null; }
  }
  writeMemory(name, content) {
    const p = path.join(this.memoryDir, this._safeName(name));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  listSkills() {
    return fs.readdirSync(this.skillsDir).filter(f => f.endsWith('.md')).map(f => {
      const body = fs.readFileSync(path.join(this.skillsDir, f), 'utf8');
      const first = body.split('\n').find(l => l.trim()) || f;
      return { name: f.replace(/\.md$/, ''), title: first.replace(/^#\s*/, ''), when: (body.match(/^When:(.*)$/m) || [, ''])[1].trim() };
    });
  }
  readSkill(name) { try { return fs.readFileSync(path.join(this.skillsDir, this._safeName(name)), 'utf8'); } catch { return null; } }
  writeSkill(name, content) { fs.writeFileSync(path.join(this.skillsDir, this._safeName(name)), content); }

  // ----- usage -----
  getUsage() {
    const u = this._read('usage.json', {});
    const today = new Date().toISOString().slice(0, 10);
    return { today, tokensToday: (u[today] || 0), all: u };
  }
  addUsage(tokens) {
    const u = this._read('usage.json', {});
    const today = new Date().toISOString().slice(0, 10);
    u[today] = (u[today] || 0) + (tokens || 0);
    this._write('usage.json', u);
  }
}

module.exports = { fixGoogleUrl, fixModelName, Store, DEFAULT_SETTINGS, assistantNameOf };
