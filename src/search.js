// Orbit — Search v2. Plans sharp queries, asks several keyless search engines at once (plus
// Wikipedia, and Brave/Tavily/Serper when the user saved a key), merges and ranks the results by
// agreement, source authority and recency, then reads the top pages over plain HTTP and returns
// only the passages that bear on the question, with their URLs and dates.
// Pages that only render with JavaScript are flagged as needs_browser instead of guessed at.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' };

// Engine endpoints. Tests (and power users) can point them elsewhere with ORBIT_SEARCH_ENDPOINTS
// (a JSON object with the same keys) or the endpoints option.
const DEFAULT_ENDPOINTS = {
  ddg_html: 'https://html.duckduckgo.com/html/?q=',
  ddg_lite: 'https://lite.duckduckgo.com/lite/?q=',
  bing: 'https://www.bing.com/search?setlang=en&q=',
  brave: 'https://search.brave.com/search?source=web&q=',
  mojeek: 'https://www.mojeek.com/search?q=',
  wikipedia: 'https://en.wikipedia.org/w/api.php?action=query&list=search&srlimit=3&format=json&srprop=snippet%7Ctimestamp&srsearch=',
  brave_api: 'https://api.search.brave.com/res/v1/web/search?count=10&q=',
  tavily: 'https://api.tavily.com/search',
  serper: 'https://google.serper.dev/search',
};
function endpoints(over) {
  let env = {};
  try { if (process.env.ORBIT_SEARCH_ENDPOINTS) env = JSON.parse(process.env.ORBIT_SEARCH_ENDPOINTS); } catch {}
  return { ...DEFAULT_ENDPOINTS, ...env, ...(over || {}) };
}
const HTML_ENGINES = ['ddg_html', 'ddg_lite', 'bing', 'brave', 'mojeek'];

// ---------- small helpers ----------
const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', middot: '·', copy: '©' };
function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
    return ENT[e.toLowerCase()] ?? m;
  });
}
// A tag, with quoted attribute values that may themselves contain '>'.
const TAG = /<(?:"[^"]*"|'[^']*'|[^'">])*>/g;
const stripTags = (s) => decodeEntities(String(s || '').replace(TAG, ' ')).replace(/\s+/g, ' ').trim();
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

function normUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|ref_src|mc_|igshid|si$)/i.test(k)) x.searchParams.delete(k);
    let s = x.protocol.replace('http:', 'https:') + '//' + x.hostname.replace(/^www\./, '').toLowerCase() + x.pathname.replace(/\/+$/, '') + (x.search || '');
    return s;
  } catch { return String(u || ''); }
}

const STOP = new Set('a an the and or of to in on for with by at from as is are was were be been being it its this that these those what which who whom whose when where why how do does did can could should would will shall may might must i me my we our you your he she they them their his her about into over under than then there here please find search look up tell show give me get latest new current today recent vs versus between also any some all not no yes just more most'.split(' '));
function terms(text) {
  const out = []; const seen = new Set();
  for (const t of String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}.+#-]+/u)) {
    const w = t.replace(/^[.\-+]+|[.\-]+$/g, '');
    if (!w || STOP.has(w) || (w.length < 2 && !/\d/.test(w)) || seen.has(w)) continue;
    seen.add(w); out.push(w);
  }
  return out;
}

// Dates: ISO, "Dec 3, 2026", "3 December 2026", "2026/12/03" in text or URLs.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
function findDate(text) {
  const s = String(text || '');
  let m = s.match(/\b(20\d{2}|19\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(20\d{2}|19\d{2})\b/i);
  if (m) return new Date(Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2]));
  m = s.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+(20\d{2}|19\d{2})\b/i);
  if (m) return new Date(Date.UTC(+m[3], MONTHS[m[2].toLowerCase()], +m[1]));
  m = s.match(/\/(20\d{2})\/(0[1-9]|1[0-2])\//);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, 1));
  return null;
}
const ymd = (d) => (d && !isNaN(d) ? d.toISOString().slice(0, 10) : '');

