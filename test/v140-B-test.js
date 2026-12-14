// v0.14.0-B: Search v2 (query planning, many engines, merge/rank, page reading, passages, needs_browser,
// time budget) and verified downloads (magic bytes, HTML-instead-of-file, wrong title, landing-page hop,
// browser retry with cookies). OFFLINE-safe: every request goes to a local test server; any other host throws.
// Run: node test/v140-B-test.js   (browser retry part runs when a Chromium is found, else it is skipped)
const http = require('http'); const fs = require('fs'); const path = require('path'); const os = require('os');
const Module = require('module'); const orig = Module._load;
Module._load = function (r, ...a) { if (r === 'electron') return { shell: {}, nativeImage: null }; return orig.call(this, r, ...a); };

// Hard offline guard: nothing leaves 127.0.0.1.
const realFetch = global.fetch;
const outside = [];
global.fetch = (u, o) => { const h = new URL(typeof u === 'string' ? u : u.url).hostname; if (h !== '127.0.0.1' && h !== 'localhost') { outside.push(String(u)); return Promise.reject(new Error('offline test: blocked ' + h)); } return realFetch(u, o); };

const search = require('../src/search');
const download = require('../src/download');
let fails = 0;
const assert = (c, m) => { if (!c) { fails++; console.error('FAIL', m); } else console.log('ok  ', m); };

const FIX = path.join(__dirname, 'fixtures');
const THERMO = fs.readFileSync(path.join(FIX, 'v140-thermo.pdf'));
const PHOTO = fs.readFileSync(path.join(FIX, 'v140-photo.pdf'));
const CHROME = fs.readFileSync(path.join(FIX, 'v140-chromium.pdf')); // Chromium print: CID fonts + ToUnicode, kerning splits
let BASE = '';
const L = (p) => BASE + p;

// ---------- fake engines ----------
const pages = {
  official: '/gov/second-law',
  blog: '/blog/entropy-explained',
  spam: '/pinterest/entropy',
  spa: '/app/entropy',
  pdf: '/files/thermo.pdf',
};
const ddgHtml = () => `<html><body>
<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(L(pages.official))}&amp;rut=x">Second law of thermodynamics | Physics Agency</a>
<a class="result__snippet" href="#">Mar 3, 2026 — The total <b>entropy</b> of an isolated system never decreases.</a></div>
<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(L(pages.blog))}">Entropy explained simply</a>
<a class="result__snippet" href="#">A friendly guide to entropy and disorder.</a></div>
<div class="result"><a rel="nofollow" class="result__a" href="${L(pages.spam)}">Entropy pins and memes</a><a class="result__snippet">Save ideas</a></div>
</body></html>`;
const ddgLite = () => `<table><tr><td><a rel="nofollow" href="${L(pages.official)}" class='result-link'>Second law of thermodynamics</a></td></tr>
<tr><td class='result-snippet'>Official explainer: entropy of an isolated system.</td></tr>
<tr><td><a rel="nofollow" href="${L(pages.spa)}" class='result-link'>Entropy calculator app</a></td></tr>
<tr><td class='result-snippet'>Interactive entropy calculator.</td></tr></table>`;
const b64 = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '');
const bing = () => `<ol id="b_results"><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=a1${b64(L(pages.official))}&ntb=1">Second law of thermodynamics - Physics Agency</a></h2><div class="b_caption"><p>The second law says entropy never decreases.</p></div></li>
<li class="b_algo"><h2><a href="${L(pages.spa)}">Entropy calculator</a></h2><div class="b_caption"><p>Second law entropy app.</p></div></li>
<li class="b_algo"><h2><a href="${L(pages.pdf)}">Thermodynamics Lecture Notes (PDF)</a></h2><div class="b_caption"><p>Unit 3: Entropy and the Second Law.</p></div></li></ol>`;
const brave = () => `<div id="results"><div class="snippet svelte-1" data-type="web" data-pos="1"><a href="${L(pages.blog)}" class="h"><div class="title">Entropy explained simply</div></a><div class="snippet-description">Disorder, heat and the arrow of time.</div></div>
<div class="snippet" data-type="web"><a href="${L(pages.official)}?utm_source=brave"><div class="title">Second law | Physics Agency</div></a><div class="snippet-description">Entropy of an isolated system.</div></div></div>`;
const mojeek = () => `<ul class="results-standard"><li><a class="ob" href="${L(pages.official)}">x</a><h2><a class="title" href="${L(pages.official)}">Second law of thermodynamics</a></h2><p class="s">Entropy never decreases in an isolated system.</p></li></ul>`;
const wiki = () => JSON.stringify({ query: { search: [{ title: 'Second law of thermodynamics', snippet: 'The <span class="searchmatch">second law</span> of thermodynamics', timestamp: '2026-11-30T10:00:00Z' }] } });

