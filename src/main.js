// Orbit — main process: window, tray, notifications, settings, scheduler, IPC.
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, globalShortcut, nativeImage, safeStorage, shell, powerMonitor, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Agent } = require('./agent');
const { Store } = require('./store');
const { Scheduler } = require('./scheduler');
const { Phone } = require('./phone');
const { Live } = require('./live');
const { VoiceCache } = require('./voice-cache');
const { Updater, updateInProgress } = require('./updater');
const { Orbiter, TIERS, MODES } = require('./orbiter');
const { Sandbox } = require('./sandbox');
const { Browser } = require('./browser');
// Phone Link: every IPC handler is also kept here, so a paired phone can call the same ones (src/link/desktop.js).
const ipcHandlers = new Map();
{ const handle = ipcMain.handle.bind(ipcMain); ipcMain.handle = (ch, fn) => { ipcHandlers.set(ch, fn); return handle(ch, fn); }; }
let phoneLink = null;
// Lets the on-device voice models use several CPU threads.
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');

let win = null;
let tray = null;
let quitting = false;
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');

const store = new Store(app.getPath('userData'), safeStorage);
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); if (phoneLink) phoneLink.forward(channel, payload); };
const updater = new Updater({ app, send: (c, p) => send(c, p) });
// Quit for real so the update can replace the files: close windows, stop helpers, and force exit if anything hangs.
// A background download finished: install now if Orbit is idle and you're not using it, else at the next idle moment or on quit.
function orbitIdle() { return !agent.mainBusy && !(agent.stepCtls && agent.stepCtls.size) && !(agent.workers && agent.workers.size) && !(orbiter && orbiter.busy && orbiter.busy.size); }
// Not using Orbit right now: its window is hidden, minimised, in the background, or the PC has been idle 3 min.
function userNotLooking() { let idle = 0; try { idle = powerMonitor.getSystemIdleTime(); } catch {} return !(win && win.isVisible() && !win.isMinimized() && win.isFocused()) || idle >= 180; }
updater.onReady = (st) => {
  send('agent:event', { type: 'notice', title: `Orbit ${st.latest} is ready`, text: 'It installs by itself when Orbit is idle, or now from Settings → Updates.' });
  clearInterval(updater._idleTimer);
  const tryNow = () => { if (updater.state.status !== 'ready') return clearInterval(updater._idleTimer); if (orbitIdle() && userNotLooking() && !(phoneLink && phoneLink.inUse())) { clearInterval(updater._idleTimer); updater.apply(); } };
  updater._idleTimer = setInterval(tryNow, 30 * 1000); updater._tryNow = tryNow; tryNow();
};
updater.onQuit = () => { quitting = true; setTimeout(() => app.exit(0), 3000); try { app.quit(); } catch { app.exit(0); } };

function showWindow() {
  if (!win) createWindow();
  win.show();
  win.focus();
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: (body || '').slice(0, 240), icon: ICON, silent: false });
  n.on('click', () => { showWindow(); if (onClick) onClick(); });
  n.show();
}

let live = null;
const agent = new Agent({
  store,
  emit: (evt) => {
    // Approvals and questions from an Orbiter session belong in the Orbiter window.
    if (String(evt.lane || '').startsWith('orb-')) {
      const session = String(evt.lane).slice(4);
      sendOrb('orbiter:event', { ...evt, session });
      if (evt.type === 'approval_done' || evt.type === 'question_done') send('agent:event', { type: 'orbiter_answered', session });
      if (evt.type === 'approval' || evt.type === 'question') {
        // Also tell the rest of the app, so a question is never stuck in an Orbiter view nobody is looking at.
        const sess = orbiter && orbiter.session(session);
        send('agent:event', { type: 'orbiter_needs_you', session, project: (sess && sess.projectId) || null, name: (sess && sess.name) || 'Orbiter', text: evt.question || evt.title || '' });
        if (!(win && win.isVisible() && win.isFocused())) notify('Orbiter needs you', evt.title || evt.question || '');
      }
      return;
    }
    send('agent:event', evt); if (live) live.onAgentEvent(evt);
  },
  // Orbit reaching out: a desktop notification when the window is not in front,
  // and a phone ping when the user is away from the laptop (or always, if they chose that).
  reachOut: (title, body, meta = {}) => {
    const focused = win && win.isVisible() && win.isFocused();
    if (!focused) notify(title, body);
    if (shouldPingPhone(focused)) phone.send({ title, body, ...meta });
  },
});

