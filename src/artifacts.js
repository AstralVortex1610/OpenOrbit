// Orbit — Artifacts: a doc, a slide deck or a PDF open in a side panel next to the chat.
// The user edits in place; selected text can go back to Orbit, whose artifact_edit replacement is
// applied in place. Exports: PPTX (pptxgenjs, using the user's PowerPoint template when there is one),
// PDF (Electron printToPDF) and DOCX (docs.js). Stored in <userData>/artifacts/<id>.json.
const fs = require('fs');
const path = require('path');
const os = require('os');
const docs = require('./docs');

const KINDS = ['doc', 'slides', 'pdf'];
const C = { ink: '1A1917', paper: 'F4ECDF', clay: 'C4673A', sand: 'E4A270', rust: 'AE4E27', muted: '6E655B', line: 'DCCFBD', soft: 'FAF5EC' };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (s) => String(s || '').replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*]+)\*/g, '$1$2').replace(/`([^`]+)`/g, '$1');
const safeFile = (s) => String(s || 'Orbit').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Orbit';

// ---------- slides: a simple JSON spec ----------
// { title, subtitle, slides: [{ layout: title|bullets|two|quote|section, title, subtitle, bullets[], left[], right[], quote, by, notes }] }
function mdToSlides(md, title) {
  const blocks = docs.parse(md); const slides = []; let cur = null;
  for (const b of blocks) {
    if (b.t === 'h' && b.level <= 2) { cur = { layout: 'bullets', title: plain(b.text), bullets: [] }; slides.push(cur); continue; }
    if (!cur) { cur = { layout: 'bullets', title: title || 'Overview', bullets: [] }; slides.push(cur); }
    if (b.t === 'list') cur.bullets.push(...b.items.map(i => i.text));
    else if (b.t === 'p' || b.t === 'h') cur.bullets.push(b.text);
    else if (b.t === 'quote') { cur.layout = 'quote'; cur.quote = b.text; }
    else if (b.t === 'table') cur.bullets.push(...b.rows.map(r => r.join(' · ')));
    else if (b.t === 'code') cur.bullets.push(b.text.split('\n')[0]);
  }
  return { title: title || (slides[0] && slides[0].title) || 'Slides', slides: [{ layout: 'title', title: title || 'Slides' }, ...slides] };
}
function normSlides(content, title) {
  let spec = content;
  if (typeof content === 'string') { const t = content.trim(); if (/^[{[]/.test(t)) { try { spec = JSON.parse(t); } catch { spec = null; } } else spec = mdToSlides(t, title); }
  if (Array.isArray(spec)) spec = { slides: spec };
  if (!spec || !Array.isArray(spec.slides)) spec = mdToSlides(String(content || ''), title);
  const list = (v) => (Array.isArray(v) ? v : v ? String(v).split('\n') : []).map(x => clip(typeof x === 'object' ? (x.text || '') : x, 400)).filter(x => x.trim()).slice(0, 14);
  return {
    title: clip(spec.title || title || 'Slides', 160), subtitle: clip(spec.subtitle || '', 240),
    slides: spec.slides.slice(0, 60).map((s, i) => {
      const o = { layout: ['title', 'bullets', 'two', 'quote', 'section'].includes(s.layout) ? s.layout : (i === 0 && !s.bullets ? 'title' : s.quote ? 'quote' : s.left || s.right ? 'two' : 'bullets'), title: clip(s.title || '', 200) };
      if (s.subtitle) o.subtitle = clip(s.subtitle, 300);
      if (o.layout === 'bullets' || s.bullets) o.bullets = list(s.bullets || s.body);
      if (o.layout === 'two') { o.left = list(s.left); o.right = list(s.right); if (s.leftTitle) o.leftTitle = clip(s.leftTitle, 80); if (s.rightTitle) o.rightTitle = clip(s.rightTitle, 80); }
      if (o.layout === 'quote') { o.quote = clip(s.quote || s.text || '', 600); if (s.by) o.by = clip(s.by, 120); }
      if (s.notes) o.notes = clip(s.notes, 2000);
      return o;
    }),
  };
}
function slidesToMd(spec) {
  let md = '';
  for (const s of spec.slides) {
    if (s.layout === 'title') { if (s.subtitle) md += `_${s.subtitle}_\n\n`; continue; }
    md += `## ${s.title || 'Slide'}\n\n`;
    if (s.subtitle) md += `${s.subtitle}\n\n`;
    if (s.bullets && s.bullets.length) md += s.bullets.map(b => `- ${b}`).join('\n') + '\n\n';
    if (s.layout === 'two') md += `${s.leftTitle ? `**${s.leftTitle}**\n\n` : ''}${(s.left || []).map(b => `- ${b}`).join('\n')}\n\n${s.rightTitle ? `**${s.rightTitle}**\n\n` : ''}${(s.right || []).map(b => `- ${b}`).join('\n')}\n\n`;
    if (s.layout === 'quote') md += `> ${s.quote}${s.by ? ` — ${s.by}` : ''}\n\n`;
  }
  return md;
}