const articleHtml = `<!doctype html><html><head><title>Second law of thermodynamics | Physics Agency</title>
<meta property="article:published_time" content="2026-03-03T09:00:00Z"></head><body>
<header><nav><a href="/">Home</a> <a href="/menu">Menu</a> Subscribe to newsletter entropy deals</nav></header>
<div class="sidebar">Related: entropy t-shirts entropy entropy</div>
<article><h1>Second law of thermodynamics</h1>
<p>The second law of thermodynamics states that the total entropy of an isolated system can never decrease over time; it stays constant only in ideal reversible processes.</p>
<p>Our office is open from Monday to Friday. Visitors should bring identification.</p>
<p>Rudolf Clausius introduced the concept of entropy in 1865, building on Carnot's work on heat engines.</p>
<p>Unrelated paragraph about parking and the cafeteria menu for staff members during holidays.</p>
</article><footer>Copyright Physics Agency. Cookie settings. entropy entropy</footer>
<script>var tracking = "entropy entropy entropy";</script></body></html>`;
const blogHtml = `<html><head><title>Entropy explained simply</title></head><body><main>
<p>Entropy is often described as disorder, but it is better thought of as the number of ways energy can be spread out.</p>
<p>In everyday life heat flows from hot to cold, which is the second law in action.</p>
<p>${'Filler about the author and their cat. '.repeat(10)}</p></main></body></html>`;
const spaHtml = `<!doctype html><html><head><title>Entropy app</title>${'<script src="/b.js"></script>'.repeat(6)}</head><body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>`;