// fetch with a hard timeout and a byte cap (pages can be huge; we never need more than a few MB).
async function getText(url, { timeoutMs = 8000, maxBytes = 3_000_000, headers = {}, method = 'GET', body, fetchImpl = fetch } = {}) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method, body, headers: { ...HEADERS, ...headers }, redirect: 'follow', signal: ac.signal });
    const type = r.headers.get('content-type') || '';
    let buf;
    if (r.body && r.body.getReader) {
      const reader = r.body.getReader(); const parts = []; let n = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); n += value.length; if (n >= maxBytes) { try { await reader.cancel(); } catch {} break; } }
      buf = Buffer.concat(parts);
    } else buf = Buffer.from(await r.arrayBuffer()).subarray(0, maxBytes);
    return { status: r.status, ok: r.ok, type, url: r.url || url, buf, text: /pdf|octet-stream/i.test(type) ? '' : buf.toString('utf8') };
  } finally { clearTimeout(timer); }
}

// Run async jobs with at most `limit` at once.
async function pool(items, limit, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: e }; } } }));
  return out;
}

// ---------- query planning ----------
// The model should pass its own plan (queries). Without one, build 3-5 sharp variants from the question.
function planQueries(question, { queries, recent, sites, now = new Date() } = {}) {
  const q = String(question || '').replace(/\s+/g, ' ').trim();
  const list = [];
  const add = (s) => { s = String(s || '').replace(/\s+/g, ' ').trim(); if (s && !list.some(x => x.toLowerCase() === s.toLowerCase())) list.push(s); };
  if (Array.isArray(queries) && queries.length) { queries.slice(0, 5).forEach(add); return list; }
  const base = q.replace(/^(please\s+)?(can you\s+)?(find|search( for)?|look up|tell me|what is|what are|who is|who are)\s+/i, '').replace(/[?!.]+$/, '');
  const kw = terms(base).join(' ');
  const year = now.getFullYear();
  const wantsRecent = recent || /\b(latest|newest|current|recent|today|this (week|month|year)|now|upcoming|20\d{2})\b/i.test(q);
  // Keywords first (they go to every engine); the natural question second (some engines like it).
  if (kw && kw.split(' ').length >= 2) add(kw);
  add(base);
  // A proper-noun run ("Indian Space Research Organisation") is worth quoting so engines keep it whole.
  const proper = (q.match(/\b([A-Z][\w.+-]*(?:\s+(?:of|the|and|for|de)?\s*[A-Z0-9][\w.+-]*)+)/g) || []).sort((a, b) => b.length - a.length)[0];
  if (proper && proper.split(/\s+/).length >= 2 && !/"/.test(base)) add(`"${proper}" ${terms(base.replace(proper, '')).slice(0, 4).join(' ')}`);
  for (const s of (Array.isArray(sites) ? sites : sites ? [sites] : []).slice(0, 2)) add(`site:${String(s).replace(/^https?:\/\//, '').replace(/\/.*$/, '')} ${kw || base}`);
  add(`${kw || base} official`);
  if (wantsRecent && !new RegExp(`\\b${year}\\b`).test(q)) add(`${kw || base} ${year}`);
  return list.slice(0, 5);
}

// ---------- result parsers (one per engine) ----------
function cleanHref(href, engineHost) {
  let u = decodeEntities(href || '').trim();
  if (u.startsWith('//')) u = 'https:' + u;
  const dd = u.match(/[?&]uddg=([^&]+)/); if (dd) u = decodeURIComponent(dd[1]);
  const bing = u.match(/bing\.com\/ck\/a\?.*?[?&]u=a1([^&]+)/);
  if (bing) { try { u = Buffer.from(bing[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch {} }
  if (!/^https?:\/\//i.test(u)) return '';
  if (engineHost && hostOf(u) === engineHost) return '';
  return u;
}
const PARSERS = {
  ddg_html(html) {
    const out = []; const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="result__a"|$)/g; let m;
    while ((m = re.exec(html))) { const sn = (m[3].match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/) || [])[1]; out.push({ url: cleanHref(m[1]), title: stripTags(m[2]), snippet: stripTags(sn), date: findDate(stripTags(m[3])) }); }
    return out;
  },
  ddg_lite(html) {
    const links = [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>|<a[^>]*class=['"]result-link['"][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g)];
    const snips = [...html.matchAll(/<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g)].map(x => stripTags(x[1]));
    return links.map((m, i) => ({ url: cleanHref(m[1] || m[3]), title: stripTags(m[2] || m[4]), snippet: snips[i] || '', date: findDate(snips[i]) }));
  },
  bing(html) {
    return html.split(/<li[^>]+class="b_algo[^"]*"/).slice(1).map(b => {
      const a = b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/); if (!a) return null;
      const sn = (b.match(/<p[^>]*>([\s\S]*?)<\/p>/) || b.match(/class="b_caption"[^>]*>([\s\S]*?)<\/div>/) || [])[1];
      return { url: cleanHref(a[1], 'bing.com'), title: stripTags(a[2]), snippet: stripTags(sn), date: findDate(stripTags(sn)) };
    }).filter(Boolean);
  },
  brave(html) {
    return html.split(/<div[^>]+class="[^"]*\bsnippet\b[^"]*"[^>]*data-type="web"|<div[^>]+data-type="web"[^>]*class="[^"]*\bsnippet\b[^"]*"/).slice(1).map(b => {
      const a = b.match(/<a[^>]+href="(https?:\/\/[^"]+)"/); if (!a) return null;
      const t = b.match(/class="[^"]*\b(?:snippet-title|title)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|a)>/);
      const d = b.match(/class="[^"]*\b(?:snippet-description|description|snippet-content)\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p)>/);
      return { url: cleanHref(a[1], 'search.brave.com'), title: stripTags(t && t[1]), snippet: stripTags(d && d[1]), date: findDate(stripTags(d && d[1])) };
    }).filter(Boolean);
  },
  mojeek(html) {
    return html.split(/<li\b/).slice(1).map(b => {
      const a = b.match(/<a[^>]+class="title"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) || b.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/); if (!a) return null;
      const sn = (b.match(/<p[^>]+class="s"[^>]*>([\s\S]*?)<\/p>/) || [])[1];
      return { url: cleanHref(a[1], 'mojeek.com'), title: stripTags(a[2]), snippet: stripTags(sn), date: findDate(stripTags(b)) };
    }).filter(Boolean);
  },
};
// When an engine changes its markup, take outbound links with real titles rather than nothing.
function genericParse(html, engineHost) {
  const out = []; const seen = new Set();
  for (const m of html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = cleanHref(m[1], engineHost); const title = stripTags(m[2]);
    if (!url || title.length < 15 || seen.has(normUrl(url)) || /duckduckgo|bing\.com|microsoft\.com\/.*privacy|brave\.com|mojeek/.test(hostOf(url))) continue;
    seen.add(normUrl(url)); out.push({ url, title, snippet: '', date: null });
    if (out.length >= 10) break;
  }
  return out;
}

