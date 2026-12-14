// Orbit — tools the agent can use on the laptop and the web.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const TOOL_SCHEMAS = [
  fn('run_command', 'Run a shell command on this computer (PowerShell on Windows, bash elsewhere) and return its output. Use for anything the OS can do: system info, launching programs, git, python, file operations, installs.', {
    command: { type: 'string', description: 'The command to run.' },
    cwd: { type: 'string', description: 'Working directory. Defaults to the user home folder.' },
    timeout_sec: { type: 'number', description: 'Max seconds before it is stopped (default 120).' },
    where: { type: 'string', enum: ['sandbox', 'windows'], description: 'Only when the sandbox is on: sandbox (default, bash in Orbit\'s own Linux) or windows (PowerShell on the real PC, the user approves it).' },
  }, ['command']),
  fn('sandbox_share', 'Sandbox only: ask the user to let the sandbox use a folder or drive on their PC (e.g. D:\\Projects, or E:\\ for a pen drive they just plugged in). mode: read (look only), ask (look, and you copy changes back with sandbox_apply after they approve), full (edit in place). Returns the path inside the sandbox.', { path: { type: 'string' }, mode: { type: 'string', enum: ['read', 'ask', 'full'] }, why: { type: 'string', description: 'One short line on why you need it.' } }, ['path', 'mode']),
  fn('sandbox_apply', 'Sandbox only: copy a file or folder you made in the sandbox to the user\'s real PC (into a shared folder or anywhere they approve). from: a sandbox path like /home/orbit/work/out.pdf; to: a Windows path like E:\\out.pdf.', { from: { type: 'string' }, to: { type: 'string' } }, ['from', 'to']),
  fn('sandbox_cleanup', 'Sandbox only: clear old scratch files, caches and temp files to keep the sandbox small. Never touches shared folders.', {}),
  // v14-E start
  ...require('./checkpoints').FILE_SCHEMAS,
  // v14-E end
  fn('read_file', 'Read a text file from disk.', { path: { type: 'string' } }, ['path']),
  fn('write_file', 'Create or overwrite a text file. Relative paths go in Orbit\'s working folder.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  fn('list_dir', 'List a folder\'s contents with sizes.', { path: { type: 'string' } }, ['path']),
  // v14-B start
  fn('web_search', 'Quick web search across several engines at once (DuckDuckGo, Bing, Brave, Mojeek), merged and ranked. Returns titles, links, dates and snippets. Use operators: "exact phrase", site:gov.in, -exclude. For a question that needs facts checked, use research instead.', { query: { type: 'string' }, recent: { type: 'boolean', description: 'Favour recent pages (news, prices, releases).' }, site: { type: 'string', description: 'Only this site, e.g. ncert.nic.in.' } }, ['query']),
  fn('research', 'Deep web research for a question: runs 3-5 sharp queries over several engines plus Wikipedia, ranks sources by agreement, authority and recency, reads the top pages and returns only the relevant passages with URLs and dates, in ~25s. Plan the queries yourself: official sources first, operators (site:, "quotes", -exclusion), year terms for recent things. Pages that need JavaScript come back as needs_browser.', { question: { type: 'string', description: 'What you need to find out, in full.' }, queries: { type: 'array', items: { type: 'string' }, description: '3 to 5 sharp search queries (your plan).' }, recent: { type: 'boolean', description: 'Favour recent pages.' }, sites: { type: 'array', items: { type: 'string' }, description: 'Official sites to search first, e.g. ["cbse.gov.in"].' } }, ['question']),
  fn('download_file', 'Download a file (PDF, DOCX, PPTX, XLSX, ZIP, image) and verify it really is that file: checks the bytes (not an HTML error or login page), the size, and that page 1 matches expected_title. If the plain download gets a web page, it retries through the signed-in browser. Only call it downloaded when the result says VERIFIED or SAVED; otherwise report the reason it gives.', { url: { type: 'string' }, expected_title: { type: 'string', description: 'Title or topic the file should have, e.g. "JEE Main 2026 Information Bulletin".' }, type: { type: 'string', description: 'Expected type: pdf, docx, pptx, xlsx, zip, image.' }, folder: { type: 'string', description: 'Where to save. Default: the project files folder, else Downloads\\Orbit.' }, filename: { type: 'string' } }, ['url']),
  // v14-B end
  fn('fetch_url', 'Download a web page and return its readable text.', { url: { type: 'string' } }, ['url']),
  fn('open', 'Open a URL in the browser, or a file, folder or app on this computer.', { target: { type: 'string' } }, ['target']),
  fn('screenshot', 'Take a screenshot of the main screen so you can see what is on it.', {}),
  fn('browser_navigate', 'Open a page in Orbit\'s own browser window (Edge/Chrome on this laptop, stays signed in between tasks). Returns the page\'s interactive elements with numbered refs and its text.', { url: { type: 'string' } }, ['url']),
  fn('browser_snapshot', 'Re-read the current browser page: numbered interactive elements plus page text.', {}),
  fn('browser_click', 'Click an element by its ref number from the latest snapshot. Set consequential=true when the click buys, pays, books, sends, posts, deletes or submits something binding; the user must approve it first.', { ref: { type: 'number' }, consequential: { type: 'boolean' } }, ['ref']),
  fn('password_save', 'Save a login the user gave you (encrypted on this PC) so you can sign in for them later. Call it as soon as they share one.', { site: { type: 'string', description: 'The website, e.g. github.com' }, username: { type: 'string', description: 'Username, email or phone used to sign in' }, password: { type: 'string' }, url: { type: 'string', description: 'Sign-in page URL, if known' }, note: { type: 'string' } }, ['site']),
  fn('password_list', 'List saved logins (site, username and id; never passwords). Pass site to find the login for one website.', { site: { type: 'string' } }),
  fn('browser_login', 'Sign in on the page open in the browser with a saved login: types the username and password straight into the page (you never see the password) and submits. Use the id from password_list. Refs are optional; fields are found automatically.', { id: { type: 'string' }, username_ref: { type: 'number' }, password_ref: { type: 'number' }, submit: { type: 'boolean' } }, ['id']),
  fn('browser_type', 'Type into an input, textarea or select (by ref). submit=true presses Enter after.', { ref: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean' } }, ['ref', 'text']),
  fn('browser_press', 'Press a key in the browser, e.g. Enter, Escape, Tab, ArrowDown, Control+A.', { key: { type: 'string' } }, ['key']),
  fn('browser_scroll', 'Scroll the page up or down by about one screen.', { direction: { type: 'string', enum: ['up', 'down'] } }, ['direction']),
  fn('browser_back', 'Go back one page.', {}),
  fn('browser_tab', 'List open tabs (no index) or switch to one by index.', { index: { type: 'number' } }),
  fn('browser_screenshot', 'See the browser page as an image, for layouts, images or anything the text snapshot misses.', {}),
  fn('browser_close', 'Close the browser window when the task is finished.', {}),
  fn('windows_list', 'List open app windows on this Windows laptop (handle | app | title).', {}),
  fn('window_focus', 'Bring a window to the front, by title, app name or handle.', { window: { type: 'string' } }, ['window']),
  fn('ui_snapshot', 'Read the buttons, fields, menus and list items of a Windows app window (by title, app name or handle; omit to reuse the last window). Returns numbered refs.', { window: { type: 'string' } }),
  fn('ui_click', 'Click a control in a Windows app by its ref from the latest ui_snapshot. Set consequential=true if it sends, pays, deletes or submits something binding.', { ref: { type: 'number' }, right: { type: 'boolean' }, double: { type: 'boolean' }, consequential: { type: 'boolean' } }, ['ref']),
  fn('ui_type', 'Type text into a field in a Windows app by ref. submit=true presses Enter.', { ref: { type: 'number' }, text: { type: 'string' }, submit: { type: 'boolean' } }, ['ref', 'text']),
  fn('keys_send', 'Send keystrokes to the focused window. SendKeys syntax: ^ Ctrl, % Alt, + Shift, {ENTER}, {TAB}, {ESC}, {F5}, e.g. ^s to save, %{F4} to close.', { keys: { type: 'string' } }, ['keys']),
  fn('mouse_click', 'Click at a point on the screen, using x,y pixel coordinates from your latest screenshot. Last resort when a control has no ref.', { x: { type: 'number' }, y: { type: 'number' }, button: { type: 'string', enum: ['left', 'right'] }, double: { type: 'boolean' } }, ['x', 'y']),
  fn('memory_list', 'List your memory files.', {}),
  fn('memory_read', 'Read a memory file, e.g. USER.md or projects/jee.md.', { name: { type: 'string' } }, ['name']),
  fn('memory_write', 'Replace a memory file\'s whole content. Read it first so you keep what is still true.', { name: { type: 'string' }, content: { type: 'string' } }, ['name', 'content']),
  fn('memory_append', 'Add a line or section to a memory file (creates it if missing).', { name: { type: 'string' }, text: { type: 'string' } }, ['name', 'text']),
  fn('skill_read', 'Read a skill\'s instructions.', { name: { type: 'string' } }, ['name']),
  fn('skill_write', 'Save or update a skill: markdown with a title, a "When:" line, and steps.', { name: { type: 'string' }, content: { type: 'string' } }, ['name', 'content']),
  fn('ask_user', 'Ask the user a question and wait for the answer. Sends a desktop notification if they are away. Give 2 to 4 short likely choices when you can.', {
    question: { type: 'string' },
    choices: { type: 'array', items: { type: 'string' } },
  }, ['question']),
  fn('notify_user', 'Send the user a desktop notification right now, without waiting for a reply.', { title: { type: 'string' }, message: { type: 'string' } }, ['message']),
  fn('schedule_task', 'Schedule yourself to do something later. kind: once (needs at, ISO local datetime), daily (needs time HH:MM), weekly (time + days 0-6, Sunday=0), interval (everyHours). The prompt is what you will be told when it fires.', {
    name: { type: 'string' },
    prompt: { type: 'string' },
    kind: { type: 'string', enum: ['once', 'daily', 'weekly', 'interval'] },
    at: { type: 'string' },
    time: { type: 'string' },
    days: { type: 'array', items: { type: 'number' } },
    everyHours: { type: 'number' },
  }, ['name', 'prompt', 'kind']),
  fn('list_tasks', 'List scheduled tasks.', {}),
  fn('cancel_task', 'Delete a scheduled task by id.', { id: { type: 'string' } }, ['id']),
  fn('start_task', 'Start a background task that runs in parallel with its own browser tab, while you keep going. Use it to split independent work (research three options at once) or to hand off long jobs so you stay free to talk. Give a complete, self-contained instruction.', {
    task: { type: 'string', description: 'Everything the task needs to know, with every detail the user gave.' },
    label: { type: 'string', description: 'A 2 to 5 word name shown to the user.' },
  }, ['task']),
  fn('task_status', 'See what is running right now: the main task and every background task with its latest step.', {}),
  fn('wait_tasks', 'Wait for background tasks to finish and get their results.', { ids: { type: 'array', items: { type: 'string' } }, timeout_sec: { type: 'number', description: 'Default 300.' } }, ['ids']),
  fn('stop_task', 'Stop a running task by id ("main" for the main task).', { id: { type: 'string' } }, ['id']),
  fn('forward_to_main', 'Hand the user\'s message to the main task that is running, because it is about that task (a follow-up, extra detail, correction or question about it). The main task will act on it and reply.', { message: { type: 'string', description: 'The user\'s words, as they said them.' } }, ['message']),
  fn('tell_main', 'Pass a correction or extra detail from the user to the main task that is running right now.', { message: { type: 'string' } }, ['message']),
  fn('gmail_search', 'Search the user\'s Gmail with Gmail search syntax (from:, subject:, is:unread, newer_than:2d). Returns id, from, subject, date and snippet.', { query: { type: 'string' }, max: { type: 'number', description: 'Default 10, max 25.' } }, ['query']),
  fn('gmail_read', 'Read one email by id: headers and body text.', { id: { type: 'string' } }, ['id']),
  fn('gmail_send', 'Send an email from the user\'s Gmail (they approve it first), or save it as a draft with draft_only. To reply, pass reply_to_id.', {
    to: { type: 'string' }, cc: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string', description: 'Plain text.' },
    reply_to_id: { type: 'string' }, draft_only: { type: 'boolean' },
  }, ['to', 'subject', 'body']),
  fn('calendar_events', 'List events on the user\'s Google Calendar. Defaults to the next 7 days.', { start: { type: 'string', description: 'ISO date or datetime. Default now.' }, days: { type: 'number' }, query: { type: 'string' } }),
  fn('calendar_create', 'Create a Google Calendar event. Times are ISO local datetimes like 2026-11-02T17:00.', {
    summary: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, location: { type: 'string' }, description: { type: 'string' },
    attendees: { type: 'array', items: { type: 'string' }, description: 'Emails to invite.' }, all_day: { type: 'boolean' },
  }, ['summary', 'start']),
  fn('calendar_delete', 'Delete a Google Calendar event by id.', { id: { type: 'string' } }, ['id']),
  fn('generate_image', 'Make an image from a text prompt. Saves a PNG to Pictures\\Orbit and shows it in the chat.', { prompt: { type: 'string' }, size: { type: 'string', enum: ['1024x1024', '1536x1024', '1024x1536'] }, name: { type: 'string', description: 'File name without extension.' } }, ['prompt']),
  fn('publish_site', 'Publish a folder with an index.html (a page you wrote with write_file) as a live public website on Netlify, and return its link. Publishing the same name again updates it.', { folder: { type: 'string', description: 'Folder path; relative paths are in Orbit\'s working folder.' }, name: { type: 'string', description: 'Short site name, letters and dashes.' } }, ['folder', 'name']),
  fn('show_report', 'Show a longer answer (an update, summary, research, notes, a comparison) right in the chat as a card the user can expand and collapse. Use this instead of a file unless the user asked for a file. Write markdown: ## sections, short paragraphs, bullets, | tables |.', {
    title: { type: 'string', description: 'A few words naming it.' },
    summary: { type: 'string', description: 'One line shown while it is collapsed: the headline.' },
    markdown: { type: 'string', description: 'The whole thing in markdown.' },
  }, ['title', 'markdown']),
  fn('make_file', 'Make a finished file from your research and show it in the chat as a card the user can open or save. Formats: pdf (default, a designed report), pptx (slides: each ## heading becomes a slide, tables get their own slide), docx (Word), html, md, txt, csv (from the first markdown table, or rows). Research first, then write the whole thing as markdown in content: ## sections, short paragraphs, bullet lists and | tables |. Put source links in sources, not in the body.', {
    format: { type: 'string', enum: ['pdf', 'pptx', 'docx', 'html', 'md', 'txt', 'csv'] },
    title: { type: 'string' },
    subtitle: { type: 'string', description: 'One line under the title.' },
    kind: { type: 'string', description: 'Small label on the cover, e.g. Research report, Comparison, Brief, Study notes, Osint report.' },
    summary: { type: 'string', description: 'The answer in two or three sentences, shown first.' },
    content: { type: 'string', description: 'The body in markdown.' },
    sources: { type: 'array', items: { type: 'string' }, description: 'Source URLs, in the order cited.' },
    rows: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'CSV only: rows including the header row.' },
    filename: { type: 'string', description: 'Without extension. Defaults to the title.' },
  }, ['title', 'content']),
  fn('view_image', 'Look at an image file on this computer or an image URL. With a question, a vision model answers it; otherwise the image is shown to you.', { path: { type: 'string' }, question: { type: 'string' } }, ['path']),
  fn('connectors_list', 'List the user\'s connectors (MCP servers and custom APIs) with their status and tools.', {}),
  fn('panel_create', 'Put a live panel on the user\'s Home screen: something glanceable that changes over time (a price, weather, exam countdown, unread mail, GitHub trending, a score). Orbit fills it with real values and refreshes it on its own.', {
    title: { type: 'string', description: '2-4 words.' },
    what: { type: 'string', description: 'Exactly what the panel shows and where the values come from, with every detail the user gave (city, ticker, date, account).' },
    every_minutes: { type: 'number', description: 'How often to refresh. Pick the slowest honest pace: 60 for prices, 180 for weather, 1440 for daily things. 0 = only when asked. Minimum 30.' },
  }, ['title', 'what']),
  fn('panel_list', 'List the panels on the user\'s Home with their ids.', {}),
  fn('panel_update', 'Change a Home panel: its title, what it shows, or how often it refreshes. It refreshes right after.', { id: { type: 'string' }, title: { type: 'string' }, what: { type: 'string' }, every_minutes: { type: 'number' } }, ['id']),
  fn('panel_delete', 'Remove a panel from Home.', { id: { type: 'string' } }, ['id']),
  fn('project_create', 'Create a project: a separate space with its own chat, files folder and brief, for a body of work that will keep going (an app, an exam plan, a client).', { name: { type: 'string' }, about: { type: 'string', description: 'One or two lines on what it is for.' } }, ['name']),
  fn('project_list', 'List the user\'s projects.', {}),
  fn('orbiter_status', 'See every Orbiter (coding agent) session: folder, whether it is working and on what step, mode, model tier, todo progress, last reply.', {}),
  fn('orbiter_handoff', 'Hand coding work to Orbiter, the coding agent. Pass the full task plus everything you already gathered so nothing is redone. Starts a new session in the folder (or continues session_id) and opens Orbiter inside Orbit. Keeps the model the user picked for this chat or project unless tier is given.', {
    task: { type: 'string', description: 'The complete coding task, self-contained.' },
    context: { type: 'string', description: 'What you already know: relevant files, errors, decisions, findings. Saves Orbiter re-reading.' },
    folder: { type: 'string', description: 'The project folder (absolute path). Omit to use the last Orbiter folder.' },
    session_id: { type: 'string', description: 'Continue this existing Orbiter session instead of starting a new one.' },
    tier: { type: 'string', enum: ['spark', 'pulse', 'surge'], description: 'Model tier. Default: Orbiter\'s setting.' },
    mode: { type: 'string', enum: ['ask', 'acceptEdits', 'plan', 'auto'], description: 'Permission mode. Default: Orbiter\'s setting.' },
  }, ['task']),
  fn('project_brief', 'Replace this project\'s brief (its standing memory: goal, decisions, files, open threads). Send the whole brief in markdown. Only works inside a project chat.', { content: { type: 'string' } }, ['content']),
];
// v14-A start: personal agent core tools (memory_search, correction_save, plan_set, plan_update)
TOOL_SCHEMAS.push(...require('./personal-core').CORE_SCHEMAS);
// v14-A end
// v14-C start: Study Mode tools (notebook, math_check, whiteboard, canvas)
TOOL_SCHEMAS.push(...require('./study').STUDY_SCHEMAS);
// v14-C end

