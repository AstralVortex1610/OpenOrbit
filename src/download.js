// Orbit — verified downloads. A download only counts when the bytes are really what was asked for:
// the right file type by its magic bytes (not just the server's Content-Type), a sensible size, not an
// HTML error or login page, and for PDFs and Office files, a first page that matches the expected
// title or topic. If the plain download gets a web page or the wrong file, it tries once more through
// Orbit's signed-in browser (same cookies), then re-checks. It never reports success it didn't verify.
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFile, spawnSync } = require('child_process');
const { decodeEntities } = require('./search');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAX_BYTES = 200 * 1024 * 1024;
const EXT = { pdf: 'pdf', docx: 'docx', pptx: 'pptx', xlsx: 'xlsx', zip: 'zip', png: 'png', jpg: 'jpg', gif: 'gif', webp: 'webp', html: 'html', json: 'json', text: 'txt', epub: 'epub' };
const MIN_SIZE = { pdf: 800, docx: 400, pptx: 400, xlsx: 400, zip: 100, epub: 1000, png: 67, jpg: 125, gif: 26, webp: 26 };
const TYPE_ALIASES = { jpeg: 'jpg', word: 'docx', doc: 'docx', powerpoint: 'pptx', ppt: 'pptx', slides: 'pptx', excel: 'xlsx', xls: 'xlsx', image: 'image', txt: 'text', htm: 'html', md: 'text', csv: 'text' };
const normType = (t) => { const s = String(t || '').toLowerCase().replace(/^\./, '').trim(); return TYPE_ALIASES[s] || s; };

// ---------- what is this file, really ----------
function sniff(buf) {
  if (!buf || !buf.length) return 'empty';
  const b = buf.subarray(0, 16);
  const head = buf.subarray(0, 1024).toString('latin1');
  if (head.slice(0, 1024).includes('%PDF-')) return 'pdf'; // some servers prepend a few junk bytes
  if (b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) {
    const names = zipNames(buf);
    if (names.some(n => n.startsWith('word/'))) return 'docx';
    if (names.some(n => n.startsWith('ppt/'))) return 'pptx';
    if (names.some(n => n.startsWith('xl/'))) return 'xlsx';
    if (names.includes('META-INF/container.xml')) return 'epub';
    return 'zip';
  }
  if (b[0] === 0x89 && head.slice(1, 4) === 'PNG') return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (head.startsWith('GIF8')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  const txt = buf.subarray(0, 4096).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^<!doctype html|^<html|^<head|^<body|<html[\s>]/i.test(txt.slice(0, 600)) || (/<(title|div|script|meta)\b/i.test(txt) && /^</.test(txt))) return 'html';
  if (/^[[{]/.test(txt)) { try { JSON.parse(buf.toString('utf8')); return 'json'; } catch {} }
  // Mostly printable → text.
  let bad = 0; const n = Math.min(buf.length, 2048); for (let i = 0; i < n; i++) { const c = buf[i]; if (c < 9 || (c > 13 && c < 32)) bad++; }
  return bad / n < 0.02 ? 'text' : 'binary';
}
// File names from a zip's central directory (enough to tell DOCX from PPTX without unzipping).
function zipNames(buf) {
  const names = [];
  let i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  while (i >= 0 && names.length < 500) {
    if (i + 46 > buf.length) break;
    const len = buf.readUInt16LE(i + 28); const extra = buf.readUInt16LE(i + 30); const comment = buf.readUInt16LE(i + 32);
    names.push(buf.subarray(i + 46, i + 46 + len).toString('utf8'));
    i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), i + 46 + len + extra + comment);
  }
  if (!names.length) { // no central directory (truncated): fall back to local headers
    let j = 0; while ((j = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), j)) >= 0 && names.length < 50) { if (j + 30 > buf.length) break; const len = buf.readUInt16LE(j + 26); names.push(buf.subarray(j + 30, j + 30 + len).toString('utf8')); j += 30 + len; }
  }
  return names;
}
const kindFamily = (k) => (['png', 'jpg', 'gif', 'webp'].includes(k) ? 'image' : k);