// ---------- find & replace that tolerates markdown marks and spacing ----------
// The user selects rendered text ("bold words"), while the source may say "**bold** words".
function locate(src, find) {
  const f = String(find || ''); if (!f.trim()) return null;
  let i = src.indexOf(f); if (i >= 0) return { start: i, end: i + f.length };
  const chars = [...f.trim()];
  const pat = chars.map(ch => /\s/.test(ch) ? '\\s+' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[*_`~]*').replace(/(\\s\+)(\[\*_`~\]\*\\s\+)+/g, '$1');
  try { const m = new RegExp(pat).exec(src); if (m) return { start: m.index, end: m.index + m[0].length }; } catch {}
  // Last try: list markers and line breaks between selected lines.
  try { const m = new RegExp(chars.map(ch => /\s/.test(ch) ? '[\\s\\-*#>\\d.]+' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[*_`~]*')).exec(src); if (m) return { start: m.index, end: m.index + m[0].length }; } catch {}
  return null;
}
function replaceIn(src, find, replace) { const r = locate(src, find); if (!r) return null; return { text: src.slice(0, r.start) + replace + src.slice(r.end), start: r.start, end: r.start + String(replace).length }; }

// ---------- PowerPoint template: colours, fonts and background from a .pptx ----------
async function readTemplate(file) {
  const JSZip = require('jszip');
  const z = await JSZip.loadAsync(fs.readFileSync(file));
  const out = { file, name: path.basename(file) };
  const theme = z.file(/ppt\/theme\/theme\d*\.xml$/)[0];
  if (theme) {
    const t = await theme.async('string');
    const col = (tag) => { const m = t.match(new RegExp(`<a:${tag}>([\\s\\S]*?)</a:${tag}>`)); if (!m) return null; const c = m[1].match(/srgbClr val="([0-9A-Fa-f]{6})"/) || m[1].match(/lastClr="([0-9A-Fa-f]{6})"/); return c ? c[1].toUpperCase() : null; };
    out.colors = { dk1: col('dk1'), lt1: col('lt1'), dk2: col('dk2'), lt2: col('lt2'), accent1: col('accent1'), accent2: col('accent2') };
    const major = t.match(/<a:majorFont>\s*<a:latin typeface="([^"]*)"/); const minor = t.match(/<a:minorFont>\s*<a:latin typeface="([^"]*)"/);
    out.headFont = major && major[1] || null; out.bodyFont = minor && minor[1] || null;
  }
  // Background: the master's, else the first layout that has one. An image (blip) or a solid colour.
  const parts = [...z.file(/ppt\/slideMasters\/slideMaster\d+\.xml$/), ...z.file(/ppt\/slideLayouts\/slideLayout\d+\.xml$/).sort((a, b) => parseInt(a.name.match(/(\d+)\.xml/)[1]) - parseInt(b.name.match(/(\d+)\.xml/)[1]))];
  for (const p of parts) {
    const x = await p.async('string'); const bg = x.match(/<p:bg>([\s\S]*?)<\/p:bg>/); if (!bg) continue;
    const blip = bg[1].match(/r:embed="([^"]+)"/);
    if (blip) {
      const relsPath = p.name.replace(/([^/]+)$/, '_rels/$1.rels'); const rels = z.file(relsPath) ? await z.file(relsPath).async('string') : '';
      const rel = rels.match(new RegExp(`Id="${blip[1]}"[^>]*Target="([^"]+)"`)) || rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${blip[1]}"`));
      if (rel) { const target = path.posix.normalize(path.posix.join(path.posix.dirname(p.name), rel[1])); const img = z.file(target); if (img) { const ext = path.extname(target).slice(1).toLowerCase().replace('jpg', 'jpeg'); out.bgImage = `image/${ext};base64,${await img.async('base64')}`; break; } }
    }
    const solid = bg[1].match(/srgbClr val="([0-9A-Fa-f]{6})"/); if (solid) { out.bgColor = solid[1].toUpperCase(); break; }
  }
  return out;
}
function findTemplate(store) {
  const s = store ? store.getSettings() : {};
  if (s.pptTemplate && fs.existsSync(s.pptTemplate) && /\.(pptx|potx)$/i.test(s.pptTemplate)) return s.pptTemplate;
  // None set: a .pptx/.potx dropped in a Templates folder is used.
  const dirs = [store && path.join(store.dir, 'templates'), path.join(os.homedir(), 'Documents', 'Orbit', 'Templates')].filter(Boolean);
  for (const d of dirs) { try { const f = fs.readdirSync(d).filter(x => /\.(pptx|potx)$/i.test(x) && !x.startsWith('~$')).sort()[0]; if (f) return path.join(d, f); } catch {} }
  return null;
}
const lum = (hex) => { const n = parseInt(hex || 'FFFFFF', 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };

async function slidesToPptx(spec, tpl) {
  const PptxGen = require('pptxgenjs');
  const p = new PptxGen(); p.layout = 'LAYOUT_WIDE'; p.title = spec.title; p.author = 'Orbit';
  const W = 13.333;
  const t = tpl || {}; const col = t.colors || {};
  const bg = t.bgColor || (t.bgImage ? null : 'FFFFFF');
  const dark = bg ? lum(bg) < 0.45 : lum(col.dk1 || '000000') > 0.5;
  const ink = t.colors ? (dark ? (col.lt1 || 'FFFFFF') : (col.dk1 || C.ink)) : C.ink;
  const accent = col.accent1 || C.clay; const accent2 = col.accent2 || C.sand;
  const HF = t.headFont || 'Georgia'; const BF = t.bodyFont || 'Segoe UI';
  if (t.bgImage || t.bgColor) p.defineSlideMaster({ title: 'ORBIT_TPL', background: t.bgImage ? { data: t.bgImage } : { color: t.bgColor }, objects: [] });
  const add = () => (t.bgImage || t.bgColor) ? p.addSlide({ masterName: 'ORBIT_TPL' }) : p.addSlide();
  const bul = (arr, o = {}) => arr.map(b => ({ text: plain(b), options: { bullet: { code: '25CF', color: accent }, breakLine: true, paraSpaceAfter: 8, color: ink, fontFace: BF, ...o } }));
  spec.slides.forEach((s, i) => {
    const sl = add();
    if (!tpl) sl.background = { color: s.layout === 'title' || s.layout === 'section' ? C.ink : 'FFFFFF' };
    const onDark = !tpl ? (s.layout === 'title' || s.layout === 'section') : dark;
    const txt = onDark ? (tpl ? ink : C.paper) : ink;
    if (s.layout === 'title' || s.layout === 'section') {
      if (!tpl) sl.addShape(p.ShapeType.ellipse, { x: 9.6, y: -1.6, w: 5, h: 5, line: { color: C.clay, width: 28 }, fill: { type: 'none' } });
      sl.addText(s.title || spec.title, { x: 0.8, y: 2.5, w: 10, h: 1.8, fontFace: HF, fontSize: s.layout === 'title' ? 42 : 34, color: txt, valign: 'top', fit: 'shrink' });
      if (s.subtitle || (i === 0 && spec.subtitle)) sl.addText(s.subtitle || spec.subtitle, { x: 0.8, y: 4.4, w: 10, h: 0.8, fontFace: BF, fontSize: 18, color: tpl ? accent : C.sand });
    } else {
      if (!tpl) sl.addShape(p.ShapeType.rect, { x: 0, y: 0, w: 0.18, h: 7.5, fill: { color: C.clay }, line: { color: C.clay } });
      sl.addText(s.title || '', { x: 0.7, y: 0.45, w: W - 1.4, h: 0.9, fontFace: HF, fontSize: 28, color: txt, fit: 'shrink' });
      sl.addShape(p.ShapeType.line, { x: 0.72, y: 1.38, w: 1.4, h: 0, line: { color: accent2, width: 3 } });
      if (s.subtitle) sl.addText(s.subtitle, { x: 0.7, y: 1.5, w: W - 1.4, h: 0.5, fontFace: BF, fontSize: 16, color: accent });
      const top = s.subtitle ? 2.1 : 1.7;
      if (s.layout === 'quote') {
        sl.addText(`“${plain(s.quote)}”`, { x: 1.2, y: top + 0.3, w: W - 2.4, h: 3.2, fontFace: HF, fontSize: 30, italic: true, color: txt, valign: 'middle', fit: 'shrink' });
        if (s.by) sl.addText(`— ${s.by}`, { x: 1.2, y: top + 3.6, w: W - 2.4, h: 0.5, fontFace: BF, fontSize: 16, color: accent });
      } else if (s.layout === 'two') {
        const colW = (W - 1.4 - 0.6) / 2;
        [[s.leftTitle, s.left], [s.rightTitle, s.right]].forEach(([h, arr], k) => {
          const x = 0.7 + k * (colW + 0.6);
          if (h) sl.addText(h, { x, y: top, w: colW, h: 0.5, fontFace: BF, fontSize: 18, bold: true, color: accent });
          if (arr && arr.length) sl.addText(bul(arr), { x, y: top + (h ? 0.6 : 0), w: colW, h: 4.4, fontSize: 18, valign: 'top', fit: 'shrink' });
        });
      } else if (s.bullets && s.bullets.length) sl.addText(bul(s.bullets), { x: 0.7, y: top, w: W - 1.4, h: 6.8 - top, fontSize: 20, valign: 'top', fit: 'shrink' });
      sl.addText(`${i + 1}`, { x: W - 1.1, y: 6.85, w: 0.6, h: 0.35, fontFace: BF, fontSize: 10, color: onDark ? txt : C.muted, align: 'right' });
    }
    if (s.notes) sl.addNotes(s.notes);
  });
  return p.write({ outputType: 'nodebuffer' });
}
// A 16:9 HTML deck (one slide per page) for printToPDF and the panel's look.
function slidesHtml(spec) {
  const li = (a) => (a || []).map(b => `<li>${esc(plain(b))}</li>`).join('');
  const pages = spec.slides.map((s, i) => {
    const dark = s.layout === 'title' || s.layout === 'section';
    let body = '';
    if (dark) body = `<div class="ring"></div><h1>${esc(s.title || spec.title)}</h1>${s.subtitle || (i === 0 && spec.subtitle) ? `<p class="sub">${esc(s.subtitle || spec.subtitle)}</p>` : ''}`;
    else {
      body = `<h2>${esc(s.title || '')}</h2><i class="bar"></i>${s.subtitle ? `<p class="sub2">${esc(s.subtitle)}</p>` : ''}`;
      if (s.layout === 'quote') body += `<blockquote>“${esc(plain(s.quote))}”${s.by ? `<cite>— ${esc(s.by)}</cite>` : ''}</blockquote>`;
      else if (s.layout === 'two') body += `<div class="two"><div>${s.leftTitle ? `<h3>${esc(s.leftTitle)}</h3>` : ''}<ul>${li(s.left)}</ul></div><div>${s.rightTitle ? `<h3>${esc(s.rightTitle)}</h3>` : ''}<ul>${li(s.right)}</ul></div></div>`;
      else body += `<ul>${li(s.bullets)}</ul>`;
      body += `<span class="n">${i + 1}</span>`;
    }
    return `<section class="${dark ? 'dark' : ''}">${body}</section>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: 13.333in 7.5in; margin: 0; } * { box-sizing: border-box; } body { margin: 0; font-family: "Segoe UI", system-ui, sans-serif; }
section { width: 13.333in; height: 7.5in; position: relative; overflow: hidden; padding: .5in .7in; background: #fff; color: #${C.ink}; break-after: page; border-left: .18in solid #${C.clay}; }
section.dark { background: #${C.ink}; color: #${C.paper}; border: 0; padding: 2.4in .8in; } .ring { position: absolute; right: -1.6in; top: -1.6in; width: 5in; height: 5in; border-radius: 50%; border: .38in solid #${C.clay}; }
h1 { font-family: Georgia, serif; font-weight: 500; font-size: 42pt; margin: 0; max-width: 9.5in; line-height: 1.1; } .sub { color: #${C.sand}; font-size: 18pt; margin-top: .3in; }
h2 { font-family: Georgia, serif; font-weight: 500; font-size: 28pt; margin: 0; } .bar { display: block; width: 1.4in; height: 3pt; background: #${C.sand}; margin: .12in 0 .3in; }
.sub2 { color: #${C.clay}; font-size: 16pt; margin: -.12in 0 .2in; } ul { font-size: 20pt; line-height: 1.4; padding-left: .35in; } li::marker { color: #${C.clay}; } li { margin: 0 0 .1in; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: .6in; } h3 { color: #${C.clay}; font-size: 18pt; margin: 0; } blockquote { font-family: Georgia, serif; font-style: italic; font-size: 30pt; margin: .5in .5in; } cite { display: block; font-size: 16pt; color: #${C.clay}; margin-top: .3in; font-style: normal; font-family: "Segoe UI", sans-serif; }
.n { position: absolute; right: .5in; bottom: .3in; font-size: 10pt; color: #${C.muted}; }
</style></head><body>${pages}</body></html>`;
}
async function htmlToPdf(html, opts = {}) {
  const { BrowserWindow } = require('electron');
  const tmp = path.join(os.tmpdir(), `orbit-art-${uid()}.html`); fs.writeFileSync(tmp, html);
  const win = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { javascript: false, sandbox: true } });
  try { await win.loadFile(tmp); return await win.webContents.printToPDF({ printBackground: true, ...opts }); } finally { win.destroy(); fs.rm(tmp, () => {}); }
}

class Artifacts {
  constructor({ dir, store, emit } = {}) {
    this.dir = path.join(dir, 'artifacts'); this.store = store; this.emit = emit || (() => {});
    this.cache = new Map(); this.currentId = null;
    fs.mkdirSync(this.dir, { recursive: true });
    Artifacts.instance = this;
  }
  _path(id) { if (!/^[a-z0-9]+$/i.test(String(id || ''))) throw new Error(`Bad artifact id ${id}`); return path.join(this.dir, `${id}.json`); }
  get(id) {
    if (!id) id = this.currentId; if (!id) throw new Error('No artifact is open. Use artifact_open first.');
    if (this.cache.has(id)) return this.cache.get(id);
    const a = JSON.parse(fs.readFileSync(this._path(id), 'utf8')); this.cache.set(id, a); return a;
  }
  list() { let f = []; try { f = fs.readdirSync(this.dir).filter(x => x.endsWith('.json')); } catch {} return f.map(x => { try { const a = this.get(x.slice(0, -5)); return { id: a.id, kind: a.kind, title: a.title, updated: a.updated }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.updated - a.updated); }
  _save(a) { a.updated = Date.now(); const p = this._path(a.id); fs.writeFileSync(p + '.tmp', JSON.stringify(a)); fs.renameSync(p + '.tmp', p); return a; }
  open({ kind, title, content, path: file } = {}) {
    kind = KINDS.includes(kind) ? kind : 'doc';
    const a = { id: uid(), kind, title: clip(title || (kind === 'slides' ? 'Slides' : kind === 'pdf' ? 'PDF' : 'Document'), 160), version: 1, created: Date.now() };
    if (kind === 'doc') a.content = clip(content || '', 200000);
    else if (kind === 'slides') { a.content = normSlides(content || '', title); a.title = title || a.content.title; }
    else {
      const f = file || content; if (!f || !fs.existsSync(String(f)) || !/\.pdf$/i.test(String(f))) throw new Error('For a PDF, give path (or content) as the path of a .pdf file on this PC. To show markdown as a document, use kind doc.');
      a.path = String(f); a.title = title || path.basename(a.path, '.pdf');
    }
    this.cache.set(a.id, a); this._save(a); this.currentId = a.id;
    this.emit({ type: 'artifact', op: 'open', artifact: a });
    return a;
  }
  // The user's own edits from the panel: saved quietly, Orbit reads them next time.
  save(id, content, title) {
    const a = this.get(id);
    if (a.kind === 'doc') a.content = clip(content, 200000);
    else if (a.kind === 'slides') a.content = normSlides(content, a.title);
    if (title) a.title = clip(title, 160);
    a.version++; this._save(a); return a;
  }
  edit(id, { find, replace, slide, field, content, title } = {}) {
    const a = this.get(id); let applied = null;
    if (content != null) {
      if (a.kind === 'doc') a.content = clip(content, 200000); else if (a.kind === 'slides') a.content = normSlides(content, a.title); else throw new Error('A PDF can\'t be edited in place.');
      applied = { whole: true };
    } else if (a.kind === 'slides' && slide != null && field) {
      const s = a.content.slides[Number(slide) - 1]; if (!s) throw new Error(`No slide ${slide}; there are ${a.content.slides.length}.`);
      s[field] = Array.isArray(s[field]) || Array.isArray(replace) ? [].concat(replace).map(String) : String(replace || '');
      a.content = normSlides(a.content, a.title); applied = { slide: Number(slide), field };
    } else {
      if (find == null || replace == null) throw new Error('Give find (the exact text to change) and replace, or content for a full rewrite.');
      if (a.kind === 'doc') { const r = replaceIn(a.content, find, String(replace)); if (!r) throw new Error(`Couldn't find that text in "${a.title}". Read it with artifact_read and quote it exactly.`); a.content = r.text; applied = { start: r.start, end: r.end, text: String(replace) }; }
      else if (a.kind === 'slides') {
        let hit = null;
        a.content.slides.forEach((s, i) => { if (hit) return; for (const k of ['title', 'subtitle', 'quote', 'by', 'leftTitle', 'rightTitle']) { if (hit || typeof s[k] !== 'string') continue; const r = replaceIn(s[k], find, String(replace)); if (r) { s[k] = r.text; hit = { slide: i + 1, field: k }; } } for (const k of ['bullets', 'left', 'right']) { if (hit || !Array.isArray(s[k])) continue; s[k].forEach((b, j) => { if (hit) return; const r = replaceIn(b, find, String(replace)); if (r) { s[k][j] = r.text; hit = { slide: i + 1, field: k, index: j }; } }); } });
        if (!hit) {
          // A selection across several bullets: replace them with the new lines.
          a.content.slides.forEach((s, i) => { if (hit || !Array.isArray(s.bullets)) return; const joined = s.bullets.join('\n'); const r = replaceIn(joined, find, String(replace)); if (r) { s.bullets = r.text.split('\n').filter(x => x.trim()); hit = { slide: i + 1, field: 'bullets' }; } });
        }
        if (!hit) throw new Error(`Couldn't find that text on any slide of "${a.title}".`);
        applied = { ...hit, text: String(replace) };
      } else throw new Error('A PDF can\'t be edited in place. Make a doc from it instead.');
    }
    if (title) a.title = clip(title, 160);
    a.version++; this._save(a); this.currentId = a.id;
    this.emit({ type: 'artifact', op: 'edit', artifact: a, applied });
    return { artifact: a, applied };
  }
  markdown(a) { return a.kind === 'doc' ? a.content : a.kind === 'slides' ? slidesToMd(a.content) : ''; }
  async exportBuffer(id, format) {
    const a = this.get(id); format = String(format || '').toLowerCase();
    if (a.kind === 'pdf') { if (format !== 'pdf') throw new Error('A PDF exports as PDF only.'); return { data: fs.readFileSync(a.path), format }; }
    if (format === 'pptx') {
      const spec = a.kind === 'slides' ? a.content : normSlides(mdToSlides(a.content, a.title), a.title);
      const tf = findTemplate(this.store); let tpl = null; try { if (tf) tpl = await readTemplate(tf); } catch (e) { tpl = null; }
      return { data: await slidesToPptx(spec, tpl), format, template: tpl ? tpl.name : null };
    }
    if (format === 'docx') return { data: await docs.toDocx({ title: a.title, content: this.markdown(a), sources: [] }), format };
    if (format === 'pdf') {
      if (a.kind === 'slides') return { data: await htmlToPdf(slidesHtml(a.content), { pageSize: { width: 13.333, height: 7.5 }, margins: { marginType: 'none' } }), format };
      return { data: (await docs.render({ title: a.title, content: a.content, format: 'pdf', kind: 'Document' })).data, format };
    }
    throw new Error('Export as pptx, pdf or docx.');
  }
  async export(id, format, dir) {
    const a = this.get(id); const r = await this.exportBuffer(id, format);
    dir = dir || path.join(os.homedir(), 'Documents', 'Orbit'); fs.mkdirSync(dir, { recursive: true });
    const base = safeFile(a.title); let file = path.join(dir, `${base}.${r.format}`); let n = 2;
    while (fs.existsSync(file)) file = path.join(dir, `${base} (${n++}).${r.format}`);
    fs.writeFileSync(file, r.data);
    return { path: file, name: path.basename(file), format: r.format, size: r.data.length, template: r.template || null };
  }
}

// The panel's "Ask Orbit to edit this": selection + instruction go to the main agent.
function askEdit(agent, arts, id, selection, instruction) {
  const a = arts.get(id); const sel = String(selection || '').slice(0, 4000); const ins = String(instruction || '').trim();
  if (!sel.trim() || !ins) return false;
  const text = `Edit the open ${a.kind === 'slides' ? 'slide deck' : 'document'} "${a.title}" (artifact ${a.id}). The user highlighted this text:\n"""\n${sel}\n"""\nTheir instruction: ${ins}\n\nCall artifact_edit once with id ${a.id}, find set to the highlighted text exactly as quoted, and replace set to the new text (same formatting style; for slides keep one bullet per line). Don't rewrite anything else. Then confirm in a few words.`;
  const display = `✎ ${ins} — on “${sel.replace(/\s+/g, ' ').slice(0, 80)}${sel.length > 80 ? '…' : ''}”`;
  if (agent.mainBusy) { agent.forwardToMain(text, 'app'); return 'forwarded'; }
  agent.queue.push({ type: 'user', text, display, source: 'app' }); agent._drain();
  return true;
}

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const SCHEMAS = [
  fn('artifact_open', 'Open a document, slide deck or PDF in the side panel next to the chat, where the user can read, edit in place and export (PPTX, PDF, DOCX). Use it for drafts the user will work on with you: essays, notes, plans, decks. doc: markdown. slides: JSON {title, subtitle, slides:[{layout: title|bullets|two|quote|section, title, subtitle, bullets[], left[], right[], leftTitle, rightTitle, quote, by, notes}]} (or markdown, one ## per slide). pdf: path of a .pdf file.', {
    kind: { type: 'string', enum: KINDS }, title: { type: 'string' }, content: { type: 'string', description: 'Markdown (doc), slide JSON or markdown (slides), or a .pdf path (pdf).' }, path: { type: 'string', description: 'pdf only: the file.' },
  }, ['kind']),
  fn('artifact_edit', 'Change the open artifact in place. Usually: find (exact text, e.g. what the user highlighted) + replace. For slides you can also give slide (1-based) + field (title, subtitle, bullets, left, right, quote) + replace. content replaces everything.', {
    id: { type: 'string', description: 'Artifact id. Default: the open one.' }, find: { type: 'string' }, replace: { type: 'string' }, slide: { type: 'number' }, field: { type: 'string' }, content: { type: 'string' }, title: { type: 'string' },
  }),
  fn('artifact_read', 'Read the open artifact as it is now, including the user\'s own edits.', { id: { type: 'string' } }),
];
const PROMPT = `
# Artifacts (side panel)
- For a draft the user will shape with you (essay, notes, plan, letter, slide deck) use artifact_open: it opens next to the chat, editable, with PPTX/PDF/DOCX export. Keep the chat reply to a line.
- The user edits it themselves; artifact_read before changing it. When they highlight text and ask for a change, call artifact_edit with find = that exact text and replace = the new text.`;

function buildArtifactTools(agent) {
  const arts = () => agent.artifacts || Artifacts.instance;
  return {
    async artifact_open(a = {}) { const r = arts().open(a); return `Opened "${r.title}" (${r.kind}, id ${r.id}) in the side panel${r.kind === 'slides' ? ` with ${r.content.slides.length} slides` : ''}. The user can edit and export it there; say so in a line.`; },
    async artifact_edit(a = {}) { const { artifact, applied } = arts().edit(a.id, a); return `Edited "${artifact.title}" in place${applied && applied.slide ? ` (slide ${applied.slide})` : ''}. Version ${artifact.version}.`; },
    async artifact_read({ id } = {}) { const x = arts().get(id); return x.kind === 'pdf' ? `PDF "${x.title}" at ${x.path}.` : `"${x.title}" (${x.kind}, id ${x.id}, version ${x.version}):\n\n${x.kind === 'slides' ? JSON.stringify(x.content, null, 1) : x.content}`; },
  };
}

// IPC for the side panel.
function registerIpc(ipcMain, agent, arts) {
  const h = (ch, f) => ipcMain.handle(ch, async (_e, ...a) => { try { return await f(...a); } catch (e) { return { error: e.message }; } });
  h('artifacts:list', () => arts.list());
  h('artifacts:get', (id) => arts.get(id));
  h('artifacts:current', () => (arts.currentId ? arts.get(arts.currentId) : null));
  h('artifacts:save', (id, content, title) => { const a = arts.save(id, content, title); return { version: a.version }; });
  h('artifacts:ask', (id, sel, ins) => askEdit(agent, arts, id, sel, ins));
  h('artifacts:export', (id, format) => arts.export(id, format));
  h('artifacts:pdfData', (id) => { const a = arts.get(id); return a.kind === 'pdf' ? new Uint8Array(fs.readFileSync(a.path)) : null; });
  h('artifacts:close', () => { arts.currentId = null; return true; });
  h('artifacts:pickTemplate', async () => {
    const { dialog, BrowserWindow } = require('electron');
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), { title: 'PowerPoint template', filters: [{ name: 'PowerPoint', extensions: ['pptx', 'potx'] }], properties: ['openFile'] });
    return r.canceled ? '' : r.filePaths[0];
  });
  h('artifacts:template', () => { const f = findTemplate(arts.store); return f ? { path: f, name: path.basename(f) } : null; });
}

module.exports = { registerIpc, Artifacts, askEdit, buildArtifactTools, SCHEMAS, PROMPT, normSlides, mdToSlides, slidesToMd, slidesToPptx, slidesHtml, readTemplate, findTemplate, locate, replaceIn };