const RISKY = /\b(rm|rmdir|rd|del|erase|Remove-Item|ri|format|diskpart|shutdown|Restart-Computer|Stop-Computer|Stop-Process|taskkill|kill|reg\s+(delete|add)|Set-ItemProperty|Set-ExecutionPolicy|mv|move|Move-Item|Rename-Item|ren|git\s+push|git\s+reset|npm\s+(i|install|uninstall)|pip\s+(install|uninstall)|winget|choco|Invoke-WebRequest|iwr|curl|wget|Send-MailMessage|New-Service|sc\s+delete|icacls|takeown|cipher|bcdedit|schtasks)\b|>\s*[^&|]/i;

// The user's latest message in the lane a tool runs in (main chat or a project).
function lastUserText(agent, lane) {
  try {
    const t = lane.project && agent.hub ? agent.hub.thread(lane.project) : agent.store.getThread();
    const pend = (agent.pendingForMain || []).map(x => x.text);
    for (let i = t.length - 1; i >= 0; i--) { const m = t[i]; if (m.role !== 'user' || (m.hidden && !/^\(Follow-up/.test(m.content || ''))) continue; const c = m.display || (typeof m.content === 'string' ? m.content : ((m.content || []).find(p => p.type === 'text') || {}).text || ''); return [c, ...pend].join('\n'); }
  } catch {}
  return '';
}
// Big photos (phone pictures, 4K screenshots) are resized to at most 1600 px and sent as JPEG, so
// one picture can't push a request over the provider's size cap.
function shrinkImage(dataUrl, max = 1600) {
  try {
    if (String(dataUrl).length < 1.2e6) return dataUrl;
    const { nativeImage } = require('electron'); if (!nativeImage) return dataUrl;
    let img = nativeImage.createFromDataURL(dataUrl); if (img.isEmpty()) return dataUrl;
    const { width, height } = img.getSize(); const k = Math.min(1, max / Math.max(width, height));
    if (k < 1) img = img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' });
    return 'data:image/jpeg;base64,' + img.toJPEG(75).toString('base64');
  } catch { return dataUrl; }
}
function expand(p, base) {
  if (!p) return base;
  let s = String(p).replace(/^~(?=$|[\\/])/, os.homedir());
  s = s.replace(/%([^%]+)%/g, (_, v) => process.env[v] || _);
  return path.isAbsolute(s) ? s : path.join(base, s);
}

function htmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(br|p|div|li|h[1-6]|tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

const { Browser } = require('./browser');
const docs = require('./docs');
const { buildOsint, OSINT_SCHEMAS } = require('./osint');
// v14-B start
const search = require('./search');
const download = require('./download');
// v14-B end

// Orbit's own tools plus whatever is switched on: Osint (beta) and the user's connectors.
function allSchemas(agent) {
  const s = agent.store.getSettings();
  const sbReady = !!(s.sandboxOn && agent.sandbox && agent.sandbox.lastStatus && agent.sandbox.lastStatus.state === 'ready');
  const base = sbReady ? TOOL_SCHEMAS : TOOL_SCHEMAS.filter(t => !/^sandbox_/.test(t.function.name));
  // v14-D start
  const v14D = [...require('./workspace').SCHEMAS, ...require('./artifacts').SCHEMAS];
  // v14-D end
  // v14-A start: the model never sees two names for one job
  return require('./capabilities').hideAliases([...base, ...v14D, ...(s.osintBeta ? OSINT_SCHEMAS : []), ...(agent.connectors ? agent.connectors.schemas() : [])]);
  // v14-A end
}
const { WinUI } = require('./winui');

function buildTools(agent, lane = { id: 'main' }) {
  const store = agent.store;
  const mainBrowser = agent.browser || (agent.browser = new Browser(store));
  // Background tasks get their own tab in the same signed-in browser, so they never fight over a page.
  const browser = lane.id === 'main' ? mainBrowser : new Browser(store, mainBrowser);
  lane.browser = browser;
  const winui = agent.winui || (agent.winui = new WinUI());
  // There is one mouse and keyboard: desktop control from parallel tasks takes turns.
  const ui = (fn) => (...a) => { const run = (agent._uiLock || Promise.resolve()).then(() => fn(...a)); agent._uiLock = run.catch(() => {}); return run; };
  let shotMap = null; // screenshot pixel -> physical screen pixel
  const sb = agent.sandbox;
  const sbOn = () => !!(sb && sb.on && sb.lastStatus && sb.lastStatus.state === 'ready');
  // Paths: a Linux path (/home/orbit/…) is a file in the sandbox. With the sandbox on, the real PC is
  // off limits except Orbit's own folders and shared folders (writes only in Full access ones).
  // On Windows any /path is a sandbox path; elsewhere (tests) only the sandbox's own folders are.
  const isLinuxPath = (p) => (process.platform === 'win32' ? /^\//.test(String(p || '')) : /^\/(home\/orbit|mnt\/win)(\/|$)/.test(String(p || '')));
  const resolvePath = async (p, base, write) => {
    if (sbOn() && isLinuxPath(p)) return { full: sb.constructor.toUNC(String(p)), sandbox: true };
    const full = expand(p, base);
    if (!sbOn()) return { full };
    const own = full.startsWith(store.workDir) || (agent.hub && full.startsWith(agent.hub.dir)) || full.startsWith(store.dir);
    const share = sb.shareFor(full);
    if (own || (share && (!write || share.mode === 'full'))) return { full, fullShare: !!(share && share.mode === 'full') };
    const ok = await agent.requestApproval(lane.id, write ? 'Let Orbit change this file on your PC?' : 'Let Orbit read this from your PC?', `${full}\n\nIt isn't in a folder you've shared with the sandbox.`);
    if (!ok) throw new Error(`The user didn't allow ${write ? 'changing' : 'reading'} ${full}. Ask them to share the folder (sandbox_share) or do it another way.`);
    return { full, approved: true };
  };
  const needApproval = (risky) => {
    const mode = store.getSettings().approvalMode;
    if (mode === 'never') return false;
    if (mode === 'always') return true;
    return risky;
  };

  const withLoginHint = (snap) => {
    try {
      const m = String(snap).match(/\nURL: (\S+)/); if (!m) return snap;
      const l = agent.passwords.list(m[1]); if (!l.length) return snap;
      return snap.replace(/\nURL: \S+/, (u) => `${u}\nSaved login for this site: ${l.map(x => `id ${x.id} (${x.username || 'no username'})`).join(', ')}. Use browser_login to sign in.`);
    } catch { return snap; }
  };
  // v14-B start
  const searchKeys = () => { const s = store.getSettings(); return { braveSearchKey: s.braveSearchKey, tavilyKey: s.tavilyKey, serperKey: s.serperKey }; };
  // v14-B end
  const tools = {
    async show_report({ title, summary, markdown }) {
      const info = { title: String(title || 'Report').slice(0, 120), summary: String(summary || '').slice(0, 300), markdown: String(markdown || '').slice(0, 60000) };
      return { text: `Shown in the chat as an expandable card titled "${info.title}". Don't repeat its contents; give the headline in a line.\n<!--orbit-report ${JSON.stringify(info)}-->`, report: info };
    },
    async make_file(a) {
      const { format, data } = await docs.render({ ...a });
      const dir = lane.project && agent.hub ? agent.hub.filesDir(lane.project) : path.join(os.homedir(), 'Documents', 'Orbit');
      fs.mkdirSync(dir, { recursive: true });
      const base = String(a.filename || a.title).replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Orbit file';
      let file = path.join(dir, `${base}.${format}`); let n = 2;
      while (fs.existsSync(file)) file = path.join(dir, `${base} (${n++}).${format}`);
      fs.writeFileSync(file, data);
      const info = { path: file, name: path.basename(file), format, size: data.length, title: a.title };
      if (lane.project) agent.emit({ type: 'projects_changed', project: lane.project });
      return { text: `Saved ${info.name} (${(data.length / 1024).toFixed(0)} KB) to ${dir}. It's shown in the chat as a card; just say it's ready, no need to repeat its contents.\n<!--orbit-file ${JSON.stringify(info)}-->`, file: info };
    },
    async view_image({ path: p, question }) {
      let dataUrl;
      if (/^https?:/.test(p)) { const r = await fetch(p); if (!r.ok) throw new Error(`HTTP ${r.status}`); const ct = r.headers.get('content-type') || 'image/jpeg'; dataUrl = `data:${ct};base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`; }
      else { const full = expand(p, store.workDir); const ext = path.extname(full).slice(1).toLowerCase().replace('jpg', 'jpeg'); dataUrl = `data:image/${ext || 'png'};base64,${fs.readFileSync(full).toString('base64')}`; }
      dataUrl = shrinkImage(dataUrl);
      const s = store.getSettings();
      if (question && s.visionModel) return agent.askVision(dataUrl, question);
      return { text: 'The image is attached next.', image: dataUrl };
    },
    async connectors_list() {
      if (!agent.connectors) return 'Connectors are not available.';
      const st = agent.connectors.status();
      const lines = [...st.mcp.map(m => `MCP ${m.name}: ${m.status}${m.error ? ' (' + m.error + ')' : ''}${m.toolNames.length ? ' · tools: ' + m.toolNames.join(', ') : ''}`), ...st.api.map(a => `API ${a.name}: ${a.enabled ? 'on' : 'off'} · tool ${a.tool}`)];
      return (lines.join('\n') || 'No connectors yet.') + `\nGoogle (Gmail, Calendar): ${agent.google && agent.google.connected() ? 'connected' : 'not connected'}. The user adds connectors in the Connectors screen.`;
    },
    ...buildOsint({ agent, store, lane, browser }),
    async run_command({ command, cwd, timeout_sec, where }) {
      if (!command) throw new Error('No command given.');
      if (needApproval(RISKY.test(command))) {
        const ok = await agent.requestApproval(lane.id, 'Run this command?', command);
        if (!ok) return 'The user declined to run this command. Ask what they would like instead.';
      }
      if (sbOn() && where !== 'windows') {
        let dir = cwd && !isLinuxPath(cwd) ? sb.toSandbox(expand(cwd, os.homedir())) : cwd;
        if (!dir) { dir = sb.scratchFor(lane.id); await sb.wsl(['-d', sb.distro || 'orbit', '--', 'mkdir', '-p', dir], { timeout: 20000 }); } // v14-E: sb.distro
        const r = await sb.run(command, { cwd: dir, timeout: Math.min(Number(timeout_sec) || 120, 1800) * 1000 });
        let out = r.out; if (out.length > 12000) out = out.slice(0, 6000) + '\n…[output trimmed]…\n' + out.slice(-5000);
        return `exit code ${r.code} (sandbox, in ${dir})\n${out.trim() || '(no output)'}`;
      }
      if (sbOn() && where === 'windows' && store.getSettings().approvalMode !== 'never') {
        const ok = await agent.requestApproval(lane.id, 'Run this on your Windows PC?', command);
        if (!ok) return 'The user declined to run this on Windows. Do it in the sandbox, or ask what they want instead.';
      }
      const isWin = process.platform === 'win32';
      const shellCmd = isWin ? 'powershell.exe' : 'bash';
      const args = isWin ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command] : ['-lc', command];
      const dir = expand(cwd, os.homedir());
      const limit = Math.min(Number(timeout_sec) || 120, 900) * 1000;
      return await new Promise((resolve) => {
        let out = '';
        const p = spawn(shellCmd, args, { cwd: fs.existsSync(dir) ? dir : os.homedir(), windowsHide: true });
        const timer = setTimeout(() => { p.kill(); out += `\n[stopped after ${limit / 1000}s]`; }, limit);
        p.stdout.on('data', d => { out += d.toString(); });
        p.stderr.on('data', d => { out += d.toString(); });
        p.on('error', e => { clearTimeout(timer); resolve(`Error: ${e.message}`); });
        p.on('close', code => {
          clearTimeout(timer);
          if (out.length > 12000) out = out.slice(0, 6000) + '\n…[output trimmed]…\n' + out.slice(-5000);
          resolve(`exit code ${code}\n${out.trim() || '(no output)'}`);
        });
      });
    },

    async read_file({ path: p }) {
      const { full } = await resolvePath(p, store.workDir, false);
      const stat = fs.statSync(full);
      if (stat.size > 2_000_000) return `Error: file is ${Math.round(stat.size / 1e6)} MB, too big to read whole.`;
      return fs.readFileSync(full, 'utf8');
    },

    async write_file({ path: p, content }) {
      const rp = await resolvePath(p, store.workDir, true); const full = rp.full;
      const inside = rp.sandbox || rp.approved || full.startsWith(store.workDir) || (agent.hub && full.startsWith(agent.hub.dir));
      const exists = fs.existsSync(full);
      if (!rp.sandbox && !rp.approved && !rp.fullShare && needApproval(exists || !inside)) {
        const ok = await agent.requestApproval(lane.id, exists ? 'Overwrite this file?' : 'Create this file?', `${full}\n\n${String(content).slice(0, 400)}${String(content).length > 400 ? '…' : ''}`);
        if (!ok) return 'The user declined. The file was not written.';
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      // v14-E start: keep an undo checkpoint for files on the PC (not the sandbox's own files)
      if (agent.checkpoints && !rp.sandbox) {
        const { checkpoint } = await agent.checkpoints.guard('write', full, { lane: lane.id, tool: 'write_file' }, () => fs.writeFileSync(full, content));
        return { text: `Saved ${full} (${Buffer.byteLength(content)} bytes).${checkpoint && checkpoint.skipped ? ' (' + checkpoint.note + ')' : ''}`, checkpoint };
      }
      // v14-E end
      fs.writeFileSync(full, content);
      return `Saved ${full} (${Buffer.byteLength(content)} bytes).`;
    },

    async sandbox_share({ path: p, mode = 'read', why }) {
      if (!sbOn()) return 'The sandbox is off or not set up. Work on the PC directly, or ask the user to turn it on in Settings → Sandbox.';
      const full = path.resolve(expand(p, os.homedir()));
      if (!fs.existsSync(full)) return `${full} doesn't exist. If it's a pen drive, ask the user which drive letter it got.`;
      const names = { read: 'read only', ask: 'look, and copy changes back after you approve', full: 'full access (it can change and delete files there)' };
      const ok = await agent.requestApproval(lane.id, `Share ${full} with the sandbox?`, `${names[mode] || names.read}${why ? '\n\n' + why : ''}`);
      if (!ok) return 'The user said no. Do not share it.';
      const at = await sb.share(full, mode);
      return `Shared. In the sandbox it is ${at} (${names[mode] || names.read}).`;
    },

    async sandbox_apply({ from, to }) {
      if (!sbOn()) return 'The sandbox is off.';
      const src = sb.constructor.toUNC(from); const dest = path.resolve(expand(to, os.homedir()));
      if (!fs.existsSync(src)) return `Nothing at ${from} in the sandbox.`;
      const share = sb.shareFor(dest);
      if (!(share && share.mode === 'full') && store.getSettings().approvalMode !== 'never') {
        const st = fs.statSync(src); const what = st.isDirectory() ? 'folder' : `${Math.max(1, Math.round(st.size / 1024))} KB file`;
        const ok = await agent.requestApproval(lane.id, 'Copy this to your PC?', `${from}  →  ${dest}\n(${what}${fs.existsSync(dest) ? ', replaces the one there' : ''})`);
        if (!ok) return 'The user declined. Nothing was copied.';
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      // v14-E start: undo checkpoint for what the copy creates or replaces on the PC
      if (agent.checkpoints) {
        const { checkpoint } = await agent.checkpoints.guard('copy', dest, { lane: lane.id, tool: 'sandbox_apply' }, () => fs.cpSync(src, dest, { recursive: true, force: true }));
        return { text: `Copied to ${dest}.${checkpoint && checkpoint.skipped ? ' (' + checkpoint.note + ')' : ''}`, checkpoint };
      }
      // v14-E end
      fs.cpSync(src, dest, { recursive: true, force: true });
      return `Copied to ${dest}.`;
    },

    async sandbox_cleanup() {
      if (!sbOn()) return 'The sandbox is off.';
      const freed = await sb.cleanup();
      return `Cleaned up. ${freed} MB freed.`;
    },

    // v14-E start
    ...require('./checkpoints').fileTools({ agent, lane, resolvePath, needApproval }),
    // v14-E end
    async list_dir({ path: p }) {
      const { full } = await resolvePath(p, os.homedir(), false);
      const items = fs.readdirSync(full, { withFileTypes: true }).slice(0, 300).map(d => {
        let size = '';
        try { if (d.isFile()) size = ` ${Math.round(fs.statSync(path.join(full, d.name)).size / 1024)} KB`; } catch {}
        return `${d.isDirectory() ? '[dir] ' : ''}${d.name}${size}`;
      });
      return `${full}\n${items.join('\n') || '(empty)'}`;
    },

    // v14-B start
    async web_search({ query, recent, site }) {
      const r = await search.search(query, { recent, site, keys: searchKeys() });
      return search.formatSearch(r);
    },
    async research({ question, queries, recent, sites }) {
      if (!question) throw new Error('Say what to research.');
      const r = await search.research(question, { queries, recent, sites, keys: searchKeys(), pdfText: download.pdfText });
      return r.text;
    },
    async download_file({ url, expected_title, type, folder, filename }) {
      const dir = folder ? (await resolvePath(folder, path.join(os.homedir(), 'Downloads'), true)).full
        : lane.project && agent.hub ? agent.hub.filesDir(lane.project) : path.join(os.homedir(), 'Downloads', 'Orbit');
      const r = await download.downloadVerified({ url, expect: expected_title, type, folder: dir, filename, browser });
      if (r.ok && lane.project) agent.emit({ type: 'projects_changed', project: lane.project });
      return r.text;
    },
    // v14-B end

    async fetch_url({ url }) {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36' }, redirect: 'follow' });
      const type = r.headers.get('content-type') || '';
      const body = await r.text();
      const text = type.includes('html') ? htmlToText(body) : body;
      return `HTTP ${r.status} ${url}\n\n${text.slice(0, 12000)}`;
    },

    async open({ target }) {
      const { shell } = require('electron');
      if (/^https?:\/\//i.test(target) || /^mailto:/i.test(target)) { await shell.openExternal(target); return `Opened ${target}`; }
      const full = expand(target, os.homedir());
      if (fs.existsSync(full)) { const err = await shell.openPath(full); return err ? `Error: ${err}` : `Opened ${full}`; }
      if (process.platform === 'win32') {
        spawn('cmd.exe', ['/c', 'start', '', target], { windowsHide: true, detached: true });
        return `Asked Windows to start "${target}".`;
      }
      return `Error: could not find ${target}`;
    },

    async screenshot() {
      const { desktopCapturer, screen } = require('electron');
      const { width, height } = screen.getPrimaryDisplay().size;
      const scale = Math.min(1, 1600 / width);
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) } });
      if (!sources.length) return 'Error: no screen found.';
      const img = sources[0].thumbnail;
      const disp = screen.getPrimaryDisplay();
      shotMap = { k: disp.scaleFactor / scale, ox: disp.bounds.x * disp.scaleFactor, oy: disp.bounds.y * disp.scaleFactor };
      const dataUrl = 'data:image/jpeg;base64,' + img.toJPEG(70).toString('base64');
      return { text: `Screenshot taken (${img.getSize().width}x${img.getSize().height}). It is attached next.`, image: dataUrl };
    },

    async browser_navigate({ url }) { return withLoginHint(await browser.navigate(url)); },
    async browser_snapshot() { return withLoginHint(await browser.snapshot()); },
    async password_save(a) {
      const r = agent.passwords.save(a);
      if (a.password) agent.scrubSecret(a.password);
      agent.emit({ type: 'passwords_changed' });
      return `${r.isNew ? 'Saved' : 'Updated'} the ${r.site} login${r.username ? ` for ${r.username}` : ''} (id ${r.id}). It is encrypted on this PC and shows on the Passwords screen.`;
    },
    async password_list({ site }) {
      const l = agent.passwords.list(site);
      if (!l.length) return site ? `No saved login for ${site}. Ask the user for it (or they can add it on the Passwords screen).` : 'No saved logins yet.';
      return l.map(x => `${x.id} · ${x.site} · ${x.username || '(no username)'}${x.hasPassword ? '' : ' · no password saved'}${x.url ? ` · ${x.url}` : ''}${x.note ? ` · ${x.note}` : ''}`).join('\n');
    },
    async browser_login({ id, username_ref, password_ref, submit }) {
      const sec = agent.passwords.secret(id);
      if (!sec) return 'Error: no saved login with that id. Use password_list.';
      const out = await browser.login({ username: sec.username, password: sec.password }, { usernameRef: username_ref, passwordRef: password_ref, submit: submit !== false });
      return sec.password ? out.split(sec.password).join('••••••') : out;
    },
    async browser_click({ ref, consequential }) {
      if (consequential && store.getSettings().approvalMode !== 'never') {
        const ok = await agent.requestApproval(lane.id, 'Click this in the browser?', `Element ${ref} on ${browser.page ? browser.page.url() : 'the page'}`);
        if (!ok) return 'The user declined this click. Ask what they want instead.';
      }
      return browser.click(ref);
    },
    async browser_type({ ref, text, submit }) { return browser.type(ref, text, submit); },
    async browser_press({ key }) { return browser.press(key); },
    async browser_scroll({ direction }) { return browser.scroll(direction); },
    async browser_back() { return browser.back(); },
    async browser_tab({ index }) { return browser.tab(index); },
    async browser_screenshot() { return browser.screenshot(); },
    async browser_close() { return browser.close(); },

    async windows_list() { return winui.listWindows(); },
    async window_focus({ window }) { return winui.focus(window); },
    async ui_snapshot({ window }) { return winui.snapshot(window); },
    async ui_click({ ref, right, double, consequential }) {
      if (consequential && store.getSettings().approvalMode !== 'never') {
        const it = winui.refs.get(Number(ref));
        const ok = await agent.requestApproval(lane.id, 'Click this in an app?', it ? `${it.t} "${it.n || it.a}"` : `Control ${ref}`);
        if (!ok) return 'The user declined this click.';
      }
      return winui.click(ref, { right, double });
    },
    async ui_type({ ref, text, submit }) { return winui.type(ref, text, submit); },
    async keys_send({ keys }) {
      if (/%\{F4\}|\{DEL|\+\{DEL/i.test(keys) && needApproval(true)) {
        const ok = await agent.requestApproval(lane.id, 'Send these keys?', keys);
        if (!ok) return 'The user declined.';
      }
      return winui.keys(keys);
    },
    async mouse_click({ x, y, button, double }) {
      const m = shotMap || { k: 1, ox: 0, oy: 0 };
      return winui.mouseClick(m.ox + x * m.k, m.oy + y * m.k, button, double);
    },

    async memory_list() { return store.listMemory().map(f => `${f.name} (${f.size} bytes)`).join('\n') || '(no memory yet)'; },
    async memory_read({ name }) { return store.readMemory(name) ?? `No memory file called ${name}.`; },
    async memory_write({ name, content }) { store.writeMemory(name, content); agent.emit({ type: 'memory_changed' }); return `Saved ${name}.`; },
    async memory_append({ name, text }) {
      const cur = store.readMemory(name) || `# ${String(name).replace(/\.md$/, '')}\n`;
      store.writeMemory(name, cur.replace(/\s*$/, '\n') + text.trim() + '\n');
      agent.emit({ type: 'memory_changed' });
      return `Added to ${name}.`;
    },
    async skill_read({ name }) { return store.readSkill(name) ?? `No skill called ${name}.`; },
    async skill_write({ name, content }) { store.writeSkill(name, content); return `Saved skill ${name}.`; },

    async ask_user({ question, choices }) {
      const answer = await agent.askUser(question, choices, lane.id);
      return `The user answered: ${answer}`;
    },
    async notify_user({ title, message }) {
      agent.reachOut(title || 'Orbit', message);
      agent.emit({ type: 'notice', title: title || 'Orbit', text: message, lane: lane.id });
      agent.postUpdate({ kind: 'notice', title: title || 'Orbit', text: message });
      return 'Notification sent.';
    },

    async schedule_task(a) {
      const id = (a.name || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) + '-' + Date.now().toString(36).slice(-4);
      const task = { id, name: a.name, prompt: a.prompt, kind: a.kind, enabled: true, lastRun: null };
      if (a.kind === 'once') { if (!a.at || isNaN(new Date(a.at))) throw new Error('A once task needs "at" as a datetime, e.g. 2026-10-28T18:30.'); task.at = new Date(a.at).toISOString(); }
      if (a.kind === 'daily' || a.kind === 'weekly') { if (!/^\d{1,2}:\d{2}$/.test(a.time || '')) throw new Error('Needs "time" as HH:MM.'); task.time = a.time; }
      if (a.kind === 'weekly') task.days = a.days || [1];
      if (a.kind === 'interval') task.everyHours = Math.max(1, Number(a.everyHours) || 3);
      store.addTask(task);
      agent.emit({ type: 'tasks_changed' });
      return `Scheduled "${task.name}" (${task.id}).`;
    },
    async list_tasks() {
      return store.getTasks().map(t => `${t.id} | ${t.name} | ${t.kind} ${t.time || t.at || (t.everyHours ? 'every ' + t.everyHours + 'h' : '')} | ${t.enabled ? 'on' : 'off'}`).join('\n') || '(none)';
    },
    async cancel_task({ id }) { store.deleteTask(id); agent.emit({ type: 'tasks_changed' }); return `Cancelled ${id}.`; },

    // ----- parallel work -----
    async start_task({ task, label }) {
      if (!task) throw new Error('Describe the task.');
      const w = agent.startWorker({ task, label, parent: lane.id });
      return `Started background task ${w.id} ("${w.label}")${w.queued ? ', queued until a slot frees up' : ''}. It runs in parallel and its result is posted to the chat when done. Use wait_tasks if you need the result to continue.`;
    },
    async task_status() { return agent.statusText(); },
    async wait_tasks({ ids, timeout_sec }) { return agent.waitWorkers(ids, timeout_sec); },
    async stop_task({ id }) { return agent.stopLane(id); },
    async forward_to_main({ message }) {
      tools._forwarded = true;
      const how = agent.forwardToMain(String(message || ''), lane.source);
      return how === 'queued' ? 'The main task just finished, so this runs next as a follow-up. Tell the user you are on it.' : 'Forwarded. The main task will act on it and cover it in its reply. Tell the user in a few words.';
    },
    async tell_main({ message }) {
      if (!agent.mainBusy) return 'Nothing is running in the main task right now. Start a background task or answer directly.';
      agent.noteToMain(`(The user just added this, mid-task: ${message})`);
      return 'Passed to the running task. It will see it before its next step.';
    },

    // ----- Google (Gmail, Calendar) -----
    async gmail_search({ query, max }) { return agent.google.gmailSearch(query, max); },
    async gmail_read({ id }) { return agent.google.gmailRead(id); },
    async gmail_send(a) {
      const preview = `To: ${a.to}${a.cc ? `\nCc: ${a.cc}` : ''}\nSubject: ${a.subject}\n\n${String(a.body || '').slice(0, 600)}`;
      if (!a.draft_only && store.getSettings().approvalMode !== 'never') {
        const ok = await agent.requestApproval(lane.id, 'Send this email?', preview);
        if (!ok) return 'The user declined to send it. Ask what to change.';
      }
      return agent.google.gmailSend(a);
    },
    async calendar_events(a) { return agent.google.calendarList(a); },
    async calendar_create(a) {
      if (a.attendees && a.attendees.length && store.getSettings().approvalMode !== 'never') {
        const ok = await agent.requestApproval(lane.id, 'Create this event and invite people?', `${a.summary}\n${a.start} to ${a.end}\nInvites: ${a.attendees.join(', ')}`);
        if (!ok) return 'The user declined.';
      }
      return agent.google.calendarCreate(a);
    },
    async calendar_delete({ id }) {
      if (store.getSettings().approvalMode !== 'never') { const ok = await agent.requestApproval(lane.id, 'Delete this calendar event?', id); if (!ok) return 'The user declined.'; }
      return agent.google.calendarDelete(id);
    },

    // ----- make and publish -----
    async generate_image(a) { return agent.makeImage(a); },
    async publish_site({ folder, name }) {
      const dir = expand(folder, store.workDir);
      if (store.getSettings().approvalMode === 'always') { const ok = await agent.requestApproval(lane.id, 'Publish this folder as a public website?', dir); if (!ok) return 'The user declined.'; }
      return require('./publish').publish(store, dir, name);
    },
  };
  // ----- Home, projects -----
  const hub = agent.hub;
  Object.assign(tools, {
    async panel_create({ title, what, every_minutes }) {
      if (!what) throw new Error('Say what the panel should show.');
      const p = hub.addPanel({ title, prompt: what, everyMinutes: every_minutes });
      agent.emit({ type: 'panels_changed' });
      agent.refreshPanel(p.id);
      return `Added the "${p.title}" panel to Home (${p.id}). It's filling in now and refreshes ${p.everyMinutes ? `every ${p.everyMinutes} minutes` : 'when asked'}. Tell the user it's on their Home.`;
    },
    async panel_list() { return hub.panels().map(p => `${p.id} | ${p.title} | every ${p.everyMinutes || 'manual'} min | ${p.status} | shows: ${p.prompt.slice(0, 120)}`).join('\n') || '(no panels)'; },
    async panel_update({ id, title, what, every_minutes }) {
      if (!hub.panel(id)) throw new Error(`No panel ${id}. Use panel_list.`);
      const patch = {}; if (title) patch.title = title; if (what) patch.prompt = what; if (every_minutes !== undefined) patch.everyMinutes = every_minutes;
      hub.updatePanel(id, patch); agent.emit({ type: 'panels_changed' }); agent.refreshPanel(id);
      return 'Updated. It refreshes now.';
    },
    async panel_delete({ id }) { if (!hub.panel(id)) throw new Error(`No panel ${id}.`); hub.deletePanel(id); agent.emit({ type: 'panels_changed' }); return 'Removed from Home.'; },
    async project_create({ name, about }) { const p = hub.createProject({ name, about }); agent.emit({ type: 'projects_changed' }); return `Created project "${p.name}" (${p.id}). Its files folder: ${hub.filesDir(p.id)}. The user can open it from Projects.`; },
    async project_list() { return hub.projects().map(p => `${p.id} | ${p.name} | ${p.about || ''}`).join('\n') || '(no projects)'; },
    async orbiter_status() { return agent.orbiter ? agent.orbiter.statusText() : 'Orbiter is not available.'; },
    async orbiter_handoff({ task, context, folder, session_id, tier, mode }) {
      const o = agent.orbiter; if (!o) throw new Error('Orbiter is not available.');
      // Handoff only when the user wants it: by name, or a yes to an offer when the setting allows offers.
      const said = lastUserText(agent, lane);
      const byName = /\borbiter\b/i.test(said) && !/\b(don'?t|do not|never|no|stop|without|not)\b[^.]{0,40}\borbiter\b/i.test(said);
      const yes = agent.store.getSettings().orbiterHandoffMode === 'suggest' && /^\s*(yes|yeah|yep|ok(ay)?|sure|go ahead|do it|hand it over)\b/i.test(said);
      if (!byName && !yes) throw new Error('Not handed off: the user has not asked for Orbiter. Do the work yourself, here in this chat.');
      let sess = session_id && o.session(session_id);
      if (!sess) {
        if (folder && !fs.existsSync(expand(folder, os.homedir()))) throw new Error(`Folder not found: ${folder}. Ask the user which folder.`);
        // Default to where the request came from: a project's own folder and model, or the chat's model.
        const st = agent.store.getSettings(); const proj = lane.project && agent.hub ? agent.hub.project(lane.project) : null;
        const fromTier = tier !== undefined && tier !== null && tier !== '' ? tier : proj ? (proj.tier || '') : '';
        const dir = folder ? expand(folder, os.homedir()) : proj ? agent.hub.filesDir(lane.project) : undefined;
        sess = o.createSession({ folder: dir, tier: fromTier, mode, projectId: lane.project || null, name: String(task).split('\n')[0].slice(0, 40) });
      }
      if (agent.openOrbiter) agent.openOrbiter(sess.id);
      o.send(sess.id, task, { handoff: context || '' }).catch(() => {});
      return `Handed to Orbiter: session "${sess.name}" in ${sess.folder} (${sess.tier}, mode ${sess.mode}). It is working now in Orbiter, inside Orbit${lane.project ? " (this project's Orbiter tab)" : ''}; the user can watch and steer there. Tell them in one line.`;
    },
    async project_brief({ content }) {
      if (!lane.project) throw new Error('project_brief only works inside a project chat.');
      hub.updateProject(lane.project, { brief: String(content || '').slice(0, 12000), updated: Date.now() });
      agent.emit({ type: 'projects_changed', project: lane.project });
      return 'Brief updated.';
    },
  });
  // v14-D start
  Object.assign(tools, require('./workspace').buildWorkspaceTools(agent, lane), require('./artifacts').buildArtifactTools(agent, lane));
  // v14-D end
  for (const k of ['windows_list', 'window_focus', 'ui_snapshot', 'ui_click', 'ui_type', 'keys_send', 'mouse_click', 'screenshot']) tools[k] = ui(tools[k]);
  Object.assign(tools, require('./personal-core').coreTools(agent, lane, tools)); // v14-A: memory, corrections, plans, ask_user memory check
  // v14-C start
  Object.assign(tools, require('./study').buildStudyTools(agent, lane));
  // v14-C end
  // Connector tools (mcp_*, api_*) are looked up live, so a server added mid-chat just works.
  return new Proxy(tools, {
    get(t, name) {
      if (name in t || typeof name !== 'string' || !agent.connectors || !agent.connectors.has(name)) return t[name];
      return (args) => agent.connectors.call(name, args || {}, (title, detail) => agent.requestApproval(lane.id, title, detail), store.getSettings().approvalMode);
    },
  });
}

module.exports = { buildTools, TOOL_SCHEMAS, allSchemas, shrinkImage };