// ---------- PDF text ----------
let _pdftotext;
function hasPdftotext() {
  if (_pdftotext !== undefined) return _pdftotext;
  if (process.env.ORBIT_NO_PDFTOTEXT === '1') return (_pdftotext = false);
  try { const r = spawnSync('pdftotext', ['-v'], { timeout: 4000, windowsHide: true }); _pdftotext = !r.error; } catch { _pdftotext = false; }
  return _pdftotext;
}
function pdftotext(buf, { first = 1, last = 1 } = {}) {
  return new Promise((resolve) => {
    const tmp = path.join(os.tmpdir(), `orbit-dl-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
    fs.writeFileSync(tmp, buf);
    execFile('pdftotext', ['-q', '-f', String(first), '-l', String(last), '-enc', 'UTF-8', tmp, '-'], { timeout: 10000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, out) => {
      try { fs.unlinkSync(tmp); } catch {}
      resolve(err ? null : String(out || ''));
    });
  });
}

// A light PDF reader (no dependencies): objects, object streams, Flate, the page tree, ToUnicode maps,
// and the text operators. Enough to read titles and first pages of ordinary PDFs.
function parsePdf(buf) {
  const s = buf.toString('latin1');
  const objs = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g; let m;
  while ((m = re.exec(s))) {
    const num = +m[1]; const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start); if (end < 0) break;
    let body = s.slice(start, end); let stream = null;
    const si = body.search(/\bstream\r?\n/);
    if (si >= 0) {
      const dict = body.slice(0, si);
      const dataStart = start + si + body.slice(si).match(/^stream\r?\n/)[0].length;
      const lm = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      let dataEnd = lm ? dataStart + +lm[1] : -1;
      if (dataEnd < 0 || dataEnd > buf.length || s.slice(dataEnd, dataEnd + 30).indexOf('endstream') < 0) dataEnd = s.lastIndexOf('endstream', end);
      stream = buf.subarray(dataStart, Math.max(dataStart, dataEnd)); body = dict;
    }
    objs.set(num, { dict: body, stream });
    re.lastIndex = end;
  }
  const decode = (o) => {
    if (!o || !o.stream) return Buffer.alloc(0);
    if (o._dec) return o._dec;
    let d = o.stream;
    if (/\/FlateDecode|\/Fl\b/.test(o.dict)) {
      for (const f of [() => zlib.inflateSync(d), () => zlib.inflateSync(d, { finishFlush: zlib.constants.Z_SYNC_FLUSH }), () => zlib.inflateRawSync(d.subarray(2), { finishFlush: zlib.constants.Z_SYNC_FLUSH })]) { try { d = f(); break; } catch {} }
    } else if (/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode|LZWDecode|ASCII85Decode)/.test(o.dict)) d = Buffer.alloc(0);
    return (o._dec = d);
  };
  // Objects packed in object streams.
  for (const [, o] of [...objs]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict)) continue;
    const d = decode(o).toString('latin1'); const first = +((o.dict.match(/\/First\s+(\d+)/) || [])[1] || 0); const n = +((o.dict.match(/\/N\s+(\d+)/) || [])[1] || 0);
    const nums = d.slice(0, first).trim().split(/\s+/).map(Number);
    for (let k = 0; k < n; k++) {
      const num = nums[2 * k]; const off = first + nums[2 * k + 1]; const next = k + 1 < n ? first + nums[2 * k + 3] : d.length;
      if (!objs.has(num)) objs.set(num, { dict: d.slice(off, next), stream: null });
    }
  }
  const get = (ref) => { const mm = String(ref || '').match(/^\s*(\d+)\s+\d+\s+R/); return mm ? objs.get(+mm[1]) : null; };
  // Value of /Key in a dict: a ref, a <<dict>>, an [array] or a token.
  const val = (dict, key) => {
    const i = dict.search(new RegExp(`/${key}(?![A-Za-z0-9])`)); if (i < 0) return null;
    let rest = dict.slice(i + key.length + 1).trimStart();
    const ref = rest.match(/^(\d+\s+\d+\s+R)/); if (ref) return ref[1];
    if (rest.startsWith('<<')) { let depth = 0; for (let j = 0; j < rest.length - 1; j++) { if (rest.startsWith('<<', j)) { depth++; j++; } else if (rest.startsWith('>>', j)) { depth--; j++; if (!depth) return rest.slice(0, j + 1); } } return rest; }
    if (rest.startsWith('[')) { const j = rest.indexOf(']'); return rest.slice(0, j + 1); }
    const t = rest.match(/^(\/?[^\s/<>[\]()]+|\([^)]*\))/); return t ? t[1] : null;
  };
  const deref = (v) => { if (!v) return ''; const o = get(v); return o ? o.dict : v; };
  // Page order from the catalog's page tree; fall back to object order.
  const pages = [];
  const walk = (node, depth = 0) => {
    if (!node || depth > 30 || pages.length > 50) return;
    if (/\/Type\s*\/Page(?!s)/.test(node.dict)) { pages.push(node); return; }
    const kids = val(node.dict, 'Kids'); const kd = kids && kids.startsWith('[') ? kids : deref(kids);
    for (const r of (kd || '').match(/\d+\s+\d+\s+R/g) || []) walk(get(r), depth + 1);
  };
  const cat = [...objs.values()].find(o => /\/Type\s*\/Catalog/.test(o.dict));
  if (cat) walk(get(val(cat.dict, 'Pages')));
  if (!pages.length) for (const o of objs.values()) if (/\/Type\s*\/Page(?!s)/.test(o.dict)) pages.push(o);
  // Document title from the Info dict or XMP.
  let title = '';
  for (const o of objs.values()) {
    const t = o.dict.match(/\/Title\s*(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>)/);
    if (t && !/\/Type\s*\/(Page|Annot|Outlines)/.test(o.dict)) { title = pdfString(t[1]); if (title.trim()) break; }
  }
  if (!title) { const x = s.match(/<dc:title>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/); if (x) title = x[1]; }
  return { objs, pages, get, val, deref, decode, title: title.replace(/\s+/g, ' ').trim() };
}
// PDF string literal or hex string → text (UTF-16BE when it has a BOM, else PDFDocEncoding ≈ latin1).
function pdfBytes(tok) {
  if (tok.startsWith('<')) { const h = tok.slice(1, -1).replace(/\s+/g, ''); return Buffer.from(h.length % 2 ? h + '0' : h, 'hex'); }
  const inner = tok.slice(1, -1); const out = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c !== '\\') { out.push(c.charCodeAt(0) & 0xff); continue; }
    const n = inner[++i];
    if (n === undefined) break;
    const map = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
    if (n in map) out.push(map[n]);
    else if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(inner[i + 1])) o += inner[++i]; out.push(parseInt(o, 8) & 0xff); }
    else if (n === '\r' || n === '\n') { if (n === '\r' && inner[i + 1] === '\n') i++; }
    else out.push(n.charCodeAt(0));
  }
  return Buffer.from(out);
}
function pdfString(tok) {
  const b = pdfBytes(tok);
  if (b[0] === 0xfe && b[1] === 0xff) { const sw = Buffer.from(b.subarray(2)); for (let i = 0; i + 1 < sw.length; i += 2) { const t = sw[i]; sw[i] = sw[i + 1]; sw[i + 1] = t; } return sw.toString('utf16le'); }
  return b.toString('latin1');
}
// ToUnicode CMap → { len: code bytes, map: Map(code → string) }
function parseCMap(text) {
  const map = new Map(); let len = 1;
  const cs = text.match(/begincodespacerange\s*<([0-9A-Fa-f]+)>/); if (cs) len = Math.max(1, cs[1].length / 2);
  const u = (h) => { const b = Buffer.from(h.length % 4 ? h.padStart(Math.ceil(h.length / 4) * 4, '0') : h, 'hex'); const sw = Buffer.from(b); for (let i = 0; i + 1 < sw.length; i += 2) { const t = sw[i]; sw[i] = sw[i + 1]; sw[i + 1] = t; } return sw.toString('utf16le'); };
  for (const blk of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const p of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(p[1], 16), u(p[2]));
  for (const blk of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of blk[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g)) {
      const a = parseInt(p[1], 16), z = Math.min(parseInt(p[2], 16), a + 5000);
      if (p[4]) { const base = parseInt(p[4], 16); for (let c = a; c <= z; c++) map.set(c, String.fromCodePoint(base + (c - a))); }
      else { const arr = [...p[5].matchAll(/<([0-9A-Fa-f]+)>/g)].map(x => u(x[1])); for (let c = a; c <= z && c - a < arr.length; c++) map.set(c, arr[c - a]); }
    }
  }
  return { len, map };
}
function pageText(pdf, page) {
  const contents = pdf.val(page.dict, 'Contents');
  const refs = contents ? (contents.startsWith('[') ? contents.match(/\d+\s+\d+\s+R/g) || [] : (() => { const o = pdf.get(contents); if (o && !o.stream && /^\s*\[/.test(o.dict)) return o.dict.match(/\d+\s+\d+\s+R/g) || []; return [contents]; })()) : [];
  const data = refs.map(r => pdf.decode(pdf.get(r)).toString('latin1')).join('\n');
  // Fonts on this page (resources may be inherited from the parent; check both).
  const fonts = {};
  let res = pdf.deref(pdf.val(page.dict, 'Resources'));
  if (!res) { const par = pdf.get(pdf.val(page.dict, 'Parent')); if (par) res = pdf.deref(pdf.val(par.dict, 'Resources')); }
  const fd = res ? pdf.deref(pdf.val(res, 'Font')) : '';
  for (const fm of (fd || '').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+\s+\d+\s+R)/g)) {
    const font = pdf.get(fm[2]); if (!font) continue;
    const tu = pdf.get(pdf.val(font.dict, 'ToUnicode'));
    fonts[fm[1]] = tu ? parseCMap(pdf.decode(tu).toString('latin1')) : { len: /\/Type0/.test(font.dict) ? 2 : 1, map: null };
  }
  let font = { len: 1, map: null }; let out = '';
  const decodeStr = (tok) => {
    const b = pdfBytes(tok);
    if (!font.map) return font.len === 2 ? '' : b.toString('latin1');
    let t = ''; for (let i = 0; i + font.len <= b.length; i += font.len) { const code = font.len === 2 ? b.readUInt16BE(i) : b[i]; t += font.map.get(code) ?? (font.len === 1 ? String.fromCharCode(code) : ''); }
    return t;
  };
  const tokRe = /\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/<>[\]()]+|-?\d*\.?\d+|[A-Za-z'"*]+/g;
  const stack = []; let arr = null; let m;
  // Nested parentheses inside literal strings are rare in text; the regex handles escaped ones.
  while ((m = tokRe.exec(data))) {
    const t = m[0];
    if (t === '[') { arr = []; continue; }
    if (t === ']') { stack.push(arr || []); arr = null; continue; }
    if (arr) { arr.push(t); continue; }
    if (/^[A-Za-z'"*]+$/.test(t)) {
      const op = t;
      if (op === 'Tf') { const name = (stack[stack.length - 2] || '').slice(1); font = fonts[name] || { len: 1, map: null }; }
      else if (op === 'Tj' || op === "'" || op === '"') { if (op !== 'Tj') out += '\n'; const s0 = stack[stack.length - 1]; if (s0 && /^[(<]/.test(s0)) out += decodeStr(s0); }
      else if (op === 'TJ') { const a = stack[stack.length - 1] || []; for (const x of a) { if (/^[(<]/.test(x)) out += decodeStr(x); else if (+x < -180) out += ' '; } }
      else if (op === 'T*') out += '\n';
      else if (op === 'Td' || op === 'TD') { const ty = +stack[stack.length - 1]; out += Math.abs(ty) > 0.5 ? '\n' : '\u0001'; }
      else if (op === 'Tm') out += '\n';
      else if (op === 'ET') out += '\n';
      stack.length = 0;
    } else stack.push(t);
  }
  // A sideways move is a word gap only when the PDF doesn't write its spaces as characters
  // (Chrome splits words for kerning and writes real spaces; some generators don't).
  out = out.replace(/\u0001/g, / \S/.test(out.replace(/\u0001/g, '')) ? '' : ' ');
  return out.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
function pdfTextJS(buf, { first = 1, last = 1 } = {}) {
  const pdf = parsePdf(buf);
  const pages = pdf.pages.slice(first - 1, last);
  return { text: pages.map(p => { try { return pageText(pdf, p); } catch { return ''; } }).join('\n\f\n'), title: pdf.title, pages: pdf.pages.length };
}
// Text of pages first..last: pdftotext when installed (best), else the JS reader.
async function pdfText(buf, { first = 1, last = 1, maxPages } = {}) {
  if (maxPages) last = first + maxPages - 1;
  if (hasPdftotext()) { const t = await pdftotext(buf, { first, last }); if (t && t.trim()) return t; }
  try { return pdfTextJS(buf, { first, last }).text; } catch { return ''; }
}

// ---------- does the content match what was asked for ----------
const STOP = new Set('a an the and or of to in on for with by at from as is are be this that it its pdf file document doc download copy version final full official paper report notes free online'.split(' '));
const words = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function fuzzyMatch(expected, text) {
  const want = [...new Set(words(expected).filter(w => !STOP.has(w) && (w.length > 1 || /\d/.test(w))))];
  if (!want.length) return { score: 1, hits: [], missing: [], checked: false };
  const have = new Set(words(text)); const haveArr = [...have];
  // PDFs often space out letters ("R ainfall"); also look in the text with the spaces taken out.
  const compact = words(text).join('');
  const hits = []; const missing = [];
  for (const w of want) {
    const stem = w.length >= 5 ? w.slice(0, Math.max(4, w.length - 3)) : null;
    if (have.has(w) || (stem && haveArr.some(h => h.startsWith(stem))) || (/\d/.test(w) && String(text).toLowerCase().includes(w)) || (w.length >= 5 && compact.includes(w))) hits.push(w); else missing.push(w);
  }
  return { score: hits.length / want.length, hits, missing, checked: true };
}
const PASS = (m, n) => (n <= 2 ? m.score >= 0.99 : n <= 4 ? m.score >= 0.66 : m.score >= 0.6);

async function officeText(buf, kind) {
  try {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(buf);
    const core = zip.file('docProps/core.xml') ? await zip.file('docProps/core.xml').async('string') : '';
    const title = ((core.match(/<dc:title>([\s\S]*?)<\/dc:title>/) || [])[1] || '').trim();
    let main = '';
    if (kind === 'docx' && zip.file('word/document.xml')) main = await zip.file('word/document.xml').async('string');
    if (kind === 'pptx') { const f = zip.file('ppt/slides/slide1.xml'); if (f) main = await f.async('string'); }
    if (kind === 'xlsx') { const f = zip.file('xl/sharedStrings.xml'); if (f) main = await f.async('string'); }
    const text = main.replace(/<\/(w:p|a:p)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, 4000);
    return { title, text };
  } catch { return { title: '', text: '' }; }
}
function htmlTitle(buf) {
  const h = buf.subarray(0, 200000).toString('utf8');
  const t = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const body = h.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  return { title: decodeEntities(t).replace(/\s+/g, ' ').trim(), text: decodeEntities(body).replace(/\s+/g, ' ').slice(0, 240) };
}

// Check one response. Returns { ok, kind, verdict, problem, detail, title, firstPage }.
async function verify(buf, { status = 200, contentType = '', expectType, expect, url = '' } = {}) {
  const want = normType(expectType) || guessType(url, contentType);
  const kind = sniff(buf); const size = buf ? buf.length : 0;
  const ctNote = contentType ? `server said ${contentType.split(';')[0]}` : 'no content type';
  const res = { ok: false, kind, size, contentType, want: want || 'any', problem: '', detail: '', title: '', firstPage: '' };
  if (status >= 400) {
    res.problem = 'http_error';
    const h = kind === 'html' ? htmlTitle(buf) : null;
    res.detail = `The server answered HTTP ${status}${h && h.title ? ` with a page titled "${h.title}"` : ''}${h && /just a moment|attention required|captcha|verify you are human|access denied|cf-chl/i.test(h.title + ' ' + h.text) ? ' (a bot check, not a missing file)' : ''}.`;
    return res;
  }
  if (kind === 'empty') { res.problem = 'empty'; res.detail = 'The response was empty (0 bytes).'; return res; }
  if (kind === 'html' && want !== 'html') {
    const h = htmlTitle(buf);
    res.problem = 'html_instead'; res.title = h.title;
    res.detail = `Got a web page instead of ${want === 'any' ? 'a file' : 'a ' + want.toUpperCase()} (${ctNote}, ${size} bytes)${h.title ? `, titled "${h.title}"` : ''}${h.text ? `. It says: "${h.text.slice(0, 160)}"` : ''}.`;
    return res;
  }
  if (want && want !== 'any' && want !== kind && !(want === 'image' && kindFamily(kind) === 'image') && !(want === 'zip' && ['docx', 'pptx', 'xlsx', 'epub'].includes(kind)) && !(want === 'text' && ['json', 'text'].includes(kind))) {
    res.problem = 'wrong_type'; res.detail = `Expected ${want.toUpperCase()} but the bytes are ${kind.toUpperCase()} (${ctNote}).`; return res;
  }
  const min = MIN_SIZE[kind] || 1;
  if (size < min) { res.problem = 'too_small'; res.detail = `Only ${size} bytes, too small to be a real ${kind.toUpperCase()}.`; return res; }
  if (kind === 'pdf' && buf.subarray(Math.max(0, size - 2048)).toString('latin1').indexOf('%%EOF') < 0) res.truncatedNote = 'No %%EOF marker at the end, so the PDF may be cut short.';
  // Content check against the expected title / topic.
  let text = '', title = '';
  if (kind === 'pdf') {
    let js = null; try { js = pdfTextJS(buf, { first: 1, last: 1 }); } catch {}
    title = js ? js.title : '';
    text = (await pdfText(buf, { first: 1, last: 1 })) || '';
    res.pages = js ? js.pages : undefined;
  } else if (['docx', 'pptx', 'xlsx'].includes(kind)) ({ title, text } = await officeText(buf, kind));
  else if (['text', 'json', 'html'].includes(kind)) text = buf.subarray(0, 20000).toString('utf8');
  res.title = title; res.firstPage = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!expect) { res.ok = true; res.verdict = 'type_ok'; res.detail = `Real ${kind.toUpperCase()} (${fmtSize(size)}). Content not checked: no expected title was given.`; return res; }
  if (!['pdf', 'docx', 'pptx', 'xlsx', 'text', 'json', 'html'].includes(kind)) { res.ok = true; res.verdict = 'type_ok'; res.detail = `Real ${kind.toUpperCase()} (${fmtSize(size)}). Its content can't be checked against "${expect}" (not a text document).`; return res; }
  if (!text.trim() && !title.trim()) { res.ok = true; res.verdict = 'type_ok_unreadable'; res.detail = `Real ${kind.toUpperCase()} (${fmtSize(size)}), but its first page has no readable text (likely scanned), so the match with "${expect}" is unverified.`; return res; }
  let m = fuzzyMatch(expect, `${title}\n${text}`);
  const n = m.hits.length + m.missing.length;
  if (!PASS(m, n) && kind === 'pdf') { // a cover page: look at page 2 too
    const t2 = await pdfText(buf, { first: 2, last: 2 }).catch(() => '');
    if (t2) { const m2 = fuzzyMatch(expect, `${title}\n${text}\n${t2}`); if (m2.score > m.score) m = m2; }
  }
  res.match = m;
  if (PASS(m, n)) { res.ok = true; res.verdict = 'verified'; res.detail = `Real ${kind.toUpperCase()} (${fmtSize(size)}${res.pages ? `, ${res.pages} pages` : ''}); first page matches "${expect}" (${m.hits.length}/${n} key words${title ? `; title "${title.slice(0, 80)}"` : ''}).`; return res; }
  res.problem = 'mismatch';
  res.detail = `It is a real ${kind.toUpperCase()}, but its first page doesn't match "${expect}" (found ${m.hits.length}/${n} key words; missing: ${m.missing.slice(0, 6).join(', ')}). ${title ? `Its title is "${title.slice(0, 100)}". ` : ''}First page starts: "${res.firstPage.slice(0, 160)}"`;
  return res;
}
function guessType(url, ct) {
  const ext = (String(url).split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i) || [])[1];
  const t = normType(ext);
  if (['pdf', 'docx', 'pptx', 'xlsx', 'zip', 'png', 'jpg', 'gif', 'webp', 'epub'].includes(t)) return t;
  if (/pdf/i.test(ct)) return 'pdf';
  return '';
}
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

// ---------- getting the bytes ----------
async function httpGet(url, { timeoutMs = 30000, fetchImpl = fetch, accept } = {}) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: accept || '*/*', 'Accept-Language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: ac.signal });
    const parts = []; let n = 0;
    if (r.body && r.body.getReader) { const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(Buffer.from(value)); n += value.length; if (n > MAX_BYTES) { await rd.cancel().catch(() => {}); throw new Error(`bigger than ${MAX_BYTES / 1048576} MB`); } } }
    else parts.push(Buffer.from(await r.arrayBuffer()));
    return { buf: Buffer.concat(parts), status: r.status, contentType: r.headers.get('content-type') || '', disposition: r.headers.get('content-disposition') || '', finalUrl: r.url || url, via: 'direct' };
  } finally { clearTimeout(timer); }
}