let slowHits = 0;
function handler(req, res) {
  const u = new URL(req.url, BASE); const p = u.pathname;
  const send = (code, type, body, extra = {}) => { res.writeHead(code, { 'Content-Type': type, ...extra }); res.end(body); };
  if (p === '/e/ddg_html') return send(200, 'text/html', ddgHtml());
  if (p === '/e/ddg_lite') return send(200, 'text/html', ddgLite());
  if (p === '/e/bing') return send(200, 'text/html', bing());
  if (p === '/e/brave') return send(200, 'text/html', brave());
  if (p === '/e/mojeek') return send(200, 'text/html', mojeek());
  if (p === '/e/wiki') return send(200, 'application/json', wiki());
  if (p === '/k/brave') return send(req.headers['x-subscription-token'] === 'bk' ? 200 : 401, 'application/json', JSON.stringify({ web: { results: [{ url: L(pages.official), title: 'Second law (Brave API)', description: 'entropy', page_age: '2026-03-03T00:00:00' }] } }));
  if (p === '/k/tavily') return send(req.headers.authorization === 'Bearer tk' ? 200 : 401, 'application/json', JSON.stringify({ results: [{ url: L(pages.blog), title: 'Entropy (Tavily)', content: 'entropy disorder' }] }));
  if (p === '/k/serper') return send(req.headers['x-api-key'] === 'sk' ? 200 : 401, 'application/json', JSON.stringify({ organic: [{ link: L(pages.official), title: 'Second law (Serper)', snippet: 'entropy', date: 'Mar 3, 2026' }] }));
  if (p === '/e/blocked') return send(403, 'text/html', '<html><title>Captcha</title>Please solve this captcha, are you a robot?</html>');
  if (p === '/e/slow') { slowHits++; return setTimeout(() => send(200, 'text/html', ddgHtml()), 30000).unref(); }
  if (p === '/e/changed') return send(200, 'text/html', `<html><body><div class="new-layout"><a href="https://${'search.example'}/settings">Settings</a><a href="${L(pages.blog)}">Entropy explained simply for students</a></div></body></html>`);
  if (p === pages.official) return send(200, 'text/html; charset=utf-8', articleHtml);
  if (p === pages.blog) return send(200, 'text/html', blogHtml);
  if (p === pages.spam) return send(200, 'text/html', '<html><body><p>Pins</p></body></html>');
  if (p === pages.spa) return send(200, 'text/html', spaHtml);
  if (p.startsWith('/wiki/')) return send(200, 'text/html', '<html><body><main><p>The second law of thermodynamics establishes the concept of entropy as a physical property of a thermodynamic system.</p>' + '<p>More history of thermodynamics and entropy here for length. </p>'.repeat(6) + '</main></body></html>');
  // files
  if (p === '/files/thermo.pdf') return send(200, 'application/octet-stream', THERMO, { 'Content-Disposition': 'attachment; filename="unit3-notes.pdf"' });
  if (p === '/files/wrong.pdf') return send(200, 'application/pdf', PHOTO);
  if (p === '/files/fake.pdf') return send(200, 'text/html; charset=utf-8', '<!DOCTYPE html><html><head><title>Session expired</title></head><body><h1>Please sign in again</h1><p>Your session has expired. Sign in to continue.</p></body></html>');
  if (p === '/files/err.pdf') return send(404, 'text/html', '<html><head><title>404 Not Found</title></head><body>Not Found</body></html>');
  if (p === '/files/tiny.pdf') return send(200, 'application/pdf', '%PDF-1.4\n');
  if (p === '/files/abs/42') return send(200, 'text/html', `<html><head><title>[42] Rainfall paper</title></head><body><a href="/help">Help</a> <a class="download-pdf" href="/files/pdf/42v2">View PDF</a> <a href="/files/abs/42/html">HTML (experimental)</a></body></html>`);
  if (p === '/files/pdf/42v2') return send(200, 'application/pdf', CHROME);
  if (p === '/files/landing') return send(200, 'text/html', `<html><head><title>Course materials</title></head><body><a href="/about">About us</a> <a href="/files/thermo.pdf">Download Thermodynamics Lecture Notes (PDF)</a> <a href="/files/wrong.pdf">Biology PDF</a></body></html>`);
  if (p === '/files/gated.pdf') {
    if (/(^|;\s*)ok=1/.test(req.headers.cookie || '')) return send(200, 'application/pdf', THERMO);
    return send(200, 'text/html', '<!doctype html><html><head><title>Checking your browser</title></head><body>Checking your browser…<script>document.cookie="ok=1; path=/";</script></body></html>');
  }
  if (p === '/files/pic.png') return send(200, 'image/png', PNG);
  if (p === '/files/notes.docx') return send(200, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', DOCX);
  send(404, 'text/plain', 'nope');
}
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a30000000049454e44ae426082', 'hex');
let DOCX;

(async () => {
  const JSZip = require('jszip');
  const z = new JSZip();
  z.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  z.file('docProps/core.xml', '<cp:coreProperties xmlns:cp="x" xmlns:dc="y"><dc:title>Physics Practical Record</dc:title></cp:coreProperties>');
  z.file('word/document.xml', '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Physics Practical Record</w:t></w:r></w:p><w:p><w:r><w:t>Experiment 1: Ohm\'s law, resistance of a wire.</w:t></w:r></w:p></w:body></w:document>');
  DOCX = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });

  const srv = http.createServer(handler); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${srv.address().port}`;
  const EP = { ddg_html: L('/e/ddg_html?q='), ddg_lite: L('/e/ddg_lite?q='), bing: L('/e/bing?q='), brave: L('/e/brave?q='), mojeek: L('/e/mojeek?q='), wikipedia: L('/e/wiki?srsearch=') };
  const now = new Date('2026-12-14T00:00:00Z');

  // ----- query planning -----
  const plan = search.planQueries('What is the latest JEE Main 2027 exam date announced by the National Testing Agency?', { now });
  assert(plan.length >= 3 && plan.length <= 5, `plans 3-5 queries (${plan.length}): ${plan.join(' | ')}`);
  assert(plan.some(q => /"National Testing Agency"/.test(q)), 'quotes a proper-noun run');
  assert(plan.some(q => /official/.test(q)), 'adds an official-sources query');
  const plan2 = search.planQueries('nvidia driver release notes', { recent: true, sites: ['nvidia.com'], now });
  assert(plan2.some(q => /^site:nvidia\.com /.test(q)) && plan2.some(q => /2026/.test(q)), 'site: and year terms for recent questions');
  const own = search.planQueries('x', { queries: ['a "b"', 'site:gov.in c', 'a "b"', 'd -e'] });
  assert(own.length === 3 && own[1] === 'site:gov.in c', "the model's own plan is used as given (deduped)");

  // ----- parsers -----
  const pd = search.PARSERS.ddg_html(ddgHtml());
  assert(pd.length === 3 && pd[0].url === L(pages.official) && /entropy/.test(pd[0].snippet) && pd[0].date && pd[0].date.toISOString().startsWith('2026-03-03'), 'DuckDuckGo HTML: decodes uddg links, snippet and date');
  const pl = search.PARSERS.ddg_lite(ddgLite());
  assert(pl.length === 2 && pl[1].url === L(pages.spa) && /calculator/.test(pl[1].snippet), 'DuckDuckGo lite parsed');
  const pb = search.PARSERS.bing(bing());
  assert(pb.length === 3 && pb[0].url === L(pages.official) && /never decreases/.test(pb[0].snippet), 'Bing: decodes ck/a base64 links');
  const pv = search.PARSERS.brave(brave());
  assert(pv.length === 2 && pv[0].url === L(pages.blog) && pv[0].title === 'Entropy explained simply', 'Brave parsed');
  const pm = search.PARSERS.mojeek(mojeek());
  assert(pm.length === 1 && pm[0].title === 'Second law of thermodynamics', 'Mojeek parsed');
  const g = search.genericParse('<a href="https://ex.org/a">Settings</a><a href="https://ex.org/long-article">A long enough article title here</a>', 'engine.com');
  assert(g.length === 1 && g[0].url === 'https://ex.org/long-article', 'generic fallback parser keeps titled outbound links');

  // ----- quick multi-engine search -----
  const qs = await search.search('second law of thermodynamics entropy', { endpoints: { ...EP, brave: L('/e/blocked?q=') }, now });
  assert(qs.results[0].url.startsWith(L(pages.official)) && qs.results[0].engines.size >= 4, `merge: the page every engine found ranks first (${qs.results[0].engines.size} engines)`);
  assert(qs.results.filter(r => search.normUrl(r.url) === search.normUrl(L(pages.official))).length === 1, 'dedupe: utm/www/trailing variants merge into one result');
  assert(qs.runs.find(r => r.engine === 'brave').blocked, 'a blocked engine is reported, not fatal');
  const spamRank = qs.results.findIndex(r => r.url.includes('pinterest')); const blogRank = qs.results.findIndex(r => r.url.includes('/blog/'));
  assert(spamRank === -1 || spamRank > blogRank, 'low-authority hosts rank below agreeing sources');
  const fmt = search.formatSearch(qs);
  assert(/found by \d engines/.test(fmt) && /brave blocked/.test(fmt), 'web_search output lists agreement and engine status');
  const ch = await search.search('entropy', { endpoints: { ...EP, ddg_html: L('/e/changed?q=').replace('127.0.0.1', 'localhost'), ddg_lite: L('/e/blocked?q='), bing: L('/e/blocked?q='), brave: L('/e/blocked?q='), mojeek: L('/e/blocked?q=') }, now });
  assert(ch.results.length === 1 && ch.results[0].url === L(pages.blog), 'changed engine markup still yields results via the generic parser');

  const kq = await search.search('entropy second law', { keys: { braveSearchKey: 'bk', tavilyKey: 'tk', serperKey: 'sk' }, endpoints: { ...EP, brave_api: L('/k/brave?q='), tavily: L('/k/tavily'), serper: L('/k/serper') }, now });
  assert(['brave_api', 'tavily', 'serper'].every(e => kq.runs.find(r => r.engine === e && r.count === 1 && !r.blocked)), 'keyed providers (Brave API, Tavily, Serper) used when keys are saved');
  const nk = await search.search('entropy second law', { endpoints: EP, now });
  assert(!nk.runs.some(r => /brave_api|tavily|serper/.test(r.engine)), 'no keyed providers without keys');

  // ----- authority / recency ranking (unit) -----
  const runs = [{ engine: 'a', results: [{ url: 'https://randomblog.net/x', title: 'python 3.13 notes', snippet: '' }, { url: 'https://docs.python.org/3/whatsnew/3.13.html', title: "What's New In Python 3.13", snippet: '' }] }, { engine: 'b', results: [{ url: 'https://randomblog.net/x', title: 'python 3.13', snippet: '' }, { url: 'https://python.org/downloads/release/python-3130', title: 'Python 3.13.0', snippet: '' }] }];
  const rk = search.mergeRank(runs, { question: 'python 3.13 release', now });
  assert(rk[0].host === 'docs.python.org' && rk.findIndex(r => r.host === 'python.org') >= 0, 'official docs of the subject outrank a blog both engines agree on');
  const rr = search.mergeRank([{ engine: 'a', results: [{ url: 'https://n.com/old', title: 'GPU prices', snippet: 'Jan 2, 2023 — prices' }, { url: 'https://n.com/new', title: 'GPU prices', snippet: 'Dec 10, 2026 — prices' }] }], { question: 'gpu prices', recent: true, now });
  assert(rr[0].url.endsWith('/new'), 'recent=true favours newer pages');

  // ----- page reading -----
  const rd = search.readable(articleHtml);
  assert(rd.title.startsWith('Second law') && rd.date.toISOString().startsWith('2026-03-03') && !/Subscribe|Cookie|t-shirts|tracking/.test(rd.text), 'readable: title, date, nav/footer/sidebar/script stripped');
  const ps = search.passages(rd.text, search.terms('second law thermodynamics entropy isolated system'));
  assert(ps.length >= 1 && /never decrease/.test(ps[0]) && !ps.some(x => /parking|cafeteria/.test(x)), 'passages: keeps relevant paragraphs, drops unrelated ones');
  assert(search.needsBrowser(200, spaHtml, '') && !search.needsBrowser(200, articleHtml, rd.text), 'needs_browser detected for an app shell, not for an article');

  // ----- deep research (budget + passages + needs_browser + discipline note) -----
  slowHits = 0;
  const t0 = Date.now();
  const R = await search.research('Does the entropy of an isolated system ever decrease? second law of thermodynamics', { endpoints: { ...EP, mojeek: L('/e/slow?q=') }, budgetMs: 8000, now, pdfText: download.pdfText, queries: ['second law of thermodynamics entropy isolated system', '"second law" entropy site:127.0.0.1', 'entropy never decreases official'] });
  const took = Date.now() - t0;
  assert(took < 9500, `research respects its time budget with a hanging engine (${took} ms)`);
  assert(R.queries.length === 3, 'research uses the given query plan');
  assert(/\[1\] Second law of thermodynamics[^\n]*Physics Agency|\[1\][^\n]*127\.0\.0\.1/.test(R.text) && /never decrease/.test(R.text), 'research returns the official page first with the answering passage');
  assert(/2026-03-03/.test(R.text), 'research shows page dates');
  assert(/needs_browser: \[[^\]]*\/app\/entropy/.test(R.text), 'research flags JS-only pages as needs_browser');
  assert(/not found \/ unverified/.test(R.text) && /false only when a source above contradicts/.test(R.text), 'answer discipline note included');
  assert(R.text.length <= 7600, `research output stays small (${R.text.length} chars)`);
  assert(/Engines: [^\n]*mojeek/.test(R.text) || /Engines:/.test(R.text), 'engine summary line present');
  console.log('\n--- research sample ---\n' + R.text.slice(0, 1400) + '\n---\n');
  const none = await search.research('anything', { endpoints: { ddg_html: L('/e/blocked?q='), ddg_lite: L('/e/blocked?q='), bing: L('/e/blocked?q='), brave: L('/e/blocked?q='), mojeek: L('/e/blocked?q='), wikipedia: L('/e/blocked?q=') }, budgetMs: 5000, now });
  assert(/No results from any engine/.test(none.text) && !/false/i.test(none.text.replace(/never "false"/, '')), 'all engines blocked: says so plainly');

  // ----- verified downloads -----
  assert(download.sniff(THERMO) === 'pdf' && download.sniff(PNG) === 'png' && download.sniff(DOCX) === 'docx' && download.sniff(Buffer.from('<!DOCTYPE html><html>')) === 'html' && download.sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])) === 'jpg', 'magic bytes: pdf, png, docx, html, jpg');
  const js = download.pdfTextJS(THERMO);
  assert(js.title === 'Thermodynamics Lecture Notes' && /entropy of an isolated/.test(js.text) && js.pages === 2, 'JS PDF reader: title, page-1 text, page count (no pdftotext needed)');
  assert(download.fuzzyMatch('Thermodynamics lecture notes (Unit 3)', js.text).score >= 0.75 && download.fuzzyMatch('Photosynthesis chapter', js.text).score < 0.5, 'fuzzy title match');

  const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-dl-'));
  let r = await download.downloadVerified({ url: L('/files/thermo.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl });
  assert(r.ok && r.verdict === 'verified' && /^VERIFIED/.test(r.text) && fs.existsSync(r.path) && path.basename(r.path) === 'unit3-notes.pdf', 'real PDF (served as octet-stream) is VERIFIED and saved with its name');
  r = await download.downloadVerified({ url: L('/files/fake.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl });
  assert(!r.ok && r.verdict === 'html_instead' && /NOT VERIFIED/.test(r.text) && /Session expired/.test(r.text) && !/server error/i.test(r.text.split('Tell the user')[0]), 'HTML instead of PDF: not verified, says what page came back');
  r = await download.downloadVerified({ url: L('/files/wrong.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl });
  assert(!r.ok && r.verdict === 'mismatch' && /Photosynthesis/.test(r.text), 'wrong-title PDF: mismatch, names the title it found');
  r = await download.downloadVerified({ url: L('/files/err.pdf'), expect: 'x', folder: dl });
  assert(!r.ok && /HTTP 404/.test(r.text) && /404 Not Found/.test(r.text), '404: reports the real status, no invented error');
  r = await download.downloadVerified({ url: L('/files/tiny.pdf'), folder: dl });
  assert(!r.ok && r.verdict === 'too_small', 'a 9-byte "PDF" is rejected as too small');
  r = await download.downloadVerified({ url: L('/files/landing'), expect: 'Thermodynamics Lecture Notes', type: 'pdf', folder: dl });
  assert(r.ok && r.verdict === 'verified' && /link on the page/.test(r.text), 'landing page: follows the matching PDF link one hop and verifies it');
  r = await download.downloadVerified({ url: L('/files/abs/42'), expect: 'Quarterly Rainfall Analysis for Karnataka', type: 'pdf', folder: dl });
  assert(r.ok && r.verdict === 'verified' && /View PDF/.test(r.text), 'abstract page: follows an extension-less "View PDF" link and verifies it');
  const cj = download.pdfTextJS(CHROME);
  assert(/Rainfall in Bengaluru rose 12% in 2026 compared/.test(cj.text) && cj.title === 'Rainfall Report', 'JS PDF reader: Chromium CID fonts via ToUnicode, no split words');
  r = await download.downloadVerified({ url: L('/files/notes.docx'), expect: 'Physics practical record', folder: dl });
  assert(r.ok && r.verdict === 'verified' && r.path.endsWith('.docx'), 'DOCX verified by zip entries and its text');
  r = await download.downloadVerified({ url: L('/files/pic.png'), type: 'image', folder: dl });
  assert(r.ok && r.kind === 'png' && /SAVED \(file type verified\)/.test(r.text), 'image: type verified, content honestly not checked');
  r = await download.downloadVerified({ url: L('/files/thermo.pdf'), type: 'docx', folder: dl });
  assert(!r.ok && r.verdict === 'wrong_type', 'wrong type (asked docx, got pdf) rejected');

  // JS fallback path with pdftotext switched off
  process.env.ORBIT_NO_PDFTOTEXT = '1'; download._reset();
  r = await download.downloadVerified({ url: L('/files/wrong.pdf'), expect: 'Photosynthesis in Green Plants', folder: dl });
  assert(r.ok && r.verdict === 'verified', 'verification works without pdftotext (JS reader)');
  delete process.env.ORBIT_NO_PDFTOTEXT; download._reset();

  // ----- browser retry (real headless Chromium when available) -----
  const exe = process.env.ORBIT_BROWSER_PATH || (() => { try { const d = path.join(os.homedir(), '.cache', 'ms-playwright'); for (const v of fs.readdirSync(d).filter(x => /chromium_headless_shell|chromium-/.test(x))) for (const sub of fs.readdirSync(path.join(d, v))) for (const n of ['chrome-headless-shell', 'chrome']) { const f = path.join(d, v, sub, n); if (fs.existsSync(f)) return f; } } catch {} return ''; })();
  r = await download.downloadVerified({ url: L('/files/gated.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl });
  assert(!r.ok && r.verdict === 'html_instead', 'gated file without a browser: honest failure');
  if (exe) {
    process.env.ORBIT_HEADLESS = '1'; process.env.ORBIT_BROWSER_PATH = exe;
    const { Browser } = require('../src/browser');
    const store = { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-br-')), getSettings: () => ({ browserChannel: 'chromium' }) };
    const br = new Browser(store);
    r = await download.downloadVerified({ url: L('/files/gated.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl, browser: br });
    assert(r.ok && r.verdict === 'verified' && /browser/.test(r.text), 'HTML on plain download → retried in the browser (cookies set by its JS) → VERIFIED');
    r = await download.downloadVerified({ url: L('/files/fake.pdf'), expect: 'Thermodynamics Lecture Notes', folder: dl, browser: br });
    assert(!r.ok && /NOT VERIFIED/.test(r.text) && r.attempts.length >= 2, 'browser retry that still gets a page stays NOT VERIFIED');
    await br.close();
  } else console.log('skip  browser retry (no Chromium found; set ORBIT_BROWSER_PATH)');

  // ----- through the agent tools -----
  process.env.ORBIT_SEARCH_ENDPOINTS = JSON.stringify(EP);
  const { buildTools, TOOL_SCHEMAS } = require('../src/tools');
  const names = TOOL_SCHEMAS.map(t => t.function.name);
  assert(names.includes('research') && names.includes('download_file') && names.includes('web_search'), 'schemas: web_search, research, download_file');
  const store = { dir: dl, workDir: dl, getSettings: () => ({}) };
  const T = buildTools({ store, emit() {}, requestApproval: async () => true }, { id: 'main' });
  const ws = await T.web_search({ query: 'second law of thermodynamics' });
  assert(/^1\. Second law/.test(ws) && /engines:/.test(ws), 'web_search tool: merged multi-engine results');
  const rs = await T.research({ question: 'second law of thermodynamics entropy', queries: ['second law entropy isolated system'] });
  assert(/never decrease/.test(rs) && /\[1\]/.test(rs), 'research tool returns passages with citations');
  const df = await T.download_file({ url: L('/files/thermo.pdf'), expected_title: 'Thermodynamics Lecture Notes', folder: path.join(dl, 'tool') });
  assert(/^VERIFIED: /.test(df) && fs.existsSync(path.join(dl, 'tool', 'unit3-notes.pdf')), 'download_file tool saves and verifies');

  assert(outside.length === 0, `no request left the machine (${outside.length})`);
  srv.close();
  if (fails) { console.error(`\n${fails} FAILED`); process.exit(1); }
  console.log('\nPASS v140-B-test'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
