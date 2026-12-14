// Orbit — the capability map in the system prompt: the tool groups that are actually available, one
// line on when to use each, the skills with their descriptions, and the file templates. Also the tool
// routing rule (web reading before the browser) and hiding of redundant tool aliases.
const fs = require('fs');
const path = require('path');

// Order matters: the first group whose test matches a tool name gets it.
const GROUPS = [
  ['Memory', /^(memory_|correction_save$)/, 'memory_search before asking the user or when they refer to anything from before; memory_append / memory_write to keep facts; correction_save when they correct you.'],
  ['Plans', /^plan_/, 'plan_set a checklist for any task with 3 or more steps; plan_update each item as it starts and finishes.'],
  ['Web reading', /^(web_search|fetch_url|web_fetch)$/, 'FIRST choice for facts, news, docs and any page you only need to read.'],
  ['Browser', /^browser_/, 'only when a page needs JavaScript to show its content, a sign-in, or interaction (forms, carts, dashboards, bookings), or fetch_url came back empty or blocked.'],
  ['Passwords', /^password_/, 'save logins the user gives; find one before signing in with browser_login.'],
  ['This computer', /^(run_command|read_file|write_file|list_dir|open|screenshot|view_image)$/, 'commands, files, apps and links on this PC; a command beats clicking through UI.'],
  ['Sandbox', /^sandbox_/, 'your own Linux machine: share a folder, copy results back, clean up.'],
  ['Windows apps', /^(windows_list|window_focus|ui_|keys_send|mouse_click)/, 'only for desktop apps that no command, file or API can drive.'],
  ['Results and files', /^(show_report|make_file|generate_image|publish_site)$/, 'show_report for longer answers in chat; make_file only when a file is asked for; publish_site for a live page.'],
  ['Google', /^(gmail_|calendar_)/, 'mail and calendar, faster than the browser.'],
  ['Background work', /^(start_task|task_status|wait_tasks|stop_task|forward_to_main|tell_main)$/, 'split independent or long work into parallel tasks; check and stop them.'],
  ['Asking and telling', /^(ask_user|notify_user)$/, 'ask_user only when memory and context have nothing (it checks memory first); notify_user to ping without waiting.'],
  ['Scheduling', /^(schedule_task|list_tasks|cancel_task)$/, 'reminders, daily briefs, recurring checks.'],
  ['Skills', /^skill_/, 'read a matching skill before the task; save workflows the user teaches.'],
  ['Home and projects', /^(panel_|project_)/, 'live Home panels for glanceable things that change; projects for ongoing bodies of work.'],
  ['Orbiter', /^orbiter_/, 'the coding agent: status, and hand-off only when the user asks for it.'],
  ['Connectors', /^(mcp_|api_|connectors_list$)/, 'the user\'s connected services; prefer them over the browser for those services.'],
  ['Osint (beta)', /^(image_metadata|reverse_image_search|place_lookup|whois_lookup|dns_lookup|subdomains|ip_lookup|site_tech|wayback|org_lookup|public_figure|breach_check)$/, 'open-source investigation lookups.'],
];

// Tools that do the same job under two names: the model only sees the canonical one.
const ALIASES = { web_fetch: 'fetch_url' };
function hideAliases(schemas) {
  const names = new Set(schemas.map(t => t.function.name));
  return schemas.filter(t => !(ALIASES[t.function.name] && names.has(ALIASES[t.function.name])));
}

function toolGroups(names) {
  const left = [...new Set(names)];
  const out = [];
  for (const [label, re, when] of GROUPS) {
    const mine = left.filter(n => re.test(n));
    if (!mine.length) continue;
    for (const n of mine) left.splice(left.indexOf(n), 1);
    const shown = mine.length > 8 ? mine.slice(0, 7).join(', ') + `, +${mine.length - 7} more` : mine.join(', ');
    out.push(`- ${label} (${shown}): ${when}`);
  }
  if (left.length) out.push(`- Other (${left.slice(0, 10).join(', ')}${left.length > 10 ? ', …' : ''})`);
  return out.join('\n');
}

// Skills with a real description: title, the first line of what it does, and when to use it.
function skillList(store) {
  let files = [];
  try { files = fs.readdirSync(store.skillsDir).filter(f => f.endsWith('.md')); } catch { return '- none yet'; }
  const rows = files.map(f => {
    let body = ''; try { body = fs.readFileSync(path.join(store.skillsDir, f), 'utf8'); } catch {}
    const lines = body.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    const title = (lines[0] || f).replace(/^#+\s*/, '');
    const when = (body.match(/^When:(.*)$/mi) || [, ''])[1].trim();
    const desc = (body.match(/^(Description|What):(.*)$/mi) || [, , ''])[2].trim() || (lines.slice(1).find(l => !/^(#|when:|steps:|\d+[.)]|[-*])/i.test(l)) || '');
    return `- ${f.replace(/\.md$/, '')}: ${title}${desc ? `. ${desc.replace(/\.$/, '').slice(0, 160)}` : ''}${when ? ` (use when: ${when.slice(0, 140)})` : ''}`;
  });
  return rows.join('\n') || '- none yet';
}

// make_file formats and any user templates in Orbit's templates folder.
function templateList(store) {
  const dir = path.join(store.dir, 'templates');
  let user = [];
  try { fs.mkdirSync(dir, { recursive: true }); user = fs.readdirSync(dir).filter(f => /\.(pptx|potx|docx|dotx|md|html|txt|csv|json)$/i.test(f)); } catch {}
  const lines = [
    '- make_file pptx: slides; each ## heading becomes a slide, tables get their own slide (Orbit\'s designed deck).',
    '- make_file pdf (default) / docx / html / md / txt / csv: a designed report, Word doc, page, or table from markdown.',
  ];
  if (user.length) lines.push(`- User templates in ${dir}: ${user.slice(0, 20).join(', ')}. When the user asks for something one of these fits, read it (read_file) and follow its structure, wording and style.`);
  else lines.push(`- User templates: none yet (the user can drop files in ${dir}).`);
  return lines.join('\n');
}

const ROUTING = `# Which tool
- Reading the web: web_search, then fetch_url on the best links. Use browser_* only when a page needs JavaScript to show its content, a sign-in, or interaction (clicking, typing, forms), or fetch_url came back empty or blocked.
- On this PC: a command (run_command) first; Windows UI tools only when no command, file or API does it.
- A connector or Google tool for its service beats the browser.`;

function capabilityMap(store, schemas) {
  return `# What you can do
Tools by group (use the right one first):
${toolGroups((schemas || []).map(t => t.function.name))}

Skills (read one with skill_read when the task matches):
${skillList(store)}

Templates for files:
${templateList(store)}

${ROUTING}`;
}

module.exports = { capabilityMap, toolGroups, skillList, templateList, hideAliases, ROUTING, ALIASES };