// Through the signed-in browser: open the URL in a spare tab (a download event, a PDF viewer, or a page
// whose JavaScript sets cookies), then fetch it again with the browser's cookies.
async function browserGet(browser, url, { timeoutMs = 30000 } = {}) {
  await browser._ensure();
  const ctx = browser.ctx; const owner = browser.parent || browser;
  const page = await ctx.newPage(); try { owner.claimed && owner.claimed.add(page); } catch {}
  const tried = [];
  try {
    const dlP = page.waitForEvent('download', { timeout: timeoutMs }).catch(() => null);
    let resp = null;
    try { resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }); } catch (e) { tried.push(String(e.message || e).split('\n')[0].slice(0, 80)); }
    const dl = await Promise.race([dlP, new Promise(r => setTimeout(() => r(null), resp ? 1500 : Math.min(timeoutMs, 15000)))]);
    if (dl) {
      const p = await dl.path().catch(() => null);
      if (p && fs.existsSync(p)) return { buf: fs.readFileSync(p), status: 200, contentType: '', disposition: `attachment; filename="${dl.suggestedFilename()}"`, finalUrl: dl.url(), via: 'browser download' };
    }
    const out = [];
    if (resp) {
      const ct = (await resp.allHeaders().catch(() => ({})))['content-type'] || '';
      if (!/html/i.test(ct)) { const body = await resp.body().catch(() => null); if (body && body.length) out.push({ buf: body, status: resp.status(), contentType: ct, disposition: '', finalUrl: resp.url(), via: 'browser page' }); }
    }
    if (!out.length) {
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      const r = await ctx.request.get(url, { timeout: timeoutMs, failOnStatusCode: false, maxRedirects: 10 });
      const h = r.headers();
      out.push({ buf: await r.body(), status: r.status(), contentType: h['content-type'] || '', disposition: h['content-disposition'] || '', finalUrl: r.url(), via: 'browser (signed-in cookies)' });
    }
    const links = await page.$$eval('a[href]', as => as.slice(0, 400).map(a => ({ href: a.href, text: (a.innerText || a.title || '').trim().slice(0, 120) }))).catch(() => []);
    return { ...out[0], links, fetch: async (u) => { const r = await ctx.request.get(u, { timeout: timeoutMs, failOnStatusCode: false }); const h = r.headers(); return { buf: await r.body(), status: r.status(), contentType: h['content-type'] || '', disposition: h['content-disposition'] || '', finalUrl: r.url(), via: 'browser (signed-in cookies)' }; } };
  } finally { await page.close().catch(() => {}); }
}