function userAway() {
  const s = store.getSettings();
  let idle = 0, locked = false;
  try { idle = powerMonitor.getSystemIdleTime(); locked = powerMonitor.getSystemIdleState(60) === 'locked'; } catch {}
  return locked || idle >= (Number(s.phoneIdleMinutes) || 3) * 60;
}
function shouldPingPhone(focused) {
  const s = store.getSettings();
  if (!s.ntfyEnabled && !s.telegramEnabled) return false;
  if (s.phoneWhen === 'never') return false;
  if (s.phoneWhen === 'always') return !focused || userAway();
  return userAway();
}

// Orbiter lives inside the main window (as a frame in the Orbiter view and in each project), so its events go to those frames.
function sendOrb(channel, payload) {
  if (phoneLink) phoneLink.forward(channel, payload);
  if (!win || win.isDestroyed()) return;
  try { for (const f of win.webContents.mainFrame.framesInSubtree) { if (f !== win.webContents.mainFrame && /orbiter\.html/.test(f.url || '')) f.send(channel, payload); } } catch {}
}
const orbiter = new Orbiter({ agent, store, emit: (evt) => { sendOrb('orbiter:event', evt); if (evt.type === 'orbiter_busy' || evt.type === 'orbiter_sessions') send('agent:event', { type: 'orbiter_changed' }); if (evt.type === 'model_switch') send('agent:event', { ...evt, orbiter: true }); /* v14-A: toast in the main window */ } });
agent.orbiter = orbiter;
// v14-D start
const { Workspaces, registerIpc: wsIpc } = require('./workspace');
const { Artifacts, registerIpc: artIpc } = require('./artifacts');
agent.workspaces = new Workspaces({ dir: store.dir, workDir: store.workDir, emit: (e) => agent.emit(e) });
agent.artifacts = new Artifacts({ dir: store.dir, store, emit: (e) => agent.emit(e) });
wsIpc(ipcMain, agent, agent.workspaces); artIpc(ipcMain, agent, agent.artifacts);
// v14-D end
agent.openOrbiter = (sessionId) => openOrbiter(sessionId);
function openOrbiter(sessionId) {
  showWindow();
  const sess = sessionId ? orbiter.session(sessionId) : null;
  send('ui:orbiter', { session: sessionId || null, project: (sess && sess.projectId) || null });
}

live = new Live({ store, agent, emit: (evt) => send('live:event', evt) });

const phone = new Phone({
  store,
  log: (m) => console.log('[phone]', m),
  onAnswer: (id, text) => {
    if (String(id).startsWith('test-')) { notify('Orbit', `Your phone replied: ${text}`); send('agent:event', { type: 'notice', title: 'Phone connected', text: `Your phone replied "${text}". Replies work.` }); return; }
    if (!agent.answerFromPhone(id, text)) agent.handleUser(text, [], 'phone');
  },
  onMessage: (text, channel) => agent.handleUser(text, [], channel),
});
phone.onPaired = () => send('settings:changed', { why: 'telegram' });
agent.onResolved = (id) => phone.answered(id);
agent.replyToPhone = (text, channel) => {
  const s = store.getSettings();
  if (channel === 'telegram' && s.telegramEnabled) phone._sendTelegram('Orbit', text).catch(() => {});
  else if (channel === 'ntfy' && s.ntfyEnabled) phone._sendNtfy('Orbit', text).catch(() => {});
};

