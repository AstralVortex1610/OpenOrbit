const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbit', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  openOrbiter: (id) => ipcRenderer.invoke('orbiter:open', id),
  models: { choices: () => ipcRenderer.invoke('models:choices'), pick: (scope, tier) => ipcRenderer.invoke('models:pick', scope, tier) },
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s),
  testConnection: () => ipcRenderer.invoke('settings:test'),
  listModels: () => ipcRenderer.invoke('settings:models'),
  getThread: () => ipcRenderer.invoke('thread:get'),
  clearThread: () => ipcRenderer.invoke('thread:clear'),
  send: (text, attachments, opts) => ipcRenderer.invoke('chat:send', text, attachments, opts), // v14-C: opts.study
  stop: () => ipcRenderer.invoke('chat:stop'),
  editMessage: (scope, id, text) => ipcRenderer.invoke('chat:edit', scope, id, text),
  stopLane: (id) => ipcRenderer.invoke('lane:stop', id),
  googleConnect: () => ipcRenderer.invoke('google:connect'),
  googleDisconnect: () => ipcRenderer.invoke('google:disconnect'),
  answerApproval: (id, approved) => ipcRenderer.invoke('approval:answer', id, approved),
  answerQuestion: (id, answer) => ipcRenderer.invoke('question:answer', id, answer),
  getTasks: () => ipcRenderer.invoke('tasks:get'),
  toggleTask: (id, enabled) => ipcRenderer.invoke('tasks:toggle', id, enabled),
  deleteTask: (id) => ipcRenderer.invoke('tasks:delete', id),
  runTask: (id) => ipcRenderer.invoke('tasks:runNow', id),
  listMemory: () => ipcRenderer.invoke('memory:list'),
  readMemory: (n) => ipcRenderer.invoke('memory:read', n),
  writeMemory: (n, c) => ipcRenderer.invoke('memory:write', n, c),
  openMemoryFolder: () => ipcRenderer.invoke('memory:openFolder'),
  getUsage: () => ipcRenderer.invoke('usage:get'),
  transcribe: (buf, mime) => ipcRenderer.invoke('voice:transcribe', buf, mime),
  info: () => ipcRenderer.invoke('app:info'),
  phoneTest: () => ipcRenderer.invoke('phone:test'),
  phoneStatus: () => ipcRenderer.invoke('phone:status'),
  phoneNewTopic: () => ipcRenderer.invoke('phone:newTopic'),
  files: { open: (p) => ipcRenderer.invoke('file:open', p), reveal: (p) => ipcRenderer.invoke('file:reveal', p), saveAs: (p) => ipcRenderer.invoke('file:saveAs', p) },
  passwords: { list: () => ipcRenderer.invoke('passwords:list'), save: (l) => ipcRenderer.invoke('passwords:save', l), remove: (id) => ipcRenderer.invoke('passwords:remove', id), reveal: (id) => ipcRenderer.invoke('passwords:reveal', id) },
  connectors: { status: () => ipcRenderer.invoke('connectors:status'), presets: () => ipcRenderer.invoke('connectors:presets'), save: (p) => ipcRenderer.invoke('connectors:save', p), restart: () => ipcRenderer.invoke('connectors:restart') },
  sandbox: { status: () => ipcRenderer.invoke('sandbox:status'), setup: () => ipcRenderer.invoke('sandbox:setup'), reset: () => ipcRenderer.invoke('sandbox:reset'), cleanup: () => ipcRenderer.invoke('sandbox:cleanup'), share: (p, m) => ipcRenderer.invoke('sandbox:share', p, m), unshare: (p) => ipcRenderer.invoke('sandbox:unshare', p) },
  phoneLink: { status: () => ipcRenderer.invoke('phoneLink:status'), pair: () => ipcRenderer.invoke('phoneLink:pair'), cancel: () => ipcRenderer.invoke('phoneLink:cancel'), revoke: (id) => ipcRenderer.invoke('phoneLink:revoke', id), rename: (id, n) => ipcRenderer.invoke('phoneLink:rename', id, n) },
  // v14-E start
  checkpoints: { list: () => ipcRenderer.invoke('checkpoints:list'), restore: (id, force) => ipcRenderer.invoke('checkpoints:restore', id, force) },
  sandboxDupes: { scan: () => ipcRenderer.invoke('sandbox:duplicates'), remove: (names) => ipcRenderer.invoke('sandbox:removeDuplicates', names) },
  // v14-E end
  phoneLinkCheck: { run: () => ipcRenderer.invoke('phoneLink:check'), fixFirewall: () => ipcRenderer.invoke('phoneLink:fixFirewall'), stop: () => ipcRenderer.invoke('phoneLink:stopTest') }, // v14-E
  computer: { start: () => ipcRenderer.invoke('computer:start'), stop: () => ipcRenderer.invoke('computer:stop') },
  update: { state: () => ipcRenderer.invoke('update:state'), check: () => ipcRenderer.invoke('update:check'), install: () => ipcRenderer.invoke('update:install') },
  phoneUnpairTelegram: () => ipcRenderer.invoke('phone:unpairTelegram'),
  getWakeModel: () => ipcRenderer.invoke('wake:model'),
  wakeHeard: () => ipcRenderer.invoke('wake:heard'),
  live: {
    status: () => ipcRenderer.invoke('live:status'),
    start: () => ipcRenderer.invoke('live:start'),
    stop: () => ipcRenderer.invoke('live:stop'),
    mute: (m) => ipcRenderer.invoke('live:mute', m),
    audio: (buf) => ipcRenderer.send('live:audio', buf),
  },
  voice: {
    base: () => ipcRenderer.invoke('voice:base'),
    cached: () => ipcRenderer.invoke('voice:cached'),
    turn: (t) => ipcRenderer.invoke('voice:turn', t),
    interrupt: (t) => ipcRenderer.invoke('voice:interrupt', t),
    talking: (on) => ipcRenderer.send('voice:talking', on),
    opener: () => ipcRenderer.send('voice:opener'),
    speaking: (on) => ipcRenderer.send('voice:speaking', on),
    log: (line) => ipcRenderer.invoke('voice:log', line),
    brainTest: () => ipcRenderer.invoke('voice:brainTest'),
  },
  ui: { scope: (s) => ipcRenderer.invoke('ui:scope', s) },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    get: (id) => ipcRenderer.invoke('projects:get', id),
    create: (d) => ipcRenderer.invoke('projects:create', d),
    update: (id, p) => ipcRenderer.invoke('projects:update', id, p),
    remove: (id) => ipcRenderer.invoke('projects:delete', id),
    thread: (id) => ipcRenderer.invoke('projects:thread', id),
    clear: (id) => ipcRenderer.invoke('projects:clear', id),
    send: (id, t, a, o) => ipcRenderer.invoke('projects:send', id, t, a, o), // v14-C: o.study
    stop: (id) => ipcRenderer.invoke('projects:stop', id),
    openFolder: (id) => ipcRenderer.invoke('projects:openFolder', id),
    openFile: (id, n) => ipcRenderer.invoke('projects:openFile', id, n),
  },
  panels: {
    list: () => ipcRenderer.invoke('panels:list'),
    create: (d) => ipcRenderer.invoke('panels:create', d),
    update: (id, p) => ipcRenderer.invoke('panels:update', id, p),
    move: (id, d) => ipcRenderer.invoke('panels:move', id, d),
    remove: (id) => ipcRenderer.invoke('panels:delete', id),
    refresh: (id) => ipcRenderer.invoke('panels:refresh', id),
  },
  updates: {
    list: () => ipcRenderer.invoke('updates:list'),
    read: (ids) => ipcRenderer.invoke('updates:read', ids),
    clear: () => ipcRenderer.invoke('updates:clear'),
  },
  homeSummary: () => ipcRenderer.invoke('home:summary'),
  // v14-D start
  workspace: Object.fromEntries(['list', 'get', 'create', 'rename', 'delete', 'active', 'op', 'send', 'wrapup', 'openPlan'].map(k => [k, (...a) => ipcRenderer.invoke('workspace:' + k, ...a)])),
  artifacts: Object.fromEntries(['list', 'get', 'current', 'save', 'ask', 'export', 'pdfData', 'close', 'pickTemplate', 'template'].map(k => [k, (...a) => ipcRenderer.invoke('artifacts:' + k, ...a)])),
  // v14-D end
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
  },
  on: (channel, fn) => {
    const ok = ['phoneLink:status', 'ui:orbiter', 'agent:event', 'tasks:changed', 'ui:focusInput', 'settings:changed', 'live:event', 'voice:progress', 'update:state', 'connectors:changed', 'computer:frame', 'checkpoints:changed' /* v14-E */];
    if (!ok.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
});