// ---------- engines ----------
async function runEngine(engine, query, { ep, keys = {}, timeoutMs = 7000, recent, fetchImpl } = {}) {
  const t0 = Date.now();
  try {
    if (engine === 'wikipedia') {
      const r = await getText(ep.wikipedia + encodeURIComponent(query), { timeoutMs, headers: { Accept: 'application/json', 'User-Agent': 'Orbit/0.14 (+https://github.com/AstralVortex1610/OpenOrbit)' }, fetchImpl });
      const j = JSON.parse(r.text); const base = new URL(ep.wikipedia).origin;
      return { engine, ms: Date.now() - t0, results: ((j.query && j.query.search) || []).map(x => ({ url: `${base}/wiki/${encodeURIComponent(String(x.title).replace(/ /g, '_'))}`, title: x.title, snippet: stripTags(x.snippet), date: x.timestamp ? new Date(x.timestamp) : null })) };
    }
    if (engine === 'brave_api') {
      const r = await getText(ep.brave_api + encodeURIComponent(query) + (recent ? '&freshness=pm' : ''), { timeoutMs, headers: { Accept: 'application/json', 'X-Subscription-Token': keys.braveSearchKey }, fetchImpl });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = JSON.parse(r.text);
      return { engine, ms: Date.now() - t0, results: ((j.web && j.web.results) || []).map(x => ({ url: x.url, title: stripTags(x.title), snippet: stripTags(x.description), date: x.page_age ? new Date(x.page_age) : findDate(x.age) })) };
    }
    if (engine === 'tavily') {
      const r = await getText(ep.tavily, { method: 'POST', timeoutMs, headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${keys.tavilyKey}` }, body: JSON.stringify({ query, max_results: 8, search_depth: 'basic', ...(recent ? { time_range: 'month' } : {}) }), fetchImpl });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = JSON.parse(r.text);
      return { engine, ms: Date.now() - t0, results: (j.results || []).map(x => ({ url: x.url, title: stripTags(x.title), snippet: stripTags(x.content).slice(0, 400), date: x.published_date ? new Date(x.published_date) : null })) };
    }
    if (engine === 'serper') {
      const r = await getText(ep.serper, { method: 'POST', timeoutMs, headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-API-KEY': keys.serperKey }, body: JSON.stringify({ q: query, num: 10, ...(recent ? { tbs: 'qdr:m' } : {}) }), fetchImpl });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = JSON.parse(r.text);
      return { engine, ms: Date.now() - t0, results: (j.organic || []).map(x => ({ url: x.link, title: stripTags(x.title), snippet: stripTags(x.snippet), date: findDate(x.date) })) };
    }
    const r = await getText(ep[engine] + encodeURIComponent(query), { timeoutMs, fetchImpl });
    if (r.status === 202 || r.status === 403 || r.status === 429 || /captcha|unusual traffic|are you a robot|anomaly-modal/i.test(r.text.slice(0, 20000)) && !/result/i.test(r.text.slice(0, 20000))) return { engine, ms: Date.now() - t0, results: [], blocked: `blocked (HTTP ${r.status})` };
    if (!r.ok) return { engine, ms: Date.now() - t0, results: [], blocked: `HTTP ${r.status}` };
    let results = PARSERS[engine](r.text).filter(x => x.url);
    if (!results.length) results = genericParse(r.text, hostOf(r.url));
    return { engine, ms: Date.now() - t0, results: results.slice(0, 12) };
  } catch (e) {
    return { engine, ms: Date.now() - t0, results: [], blocked: e.name === 'AbortError' ? 'timed out' : String(e.message || e).slice(0, 80) };
  }
}

// ---------- ranking ----------
const HIGH = /(\.gov|\.gov\.[a-z]{2}|\.nic\.in|\.edu|\.ac\.[a-z]{2}|\.edu\.[a-z]{2}|\.int)$|^(wikipedia\.org|[a-z]{2,3}\.wikipedia\.org|who\.int|arxiv\.org|nature\.com|science\.org|nih\.gov|ncbi\.nlm\.nih\.gov|reuters\.com|apnews\.com|bbc\.(com|co\.uk)|github\.com|developer\.mozilla\.org|docs\.python\.org|ietf\.org|w3\.org|iso\.org|europa\.eu|un\.org|worldbank\.org|imf\.org|rbi\.org\.in|sebi\.gov\.in)$/;
const LOW = /^(pinterest\.[a-z.]+|in\.pinterest\.com|quora\.com|facebook\.com|instagram\.com|tiktok\.com|scribd\.com|slideshare\.net|answers\.com|brainly\.[a-z.]+|chegg\.com|coursehero\.com|x\.com|twitter\.com)$/;
function authority(host, qTerms) {
  let a = 0;
  if (HIGH.test(host)) a += 0.8;
  if (LOW.test(host)) a -= 0.5;
  if (/^(docs|developer|developers|support|help|learn)\./.test(host)) a += 0.25;
  // The site of the thing asked about ("python 3.13" → python.org) counts as official.
  const label = host.split('.').slice(-2, -1)[0] || '';
  if (label.length >= 3 && qTerms.some(t => t.replace(/[^a-z0-9]/g, '') === label)) a += 0.6;
  return a;
}
function mergeRank(engineRuns, { question = '', queries = [], recent = false, now = new Date() } = {}) {
  const qTerms = terms([question, ...queries].join(' '));
  const map = new Map();
  for (const run of engineRuns) {
    (run.results || []).forEach((r, rank) => {
      if (!r || !r.url) return;
      const key = normUrl(r.url);
      let e = map.get(key);
      if (!e) { e = { url: r.url, key, host: hostOf(r.url), title: r.title || '', snippet: r.snippet || '', date: r.date || null, engines: new Set(), rrf: 0, hits: 0 }; map.set(key, e); }
      e.engines.add(run.engine); e.hits++; e.rrf += 1 / (6 + rank);
      if ((r.title || '').length > e.title.length && e.title.length < 10) e.title = r.title;
      if ((r.snippet || '').length > e.snippet.length) e.snippet = r.snippet;
      if (!e.date && r.date) e.date = r.date;
    });
  }
  const out = [...map.values()];
  for (const e of out) {
    if (!e.date) e.date = findDate(e.url) || findDate(e.snippet);
    const hay = (e.title + ' ' + e.snippet + ' ' + decodeURIComponent(e.url).replace(/[-_/]+/g, ' ')).toLowerCase();
    const cover = qTerms.length ? qTerms.filter(t => hay.includes(t)).length / qTerms.length : 0;
    let rec = 0;
    if (e.date && !isNaN(e.date)) {
      const ageDays = (now - e.date) / 864e5;
      if (ageDays > -2) rec = recent ? Math.max(0, 0.6 - ageDays / 365 * 0.6) : (ageDays < 365 ? 0.1 : 0);
    }
    e.authority = authority(e.host, qTerms);
    e.score = e.rrf * 4 + (e.engines.size - 1) * 0.3 + e.authority + cover * 1.2 + rec;
  }
  out.sort((a, b) => b.score - a.score);
  // Keep the list varied: at most two results per site near the top.
  const perHost = {}; const top = []; const rest = [];
  for (const e of out) { perHost[e.host] = (perHost[e.host] || 0) + 1; (perHost[e.host] <= 2 ? top : rest).push(e); }
  return [...top, ...rest];
}

// ---------- page reading ----------
function readable(html) {
  const meta = (re) => { const m = html.match(re); return m ? decodeEntities(m[1]).trim() : ''; };
  const title = meta(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || meta(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const dateStr = meta(/<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|article:modified_time|og:updated_time|datePublished|dateModified|date|pubdate|publish-date|dc\.date|DC\.date\.issued)["'][^>]+content=["']([^"']+)/i)
    || meta(/"date(?:Published|Modified)"\s*:\s*"([^"]+)"/) || meta(/<time[^>]+datetime=["']([^"']+)/i);
  let date = dateStr ? new Date(dateStr) : null; if (date && isNaN(date)) date = findDate(dateStr);
  const modStr = meta(/<meta[^>]+(?:property|name|itemprop)=["'](?:article:modified_time|og:updated_time|dateModified|last-modified)["'][^>]+content=["']([^"']+)/i) || meta(/"dateModified"\s*:\s*"([^"]+)"/);
  let updated = modStr ? new Date(modStr) : null; if (updated && isNaN(updated)) updated = null;
  let h = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|form|template|button|select|textarea)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(div|section|ul|ol|span)\b[^>]*(?:class|id|role)=["'][^"']*\b(nav|navbar|menu|footer|sidebar|cookie|consent|banner|share|social|comments?|related|advert|ads|promo|subscribe|newsletter|breadcrumbs?|navigation)\b[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const pick = (re) => { const m = h.match(re); return m ? m[1] : ''; };
  const cand = [pick(/<article\b[^>]*>([\s\S]*)<\/article>/i), pick(/<main\b[^>]*>([\s\S]*)<\/main>/i), pick(/<[a-z]+[^>]+role=["']main["'][^>]*>([\s\S]*)/i)];
  const toText = (x) => decodeEntities(x
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|li|h[1-6]|tr|section|blockquote|pre|table|dd|dt|figcaption)\b[^>]*>/gi, '\n\n')
    .replace(TAG, ' '))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  let text = '';
  for (const c of cand) { const t = c && toText(c); if (t && t.length > 300) { text = t; break; } }
  if (!text) text = toText(pick(/<body\b[^>]*>([\s\S]*)<\/body>/i) || h);
  return { title: stripTags(title), date: date && !isNaN(date) ? date : null, updated, text };
}

// Does this page only work with JavaScript (an app shell, a bot challenge)?
function needsBrowser(status, html, text) {
  const head = String(html || '').slice(0, 60000);
  if ((status === 403 || status === 503 || status === 429) && /cf-chl|challenge-platform|just a moment|captcha|attention required|access denied/i.test(head)) return 'bot check';
  if ((text || '').length >= 400) return '';
  if (/enable javascript|javascript is (required|disabled)|you need to enable javascript|requires javascript/i.test(head)) return 'needs JavaScript';
  if (/<div[^>]+id=["'](root|app|__next|__nuxt|svelte)["'][^>]*>\s*<\/div>/i.test(head)) return 'app shell';
  if ((head.match(/<script\b/gi) || []).length >= 5 && (text || '').length < 200) return 'script-rendered';
  return '';
}

// Split a page into passages and keep the ones that answer the question.
function passages(text, qTerms, { max = 3, maxLen = 520 } = {}) {
  // One passage per paragraph; a short line (a heading) rides along with the paragraph after it;
  // a long paragraph is cut into sentence windows.
  const paras = String(text || '').replace(/\f/g, '\n\n').split(/\n{2,}|\n(?=[-•*]\s|\d+[.)]\s)/).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length > 1);
  const chunks = []; let carry = '';
  for (const p of paras) {
    const t = carry ? carry + ' — ' + p : p; carry = '';
    if (t.length < 80 && !/[.!?:]$/.test(t)) { carry = t; continue; }
    if (t.length <= maxLen) { chunks.push(t); continue; }
    let cur = '';
    for (const s of t.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [t]) { if (cur && cur.length + s.length > maxLen) { chunks.push(cur.trim()); cur = ''; } cur += s; }
    if (cur.trim()) chunks.push(cur.trim());
  }
  if (carry) chunks.push(carry);
  const weight = (t) => (/\d/.test(t) ? 2 : t.length >= 7 ? 1.5 : 1);
  const scored = chunks.filter(c => c.length > 25).map((c, i) => {
    const low = c.toLowerCase(); let s = 0; let distinct = 0;
    for (const t of qTerms) { if (low.includes(t)) { s += weight(t); distinct++; } }
    if (distinct >= 2) s += distinct * 0.5;
    return { i, c, s, distinct };
  }).filter(x => x.distinct >= Math.min(2, qTerms.length));
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, max).sort((a, b) => a.i - b.i).map(x => x.c.length > maxLen ? x.c.slice(0, maxLen).replace(/\s+\S*$/, '') + '…' : x.c);
}

async function readPage(url, qTerms, { timeoutMs = 8000, fetchImpl, pdfText } = {}) {
  const t0 = Date.now();
  try {
    const r = await getText(url, { timeoutMs, maxBytes: 3_000_000, fetchImpl });
    if (/application\/pdf/i.test(r.type) || r.buf.subarray(0, 5).toString('latin1') === '%PDF-') {
      if (!pdfText) return { url, status: r.status, error: 'PDF (not read)' };
      const t = await pdfText(r.buf, { maxPages: 6 }).catch(() => '');
      return { url, status: r.status, title: '', date: null, kind: 'pdf', passages: passages(t, qTerms), chars: t.length, ms: Date.now() - t0 };
    }
    if (!/html|xml|text\/plain/i.test(r.type) && r.type) return { url, status: r.status, error: `not a web page (${r.type.split(';')[0]})` };
    const page = /text\/plain/i.test(r.type) ? { title: '', date: null, text: r.text } : readable(r.text);
    const nb = needsBrowser(r.status, r.text, page.text);
    if (nb) return { url, status: r.status, needsBrowser: nb, title: page.title };
    if (!r.ok) return { url, status: r.status, error: `HTTP ${r.status}`, title: page.title };
    return { url: r.url || url, status: r.status, title: page.title, date: page.date, updated: page.updated, passages: passages(page.text, qTerms), chars: page.text.length, ms: Date.now() - t0 };
  } catch (e) {
    return { url, error: e.name === 'AbortError' ? 'timed out' : String(e.message || e).slice(0, 100) };
  }
}

// ---------- public API ----------
function keyedEngines(keys = {}) { return [keys.braveSearchKey && 'brave_api', keys.tavilyKey && 'tavily', keys.serperKey && 'serper'].filter(Boolean); }

// Quick multi-engine search for one query: merged, ranked, no page reading.
async function search(query, { recent, site, keys = {}, endpoints: over, timeoutMs = 7000, limit = 10, fetchImpl, now } = {}) {
  const ep = endpoints(over);
  const q = site ? `site:${String(site).replace(/^https?:\/\//, '').replace(/\/.*$/, '')} ${query}` : String(query || '');
  const engines = [...keyedEngines(keys), ...HTML_ENGINES];
  const runs = await Promise.all(engines.map(e => runEngine(e, q, { ep, keys, timeoutMs, recent, fetchImpl })));
  const ranked = mergeRank(runs, { question: query, queries: [q], recent, now });
  return { query: q, runs: runs.map(r => ({ engine: r.engine, count: r.results.length, blocked: r.blocked || '' })), results: ranked.slice(0, limit) };
}

function formatSearch(res) {
  const eng = res.runs.map(r => `${r.engine} ${r.blocked ? r.blocked : r.count}`).join(', ');
  if (!res.results.length) return `No results for "${res.query}" (engines: ${eng}). Try different words, the research tool, or open a search page with browser_navigate.`;
  return res.results.map((e, i) => `${i + 1}. ${e.title || e.host}${e.date ? ` (${ymd(e.date)})` : ''}\n${e.url}\n${e.snippet}${e.engines.size > 1 ? `\n[found by ${e.engines.size} engines]` : ''}`).join('\n\n') + `\n\n(engines: ${eng})`;
}

// Deep research: plan → many engines → merge/rank → read top pages in parallel → relevant passages.
async function research(question, opts = {}) {
  const { keys = {}, endpoints: over, recent, sites, budgetMs = 24000, readTop = 5, maxChars = 7500, fetchImpl, pdfText, now = new Date() } = opts;
  const t0 = Date.now(); const deadline = t0 + budgetMs;
  const left = () => deadline - Date.now();
  const ep = endpoints(over);
  const queries = planQueries(question, { queries: opts.queries, recent, sites, now });
  // The first query goes to every engine; the rest spread over two engines each so no engine is hammered.
  const free = HTML_ENGINES; const keyed = keyedEngines(keys);
  // One request at a time per engine, a little apart: bursts get rate-limited (DuckDuckGo, Brave).
  const lanes = {};
  const serial = (e, fn) => { const run = (lanes[e] || Promise.resolve()).then(fn); lanes[e] = run.then(() => new Promise(r => setTimeout(r, 350)), () => {}); return run; };
  const jobs = [];
  queries.forEach((q, i) => {
    const es = i === 0 ? [...keyed, ...free, 'wikipedia'] : [...keyed.slice(0, 1), free[(2 * i) % free.length], free[(2 * i + 1) % free.length]];
    for (const e of es) jobs.push({ e, q });
  });
  // Keep whatever has come back when the time is up; a slow engine never holds up the answer.
  const searchMs = Math.min(9000, Math.max(3000, left() * 0.4)); const searchEnd = Date.now() + searchMs;
  const done = [];
  const sleep = (ms) => new Promise(res => { const t = setTimeout(res, Math.max(0, ms)); if (t.unref) t.unref(); });
  await Promise.race([
    pool(jobs, 12, (j) => serial(j.e, async () => {
      const ms = Math.min(7000, searchEnd - Date.now()); if (ms < 400) return;
      const r = await runEngine(j.e, j.q, { ep, keys, timeoutMs: ms, recent, fetchImpl }); done.push({ ...r, query: j.q });
    })),
    sleep(searchMs + 300),
  ]);
  const ranked = mergeRank(done, { question, queries, recent, now });
  const qTerms = terms([question, ...queries.map(q => q.replace(/site:\S+|-\S+|"/g, ' '))].join(' '));
  // Read the top pages (skip ones we know are binary or obviously not prose).
  const toRead = ranked.filter(e => !/\.(zip|exe|mp4|mp3|png|jpe?g|gif|webp)(\?|$)/i.test(e.url)).slice(0, readTop);
  const readMs = Math.max(1500, Math.min(9000, left() - 1200));
  const pages = toRead.map(e => ({ url: e.url, error: left() > 2000 ? 'timed out' : 'skipped (out of time)' }));
  if (left() > 2000) await Promise.race([pool(toRead, 5, async (e, k) => { pages[k] = await readPage(e.url, qTerms, { timeoutMs: readMs, fetchImpl, pdfText }); }), sleep(readMs + 300)]);
  const byKey = new Map(pages.map((p, i) => [toRead[i].key, p]));
  const sources = ranked.slice(0, Math.max(readTop, 8)).map((e) => ({ ...e, page: byKey.get(e.key) || null }));
  const needs = sources.filter(s => s.page && s.page.needsBrowser).map(s => ({ url: s.url, why: s.page.needsBrowser }));
  return {
    question, queries, ms: Date.now() - t0,
    engines: summarizeRuns(done, jobs.length),
    sources, needsBrowser: needs,
    text: formatResearch({ question, queries, done, jobs, sources, needs, maxChars, ms: Date.now() - t0 }),
  };
}
function summarizeRuns(done, total) {
  const by = {};
  for (const r of done) { const b = by[r.engine] || (by[r.engine] = { engine: r.engine, results: 0, blocked: 0 }); b.results += r.results.length; if (r.blocked) b.blocked++; }
  return { total, by: Object.values(by) };
}
function formatResearch({ question, queries, done, jobs, sources, needs, maxChars, ms }) {
  const eng = summarizeRuns(done, jobs.length).by.map(b => `${b.engine} ${b.results}${b.blocked ? ` (${b.blocked} blocked)` : ''}`).join(', ');
  const lines = [`Research: ${question}`, `Queries: ${queries.map((q, i) => `${i + 1}) ${q}`).join('  ')}`, `Engines: ${eng || 'none answered'} · ${(ms / 1000).toFixed(1)}s`, ''];
  if (!sources.length) {
    lines.push('No results from any engine (all blocked or offline). Try different words, or use browser_navigate on a search page or a site you know.');
    return lines.join('\n');
  }
  lines.push('## Sources read (cite as [n])');
  const unread = [];
  let n = 0;
  for (const s of sources) {
    n++;
    const p = s.page;
    const d = (p && p.date) || s.date; const up = p && p.updated && (!d || p.updated - d > 30 * 864e5) ? p.updated : null;
    const head = `[${n}] ${(p && p.title) || s.title || s.host} · ${s.host}${d ? ' · ' + ymd(d) : up ? '' : ' · date unknown'}${up ? ' · updated ' + ymd(up) : ''}${s.engines.size > 1 ? ` · ${s.engines.size} engines agree` : ''}\n${s.url}`;
    if (p && p.passages && p.passages.length) lines.push(head, ...p.passages.map(x => `  > ${x}`), '');
    else if (p && p.passages) lines.push(head, `  (read, but no passage matched the question; snippet: ${s.snippet || 'none'})`, '');
    else if (p) lines.push(head, `  (not read: ${p.needsBrowser ? 'needs_browser, ' + p.needsBrowser : p.error}${s.snippet ? '; snippet: ' + s.snippet : ''})`, '');
    else unread.push(`[${n}] ${s.title || s.host}${s.date ? ' (' + ymd(s.date) + ')' : ''} — ${s.url}${s.snippet ? '\n    ' + s.snippet : ''}`);
  }
  if (unread.length) lines.push('## More results (snippets only)', ...unread, '');
  if (needs.length) lines.push(`needs_browser: [${needs.map(x => x.url).join(', ')}] (these pages need JavaScript or a bot check; open them with browser_navigate if they matter)`, '');
  lines.push('Answer rules: cite sources as [n] with their URLs. Call a claim false only when a source above contradicts it; if no source covers it, say "not found / unverified", never "false". Prefer official and newest sources, and give dates. Snippet-only results are leads, not proof.');
  let out = lines.join('\n');
  if (out.length > maxChars) {
    const tail = '\n…[trimmed]\n' + lines.slice(-1)[0];
    out = out.slice(0, maxChars - tail.length).replace(/\n[^\n]*$/, '') + tail;
  }
  return out;
}

module.exports = { search, research, formatSearch, decodeEntities, stripTags, planQueries, mergeRank, readable, passages, needsBrowser, PARSERS, genericParse, normUrl, findDate, terms, getText, DEFAULT_ENDPOINTS };