// A landing page often links to the real file. Pick the most likely link (one hop only).
function linksFromHtml(buf, base) {
  const h = buf.subarray(0, 2_000_000).toString('utf8'); const out = [];
  for (const m of h.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) { try { out.push({ href: new URL(m[1].replace(/&amp;/g, '&'), base).href, text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }); } catch {} }
  const meta = h.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'>\s]+)/i);
  if (meta) { try { out.unshift({ href: new URL(meta[1], base).href, text: 'refresh' , refresh: true }); } catch {} }
  return out;
}
function bestLinks(links, { want, expect, base }) {
  const ext = want && want !== 'any' ? EXT[want] || want : '';
  const baseHost = (() => { try { return new URL(base).host; } catch { return ''; } })();
  return links.map(l => {
    let s = 0; const p = l.href.split(/[?#]/)[0].toLowerCase();
    if (l.refresh) s += 3;
    if (ext && p.endsWith('.' + ext)) s += 3;
    else if (ext && (new RegExp(`\\b${ext}\\b`, 'i').test(l.text) || new RegExp(`[/=]${ext}([/?&]|$)`, 'i').test(l.href))) s += 2;
    if (/download|\/file|attachment|getfile|viewfile|\/pdf\b/i.test(l.href) || /download|full text|pdf/i.test(l.text)) s += 1.5;
    if (expect) s += fuzzyMatch(expect, l.text + ' ' + decodeURIComponent(p).replace(/[-_/.]+/g, ' ')).score * 2;
    try { if (new URL(l.href).host === baseHost) s += 0.3; } catch {}
    if (!/^https?:/i.test(l.href)) s = 0;
    return { ...l, s };
  }).filter(l => l.s >= 3).sort((a, b) => b.s - a.s).slice(0, 2);
}

function fileNameFor(r, url, kind, expect, filename) {
  let name = filename || '';
  if (!name) { const d = r.disposition || ''; const m = d.match(/filename\*=(?:UTF-8'')?([^;]+)/i) || d.match(/filename="?([^";]+)"?/i); if (m) { try { name = decodeURIComponent(m[1].replace(/"/g, '')); } catch { name = m[1]; } } }
  if (!name) { try { name = decodeURIComponent(new URL(r.finalUrl || url).pathname.split('/').pop() || ''); } catch {} }
  if (!name || name.length < 3 || !/\.[a-z0-9]{2,5}$/i.test(name) && expect) name = expect || name || 'download';
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'download';
  const ext = EXT[kind] || (name.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || 'bin';
  name = name.replace(/\.[a-z0-9]{2,5}$/i, '');
  return `${name}.${ext}`;
}
function uniquePath(dir, name) {
  let f = path.join(dir, name); const ext = path.extname(name); const base = name.slice(0, name.length - ext.length); let n = 2;
  while (fs.existsSync(f)) f = path.join(dir, `${base} (${n++})${ext}`);
  return f;
}