// The Orbiter frame inside the main window gets its own bridge.
if (/orbiter\.html$/.test(location.pathname)) {
  const inv = (c) => (...a) => ipcRenderer.invoke(c, ...a);
  contextBridge.exposeInMainWorld('orbiter', {
    meta: inv('orbiter:meta'), sessions: inv('orbiter:sessions'), session: inv('orbiter:session'), create: inv('orbiter:create'),
    update: inv('orbiter:update'), remove: inv('orbiter:delete'), thread: inv('orbiter:thread'), send: inv('orbiter:send'), stop: inv('orbiter:stop'),
    checkpoints: inv('orbiter:checkpoints'), rewind: inv('orbiter:rewind'), compact: inv('orbiter:compact'), init: inv('orbiter:init'), memory: inv('orbiter:memory'),
    pickFolder: inv('orbiter:pickFolder'), openPath: inv('orbiter:openPath'), saveSettings: inv('orbiter:saveSettings'), saveTheme: inv('orbiter:saveTheme'), usage: inv('orbiter:usage'),
    win: inv('orbiter:win'), diffs: inv('orbiter:diffs'), pending: inv('orbiter:pending'), clear: inv('orbiter:clear'), project: inv('orbiter:project'),
    pickModel: (sessionId, tier) => ipcRenderer.invoke('models:pick', 'orb:' + sessionId, tier),
    answerApproval: (id, ok) => ipcRenderer.invoke('approval:answer', id, ok),
    answerQuestion: (id, a) => ipcRenderer.invoke('question:answer', id, a),
    on: (cb) => { ipcRenderer.on('orbiter:event', (_e, d) => cb(d)); ipcRenderer.on('orbiter:open', (_e, id) => cb({ type: 'open_session', session: id })); },
  });
}