const scheduler = new Scheduler({
  store,
  run: async (task) => {
    await agent.runProactive(task);
    send('tasks:changed', store.getTasks());
  },
});
agent.scheduler = scheduler;

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 880,
    minHeight: 580,
    backgroundColor: '#1a1917',
    title: 'Orbit',
    icon: ICON,
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegrationInSubFrames: true, // the embedded Orbiter frame gets the same bridge
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // keeps the wake word listening while Orbit sits in the tray
      autoplayPolicy: 'no-user-gesture-required', // Orbit's voice can speak a finished task without a click
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.on('close', (e) => {
    if (!quitting && store.getSettings().closeToTray !== false) { e.preventDefault(); win.hide(); }
  });
  for (const ev of ['hide', 'minimize', 'blur']) win.on(ev, () => setTimeout(() => updater._tryNow && updater._tryNow(), 2000));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Orbit');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Orbit', click: showWindow },
    { label: 'Run morning brief now', click: () => { const t = store.getTasks().find(x => x.id === 'morning-brief'); if (t) scheduler.runNow(t.id); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// ---------- IPC ----------
ipcMain.handle('settings:get', () => store.getSettingsForUI());
ipcMain.handle('settings:save', (_e, s) => {
  const wasSb = !!store.getSettings().sandboxOn;
  store.saveSettings(s);
  if (!!store.getSettings().sandboxOn !== wasSb) sandboxToggled();
  const cur = store.getSettings();
  app.setLoginItemSettings({ openAtLogin: !!cur.startWithWindows, args: ['--hidden'] });
  registerHotkey();
  ensurePhoneIds();
  phone.restart();
  updater.startAuto(cur.autoUpdate !== false);
  agent.retarget(); // a new model choice takes over running work at once
  sendOrb('orbiter:event', { type: 'models_changed' }); send('agent:event', { type: 'models_changed' });
  return store.getSettingsForUI();
});
// ---------- files Orbit made ----------
const fileOk = (p) => typeof p === 'string' && fs.existsSync(p);
ipcMain.handle('file:open', (_e, p) => fileOk(p) ? shell.openPath(p) : 'File not found');
ipcMain.handle('file:reveal', (_e, p) => { if (fileOk(p)) shell.showItemInFolder(p); return fileOk(p); });
ipcMain.handle('file:saveAs', async (_e, p) => {
  if (!fileOk(p)) return { ok: false, error: 'File not found' };
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), path.basename(p)) });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.copyFileSync(p, r.filePath); return { ok: true, path: r.filePath };
});
// ---------- connectors ----------
ipcMain.handle('passwords:list', () => agent.passwords.list());
ipcMain.handle('passwords:save', (_e, l) => { const r = agent.passwords.save(l || {}); if (l && l.password) agent.scrubSecret(l.password); return r; });
ipcMain.handle('passwords:remove', (_e, id) => agent.passwords.remove(id));
ipcMain.handle('passwords:reveal', (_e, id) => { const s = agent.passwords.secret(id); return s ? s.password : ''; });
ipcMain.handle('connectors:status', () => agent.connectors.status());
ipcMain.handle('connectors:presets', () => require('./connectors').API_PRESETS);
ipcMain.handle('connectors:save', async (_e, patch) => {
  const out = {};
  if (Array.isArray(patch.mcpServers)) out.mcpServers = patch.mcpServers;
  if (Array.isArray(patch.apiConnectors)) out.apiConnectors = patch.apiConnectors;
  store.saveSettings(out);
  agent.connectors.restart().catch(() => {});
  return { settings: store.getSettingsForUI(), status: agent.connectors.status() };
});
ipcMain.handle('connectors:restart', async () => { agent.connectors.stopAll(); agent.connectors.clients.clear(); await agent.connectors.restart(); return agent.connectors.status(); });
ipcMain.handle('update:state', () => updater.state);
ipcMain.handle('update:check', () => updater.check(false));
ipcMain.handle('update:install', () => updater.install());
ipcMain.handle('phone:test', async () => { try { const n = await phone.test(); return n ? { ok: true, message: `Sent to ${n} channel${n > 1 ? 's' : ''}. Check your phone.` } : { ok: false, message: 'Turn on ntfy or Telegram first (and pair Telegram).' }; } catch (e) { return { ok: false, message: e.message }; } });
ipcMain.handle('phone:status', () => phone.status);
ipcMain.handle('phone:newTopic', () => { store.saveSettings({ ntfyTopic: Phone.newTopic() }); phone.restart(); return store.getSettingsForUI(); });
ipcMain.handle('phone:unpairTelegram', () => { store.saveSettings({ telegramChatId: '', telegramPairCode: Phone.newPairCode() }); phone.restart(); return store.getSettingsForUI(); });
ipcMain.handle('wake:model', () => fs.readFileSync(path.join(__dirname, '..', 'assets', 'vosk-model-small-en-us-0.15.tar.gz')));
ipcMain.handle('wake:heard', () => { showWindow(); return true; });