// The whole flow. Returns { ok, verdict, path, text, attempts }.
async function downloadVerified({ url, expect, type, folder, filename, browser, fetchImpl, timeoutMs = 30000 } = {}) {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('Give a full http(s) URL.');
  const want = normType(type) || guessType(url, '');
  const attempts = []; let good = null; let last = null;
  const check = async (r, label) => {
    const v = await verify(r.buf, { status: r.status, contentType: r.contentType, expectType: want, expect, url: r.finalUrl || url });
    attempts.push({ via: label || r.via, url: r.finalUrl || url, status: r.status, kind: v.kind, size: v.size, ok: v.ok, verdict: v.verdict || v.problem, detail: v.detail });
    last = { r, v };
    if (v.ok && !good) good = { r, v };
    return v;
  };
  const tryHop = async (r, getter) => {
    if (good || !r || !last || last.v.kind !== 'html') return;
    const links = bestLinks(r.links || linksFromHtml(r.buf, r.finalUrl || url), { want, expect, base: r.finalUrl || url });
    for (const l of links) { if (good) break; try { await check(await getter(l.href), `link on the page: ${l.text || l.href}`.slice(0, 90)); } catch (e) { attempts.push({ via: 'link on the page', url: l.href, ok: false, verdict: 'error', detail: String(e.message || e).slice(0, 120) }); } }
  };
  // 1) Plain HTTP.
  let first = null;
  try { first = await httpGet(url, { timeoutMs, fetchImpl }); await check(first, 'direct download'); }
  catch (e) { attempts.push({ via: 'direct download', url, ok: false, verdict: 'error', detail: e.name === 'AbortError' ? `No answer within ${Math.round(timeoutMs / 1000)}s.` : `Couldn't connect: ${String(e.message || e).slice(0, 120)}` }); }
  if (!good && first) await tryHop(first, (u) => httpGet(u, { timeoutMs, fetchImpl }));
  // 2) Through the signed-in browser when the plain download got a page, the wrong file, or nothing.
  if (!good && browser) {
    try {
      const b = await browserGet(browser, url, { timeoutMs });
      await check(b, b.via);
      if (!good) await tryHop(b, b.fetch);
    } catch (e) { attempts.push({ via: 'browser', url, ok: false, verdict: 'error', detail: `The browser couldn't get it: ${String(e.message || e).split('\n')[0].slice(0, 120)}` }); }
  }
  const log = attempts.map((a, i) => `${i + 1}. ${a.via}: ${a.ok ? 'OK' : 'failed'}${a.status ? ` (HTTP ${a.status}` + (a.kind ? `, ${a.kind}, ${a.size} bytes)` : ')') : ''} — ${a.detail}`).join('\n');
  if (!good) {
    const why = last ? last.v.detail : (attempts[attempts.length - 1] || {}).detail || 'Nothing was received.';
    return { ok: false, verdict: last ? last.v.problem : 'error', attempts, text: `NOT VERIFIED — nothing was saved. ${why}\nWhat was tried:\n${log}\nTell the user exactly this; don't call it downloaded and don't describe it as a server error unless an attempt above shows an HTTP 5xx. Try another link (research the official source) or open it with browser_navigate.` };
  }
  const { r, v } = good;
  const dir = folder; fs.mkdirSync(dir, { recursive: true });
  const file = uniquePath(dir, fileNameFor(r, url, v.kind, expect, filename));
  fs.writeFileSync(file, r.buf);
  const strong = v.verdict === 'verified';
  const head = strong ? 'VERIFIED' : v.verdict === 'type_ok' ? 'SAVED (file type verified)' : 'SAVED (content unverified)';
  return { ok: true, verdict: v.verdict, path: file, size: r.buf.length, kind: v.kind, attempts, text: `${head}: ${file}\n${v.detail}${v.truncatedNote ? ' ' + v.truncatedNote : ''}${attempts.length > 1 ? `\nWhat was tried:\n${log}` : ''}${strong ? '' : '\nSay plainly what was and was not checked.'}` };
}

module.exports = { downloadVerified, verify, sniff, zipNames, pdfText, pdfTextJS, parsePdf, fuzzyMatch, bestLinks, linksFromHtml, normType, hasPdftotext, _reset: () => { _pdftotext = undefined; } };
