// Orbit — corrections that stick. When the user corrects Orbit, a short lesson (what was wrong,
// what is right, when it applies) is kept in memory/corrections.md. It is an ordinary memory file,
// so it shows on the Memory page and is indexed for recall; before each answer the lessons that
// match the request are put in front of the model.
const { tokenize } = require('./memory-index');

const FILE = 'corrections.md';
const HEADER = '# Corrections\n\nLessons from times the user corrected Orbit. Each line: what was wrong, what is right, and when it applies.\n';

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
function lessonLine({ wrong, right, when }) {
  const parts = [];
  if (wrong) parts.push(`Wrong: ${clip(wrong, 200)}`);
  parts.push(`Right: ${clip(right, 240)}`);
  if (when) parts.push(`When: ${clip(when, 160)}`);
  return `- ${parts.join(' | ')} (${new Date().toISOString().slice(0, 10)})`;
}
// Two lessons are the same when their "right" parts share most of their words.
function similar(a, b) {
  const A = new Set(tokenize(a)), B = new Set(tokenize(b));
  if (!A.size || !B.size) return false;
  let n = 0; for (const t of A) if (B.has(t)) n++;
  return n / Math.min(A.size, B.size) >= 0.8 && n / Math.max(A.size, B.size) >= 0.6;
}
const rightOf = (line) => (String(line).match(/Right:\s*([^|]*)/) || [, ''])[1].replace(/\(\d{4}-\d\d-\d\d\)\s*$/, '').trim();
const whenOf = (line) => (String(line).match(/When:\s*([^|]*)/) || [, ''])[1].replace(/\(\d{4}-\d\d-\d\d\)\s*$/, '').trim();

// Save a lesson; an existing lesson on the same point is replaced (newest wins) instead of duplicated.
function saveCorrection(store, { wrong, right, when }) {
  if (!String(right || '').trim()) throw new Error('Say what is right.');
  const cur = store.readMemory(FILE) || HEADER;
  const lines = cur.replace(/\s*$/, '').split('\n');
  const line = lessonLine({ wrong, right, when });
  const i = lines.findIndex(l => /^- .*Right:/.test(l) && similar(rightOf(l), right) && (!when || !whenOf(l) || similar(whenOf(l), when) || similar(whenOf(l) + ' ' + rightOf(l), when + ' ' + right)));
  if (i >= 0) {
    if (lines[i].replace(/\(\d{4}-\d\d-\d\d\)$/, '').trim() === line.replace(/\(\d{4}-\d\d-\d\d\)$/, '').trim()) return { saved: false, line: lines[i], duplicate: true };
    lines[i] = line;
    store.writeMemory(FILE, lines.join('\n') + '\n');
    return { saved: true, line, replaced: true };
  }
  lines.push(line);
  store.writeMemory(FILE, lines.join('\n') + '\n');
  return { saved: true, line };
}

// Lessons that bear on a request, using the shared memory index.
async function searchCorrections(index, query, limit = 4) {
  if (!index) return [];
  const hits = await index.search(query, { limit, files: (f) => f === FILE });
  return hits.filter(h => h.coverage > 0 || (h.cos || 0) >= 0.45);
}

module.exports = { saveCorrection, searchCorrections, lessonLine, CORRECTIONS_FILE: FILE, similarLesson: similar };