function ensurePhoneIds() {
  const s = store.getSettings();
  const patch = {};
  if (!s.ntfyTopic) patch.ntfyTopic = Phone.newTopic();
  if (!s.telegramPairCode) patch.telegramPairCode = Phone.newPairCode();
  if (Object.keys(patch).length) { try { store.saveSettings(patch); } catch (e) { console.error(e); } }
}
ipcMain.handle('live:status', () => live.status());
ipcMain.handle('live:start', async () => { try { return { ok: true, ...(await live.start()) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('live:stop', () => { live.stop(); return true; });
ipcMain.handle('live:mute', (_e, m) => { live.setMuted(m); return true; });
ipcMain.on('live:audio', (_e, buf) => live.audio(buf));
ipcMain.handle('voice:turn', (_e, t) => { live.turn(t || {}); return true; });
ipcMain.handle('voice:interrupt', (_e, t) => { live.interrupt(t || {}); return true; });
ipcMain.on('voice:talking', (_e, on) => live.talking(on));
ipcMain.on('voice:opener', () => live.opener());
ipcMain.handle('voice:brainTest', async () => {
  const s = store.getSettings(); const t0 = Date.now();
  const model = s.voiceModel || s.fastModel || s.model;
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 25000);
    const r = await fetch(String(s.baseUrl || '').replace(/\/+$/, '') + '/chat/completions', { method: 'POST', signal: ctl.signal, headers: agent._headers(s), body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with just: ok' }], max_tokens: 16 }) });
    clearTimeout(tm);
    const body = await r.text();
    if (!r.ok) return { ok: false, error: `${model}: HTTP ${r.status} ${body.slice(0, 200)}` };
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) { return { ok: false, error: `${model}: ${e.name === 'AbortError' ? 'no answer in 25 s' : e.message}` }; }
});
ipcMain.on('voice:speaking', (_e, on) => live.speakingNow(on));
ipcMain.handle('voice:log', (_e, line) => { try { require('fs').appendFileSync(require('path').join(app.getPath('userData'), 'voice.log'), `[${new Date().toISOString()}] ${String(line).slice(0, 2000)}\n`); } catch {} return true; });
let voiceCache = null;
ipcMain.handle('voice:base', async () => {
  if (!voiceCache) voiceCache = new VoiceCache(path.join(app.getPath('userData'), 'models'), (p) => send('voice:progress', p));
  return voiceCache.start();
});
ipcMain.handle('voice:cached', () => {
  const d = path.join(app.getPath('userData'), 'models', 'hf', 'onnx-community');
  return ['silero-vad', 'Kokoro-82M-v1.0-ONNX'].every(m => fs.existsSync(path.join(d, m)));
});
// ----- Home, projects, updates -----
const hub = agent.hub;
ipcMain.handle('ui:scope', (_e, scope) => { agent.viewScope = scope || 'main'; return true; });
ipcMain.handle('projects:list', () => hub.projects().map(p => ({ ...p, busy: agent.projectBusy(p.id), files: hub.listFiles(p.id).length })));
ipcMain.handle('projects:get', (_e, id) => { const p = hub.project(id); return p ? { ...p, busy: agent.projectBusy(id), folder: hub.filesDir(id), fileList: hub.listFiles(id).slice(0, 100).map(({ path: _p, ...f }) => f) } : null; });
ipcMain.handle('projects:create', (_e, d) => hub.createProject(d || {}));
ipcMain.handle('projects:update', (_e, id, patch) => { const allowed = {}; for (const k of ['name', 'about', 'brief', 'tier']) if (patch && typeof patch[k] === 'string') allowed[k] = patch[k]; const r = hub.updateProject(id, allowed); if (allowed.tier !== undefined) agent.retarget('proj-' + id); return r; });
// ----- one model picker for chat, projects and Orbiter -----
// scope: 'main' (chat), 'proj:<id>' (a project), 'orb:<id>' (an Orbiter session). tier: '' = main model, or spark/pulse/surge.
ipcMain.handle('models:choices', () => agent.modelChoices());
ipcMain.handle('models:pick', (_e, scope, tier) => {
  tier = ['', 'spark', 'pulse', 'surge'].includes(tier) ? tier : '';
  scope = String(scope || 'main');
  if (scope === 'main') { store.saveSettings({ chatTier: '' }); agent.retarget('main'); agent.retarget('side-*'); }
  else if (scope.startsWith('proj:')) { hub.updateProject(scope.slice(5), { tier }); agent.retarget('proj-' + scope.slice(5)); }
  else if (scope.startsWith('orb:')) { orbiter.updateSession(scope.slice(4), { tier }); agent.retarget('orb-' + scope.slice(4)); }
  const t = agent.tierSettings(tier);
  send('agent:event', { type: 'models_changed' }); sendOrb('orbiter:event', { type: 'models_changed' });
  return { ok: true, model: t.model, label: t.label };
});
ipcMain.handle('projects:delete', (_e, id) => { agent.stopLane('proj-' + id); hub.deleteProject(id); return true; });
ipcMain.handle('projects:thread', (_e, id) => hub.thread(id).filter(m => m.ui));
ipcMain.handle('projects:clear', (_e, id) => { hub.clearThread(id); return true; });
// v14-C start
ipcMain.handle('projects:send', (_e, id, text, att, opts) => { agent.projectSend(id, text, att || [], opts || {}); return true; });
// v14-C end
ipcMain.handle('projects:stop', (_e, id) => agent.stopLane('proj-' + id));
ipcMain.handle('projects:openFolder', (_e, id) => { const d = hub.filesDir(id); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); return true; });
ipcMain.handle('projects:openFile', (_e, id, name) => { const f = hub.listFiles(id).find(x => x.name === name); if (f) shell.openPath(f.path); return !!f; });
ipcMain.handle('panels:list', () => hub.panels());
ipcMain.handle('panels:create', (_e, d) => { const p = hub.addPanel({ title: d.title || 'New panel', prompt: d.prompt, everyMinutes: d.everyMinutes }); agent.refreshPanel(p.id); return p; });
ipcMain.handle('panels:update', (_e, id, patch) => { const allowed = {}; for (const k of ['title', 'prompt', 'everyMinutes']) if (patch && patch[k] !== undefined) allowed[k] = patch[k]; const p = hub.updatePanel(id, allowed); if (allowed.prompt) agent.refreshPanel(id); return p; });
ipcMain.handle('panels:move', (_e, id, dir) => { hub.movePanel(id, dir); return hub.panels(); });
ipcMain.handle('panels:delete', (_e, id) => { hub.deletePanel(id); return true; });
ipcMain.handle('panels:refresh', (_e, id) => { agent.refreshPanel(id); return true; });
ipcMain.handle('updates:list', () => hub.updates());
ipcMain.handle('updates:read', (_e, ids) => { hub.markRead(ids || null); return hub.unread(); });
ipcMain.handle('updates:clear', () => { hub.clearUpdates(); return true; });
ipcMain.handle('home:summary', () => ({ unread: hub.unread(), tasks: store.getTasks().filter(t => t.enabled).length, projects: hub.projects().length, busy: agent.mainBusy, workers: agent.workers.size }));
ipcMain.handle('settings:test', async () => agent.testConnection());
ipcMain.handle('settings:models', async () => { try { return { ok: true, models: await agent.listModels() }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('thread:get', () => store.getThread().filter(m => m.ui));
ipcMain.handle('thread:clear', () => { store.clearThread(); return true; });
// v14-C start: opts = { study }
ipcMain.handle('chat:send', async (_e, text, attachments, opts) => { agent.handleUser(text, attachments || [], undefined, opts || {}); return true; });
// v14-C end
ipcMain.handle('chat:edit', async (_e, scope, id, text) => { try { await agent.editMessage(scope, id, String(text || '')); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('chat:stop', () => { agent.stop(); return true; });
ipcMain.handle('lane:stop', (_e, id) => agent.stopLane(id));
ipcMain.handle('google:connect', async () => {
  try { const email = await agent.google.connect((url) => shell.openExternal(url)); send('settings:changed'); return { ok: true, email }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('google:disconnect', () => { agent.google.disconnect(); return store.getSettingsForUI(); });
ipcMain.handle('approval:answer', (_e, id, approved) => agent.resolvePending(id, { approved }));
ipcMain.handle('question:answer', (_e, id, answer) => agent.resolvePending(id, { answer }));
ipcMain.handle('tasks:get', () => store.getTasks());
ipcMain.handle('tasks:toggle', (_e, id, enabled) => { store.updateTask(id, { enabled }); scheduler.reload(); return store.getTasks(); });
ipcMain.handle('tasks:delete', (_e, id) => { store.deleteTask(id); scheduler.reload(); return store.getTasks(); });
ipcMain.handle('tasks:runNow', (_e, id) => { scheduler.runNow(id); return true; });
ipcMain.handle('memory:list', () => store.listMemory());
ipcMain.handle('memory:read', (_e, name) => store.readMemory(name));
ipcMain.handle('memory:write', (_e, name, content) => { store.writeMemory(name, content); return true; });
ipcMain.handle('memory:openFolder', () => shell.openPath(store.memoryDir));
ipcMain.handle('usage:get', () => store.getUsage());
ipcMain.handle('voice:transcribe', async (_e, arrayBuffer, mime) => agent.transcribe(Buffer.from(arrayBuffer), mime));
ipcMain.handle('win:minimize', () => win.minimize());
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.handle('win:close', () => win.close());
ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dataDir: app.getPath('userData') }));

// ----- Orbiter -----
ipcMain.handle('orbiter:open', (_e, id) => { openOrbiter(id); return true; });
ipcMain.handle('orbiter:meta', () => ({ choices: agent.modelChoices(), tiers: TIERS, modes: MODES, settings: (({ orbiterTier, orbiterMode, orbiterTheme, orbiterAllow, modelTiers, model }) => ({ orbiterTier, orbiterMode, orbiterTheme, orbiterAllow, modelTiers, model }))(store.getSettingsForUI()), themes: orbiter.themes(), themesDir: orbiter.themesDir, version: app.getVersion() }));
ipcMain.handle('orbiter:sessions', () => orbiter.sessions());
ipcMain.handle('orbiter:session', (_e, id) => orbiter.session(id));
ipcMain.handle('orbiter:create', (_e, d) => orbiter.createSession(d || {}));
ipcMain.handle('orbiter:update', (_e, id, patch) => { const ok = {}; for (const k of ['name', 'tier', 'mode', 'folder']) if (patch && patch[k] !== undefined) ok[k] = patch[k]; const r = orbiter.updateSession(id, ok); if (ok.tier !== undefined) agent.retarget('orb-' + id); return r; });
ipcMain.handle('orbiter:project', (_e, pid) => { const p = pid && hub.project(pid); return p ? { id: p.id, name: p.name, color: p.color, folder: p.folder || hub.filesDir(p.id), tier: p.tier || '' } : null; });
ipcMain.handle('orbiter:delete', (_e, id) => { orbiter.deleteSession(id); return true; });
ipcMain.handle('orbiter:pending', (_e, id) => agent.pendingAsks('orb-' + id).map(e => ({ ...e, session: id })));
ipcMain.handle('orbiter:thread', (_e, id) => orbiter.thread(id).filter(m => m.ui || m.role === 'tool').map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : '', display: m.display, at: m.at, id: m.id, checkpoint: m.checkpoint, name: m.name, compact: m.compact, tool_calls: m.tool_calls ? m.tool_calls.map(c => ({ id: c.id, name: c.function.name, args: c.function.arguments })) : undefined, tool_call_id: m.tool_call_id })));
ipcMain.handle('orbiter:send', (_e, id, text) => { orbiter.send(id, text).catch(() => {}); return true; });
ipcMain.handle('orbiter:diffs', (_e, id) => orbiter.diffs(id));
ipcMain.handle('orbiter:clear', (_e, id) => { orbiter.clearThread(id); return true; });
ipcMain.handle('orbiter:stop', (_e, id) => orbiter.stop(id));
ipcMain.handle('orbiter:checkpoints', (_e, id) => orbiter.checkpoints(id).map(c => ({ id: c.id, at: c.at, prompt: c.prompt, files: c.files.map(f => f.path) })));
ipcMain.handle('orbiter:rewind', (_e, id, cp, opts) => { try { return { ok: true, ...orbiter.rewind(id, cp, opts || {}) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('orbiter:compact', async (_e, id, focus) => { try { return { ok: true, text: await orbiter.compact(id, focus) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('orbiter:init', (_e, id) => { orbiter.init(id).catch(() => {}); return true; });
ipcMain.handle('orbiter:memory', (_e, id) => { const s = orbiter.session(id); return s ? orbiter.memoryFiles(s.folder).map(m => ({ path: m.path, scope: m.scope, size: m.text.length })) : []; });
ipcMain.handle('orbiter:pickFolder', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('orbiter:openPath', (_e, p) => (p && fs.existsSync(p) ? shell.openPath(p) : 'not found'));
ipcMain.handle('orbiter:saveSettings', (_e, patch) => { const ok = {}; for (const k of ['orbiterTier', 'orbiterMode', 'orbiterTheme', 'orbiterAllow']) if (patch && patch[k] !== undefined) ok[k] = patch[k]; store.saveSettings(ok); return true; });
ipcMain.handle('orbiter:saveTheme', (_e, slug, data) => orbiter.saveTheme(slug, data || {}));
ipcMain.handle('orbiter:usage', () => store.getUsage());
ipcMain.handle('orbiter:win', () => true); // Orbiter is part of the main window now

function registerHotkey() {
  globalShortcut.unregisterAll();
  const key = store.getSettings().hotkey || 'Control+Shift+O';
  try { globalShortcut.register(key, () => { if (win && win.isVisible() && win.isFocused()) win.hide(); else { showWindow(); send('ui:focusInput'); } }); } catch (_) {}
}

// ---------- lifecycle ----------
if (updateInProgress(app)) {
  // An update is being copied in right now; it reopens Orbit itself when done.
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.affan.orbit');
    createWindow();
    createTray();
    registerHotkey();
    scheduler.start();
    setTimeout(() => agent.panelTick(), 8000);
    setInterval(() => agent.panelTick(), 60 * 1000);
    ensurePhoneIds();
    phone.restart();
    updater.startAuto(store.getSettings().autoUpdate !== false);
    agent.connectors.onChange = () => send('connectors:changed', agent.connectors.status());
    setTimeout(() => agent.connectors.restart().catch(e => console.error(e)), 3000);
    phoneLink.apply(store.getSettings()).catch(e => console.error('[phone link]', e));
  });
  app.on('before-quit', () => {
  if (updater.state.status === 'ready') { try { updater.apply({ relaunch: false }); } catch {} }
  if (agent && agent.browser) agent.browser.close(); live.stop(); phone.stopAll(); try { agent.connectors.stopAll(); } catch {} quitting = true; });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', (e) => { /* stay alive in tray */ });
}


// ---- Sandbox: Orbit's own computer, and the Computer panel that shows what it's doing ----
const sandbox = new Sandbox({ store, app, emit: (e) => { send('agent:event', e); if (e.type === 'computer_log') computerLog.push(e), computerLog.length > 300 && computerLog.shift(); } });
const computerLog = [];
agent.sandbox = sandbox; Browser.sandbox = sandbox;
function sandboxToggled() {
  // the browser switches between the sandbox and this PC on its next use
  if (agent.browser) agent.browser.close().catch(() => {});
  if (store.getSettings().sandboxOn) sandbox.warm().catch(() => {}); else sandbox.stop();
}
app.whenReady().then(() => { setTimeout(() => { if (store.getSettings().sandboxOn) sandbox.warm().catch(() => {}); else sandbox.status().catch(() => {}); }, 4000); sandbox.scheduleCleanup(); });
app.on('before-quit', () => sandbox.stop());
ipcMain.handle('sandbox:status', async () => ({ ...(await sandbox.status()), on: !!store.getSettings().sandboxOn, shares: sandbox.shares(), ramGb: store.getSettings().sandboxRamGb || 4, cleanedAt: store.getSettings().sandboxCleanedAt || 0 }));
ipcMain.handle('sandbox:setup', () => sandbox.setup());
ipcMain.handle('sandbox:reset', async () => { const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Reset', 'Cancel'], defaultId: 1, message: 'Reset Orbit\'s sandbox?', detail: 'Everything installed or saved inside the sandbox is wiped and set up fresh. Your shared folders and Windows files are not touched.' }); return r.response === 0 ? sandbox.reset() : sandbox.status(); });
ipcMain.handle('sandbox:cleanup', () => sandbox.cleanup());
ipcMain.handle('sandbox:share', async (_e, p, mode) => { if (!p) { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Share a folder or drive with the sandbox' }); if (r.canceled || !r.filePaths[0]) return null; p = r.filePaths[0]; } await sandbox.share(p, mode || 'read'); return sandbox.shares(); });
ipcMain.handle('sandbox:unshare', async (_e, p) => { await sandbox.unshare(p); return sandbox.shares(); });
// v14-E start: sandbox duplicates (removal only for copies the user ticked in Settings), file checkpoints (undo)
ipcMain.handle('sandbox:duplicates', () => sandbox.duplicates().catch(e => ({ error: e.message, duplicates: [] })));
ipcMain.handle('sandbox:removeDuplicates', (_e, names) => sandbox.removeDuplicates(names).catch(e => ({ text: 'Could not remove: ' + e.message })));
const { Checkpoints } = require('./checkpoints');
agent.checkpoints = new Checkpoints({ dir: path.join(app.getPath('userData'), 'checkpoints'), emit: (e) => send('checkpoints:changed', e) });
setInterval(() => { try { agent.checkpoints.prune(); } catch {} }, 6 * 3600e3).unref();
ipcMain.handle('checkpoints:list', () => agent.checkpoints.list());
ipcMain.handle('checkpoints:restore', (_e, id, force) => { try { return agent.checkpoints.restore(id, { force: !!force }); } catch (e) { return { ok: false, error: e.message }; } });
// v14-E end

// Computer panel: a live picture of the sandbox browser (CDP screencast) plus the command log.
let cast = null;
async function castStop() { const c = cast; cast = null; if (c) { clearInterval(c.poll); try { await c.cdp.send('Page.stopScreencast'); await c.cdp.detach(); } catch {} } }
async function castAttach() {
  const b = agent.browser; const page = b && b.page && !b.page.isClosed() ? b.page : null;
  if (cast && cast.page === page) return;
  if (cast) { try { await cast.cdp.send('Page.stopScreencast'); await cast.cdp.detach(); } catch {} cast.page = null; }
  if (!page) { if (cast) cast.page = null; send('computer:frame', { idle: true }); return; }
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Page.screencastFrame', (f) => { send('computer:frame', { data: f.data, url: page.url() }); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 800 });
  cast = { ...(cast || {}), cdp, page };
}
ipcMain.handle('computer:start', async () => { await castStop(); cast = { page: undefined }; const tick = () => castAttach().catch(() => {}); cast.poll = setInterval(tick, 1000); await tick(); return { log: computerLog.slice(-120) }; });
ipcMain.handle('computer:stop', () => castStop());

// ---- Phone Link: the Orbit Remote phone app (off unless turned on in Settings → Phone Link) ----
phoneLink = require('./link/desktop').install({ app, ipcMain, handlers: ipcHandlers, store, agent, updater, powerMonitor, getWin: () => win, resourcesPath: process.resourcesPath });
if (process.env.ORBIT_TEST_HOOKS) global.__orbit = { phoneLink, updater, store };
