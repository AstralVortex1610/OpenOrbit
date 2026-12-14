// Orbit — Study Mode (v0.14). A way of answering, not a persona: when the user switches Study on for a
// message, the agent answers short and strict, computes every number with math_check, keeps a subject
// notebook so notation, colours and layouts stay the same from lesson to lesson, and can explain on a
// hand-drawn whiteboard or show exact graphs, charts and flowcharts on a canvas card.
//
// Everything here is plain Node (no Electron), so it runs in tests as is.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

// ---------------------------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------------------------
const BASE_PROMPT = `- Maths in replies: write it as LaTeX ($...$ inline, $$...$$ on its own line); the chat renders it. To explain something visually, whiteboard_show draws a step-by-step hand-drawn explanation in the chat and canvas_show shows an exact graph, chart, flowchart, image or simple animation.`;

const STUDY_PROMPT = `

# STUDY MODE (switched on by the user for this message)
Study mode is a way of answering, not a character. No persona, no pep talk, no exam tips, no syllabus or textbook references unless the user asks for them.
- Be strict and short. Answer exactly what was asked in the fewest clear steps. No filler, no restating the question.
- Only say what you are sure of. If you are not sure, say "I'm not sure" and what would settle it. Never guess or invent a formula, constant, value, date or source.
- Every numerical or symbolic result you show (arithmetic, simplification, solving, derivatives, integrals, limits) must be computed with math_check first, passing your own answer as claimed. Show it only when math_check agrees. If it disagrees, recheck your working; if they still differ, say so plainly and show both instead of picking one.
- Write maths as LaTeX: $...$ inline, $$...$$ for displayed lines. Keep units.
- Consistency between lessons: before explaining a topic, call notebook_read for its subject (and chapter). Reuse the notation, symbols, colour key and lesson layout it already has, and link to concepts already covered by name. After explaining, call notebook_update with the new concepts, any new symbols, the colours you used and the layout.
- Explain visually when a picture really helps: whiteboard_show for a step-by-step hand-drawn explanation (one idea per step, short spoken-style captions, colours from the colour key, an analogy only when it makes the idea clearer); canvas_show for exact graphs, charts and flowcharts. Don't repeat what the board shows; give the key result in a line or two.
- If the question is ambiguous (which quantity, which convention, which method), ask one short question with ask_user instead of assuming.`;

const PARALLEL = ['notebook_read', 'math_check'];

// ---------------------------------------------------------------------------------------------
// Tool schemas
// ---------------------------------------------------------------------------------------------
const COLOR_HELP = 'Colour: a name (ink, muted, accent, orange, yellow, green, teal, blue, purple, pink, red) or #hex.';
const STUDY_SCHEMAS = [
  fn('notebook_read', 'Read the user\'s study notebook for a subject: concepts already covered, the notation/symbol table, the colour key and the lesson layout used before. Call it before explaining a topic so this lesson matches earlier ones. No subject: lists subjects. Subject only: every chapter with its concepts plus the subject-wide notation and colours.', {
    subject: { type: 'string', description: 'e.g. Physics, Maths, Chemistry, Biology, Economics.' },
    chapter: { type: 'string', description: 'Chapter or topic name, e.g. Kinematics.' },
  }),
  fn('notebook_update', 'Add to the study notebook after explaining something: new concepts, symbols you introduced, colours you used and what they mean, the lesson layout. Merges with what is there (same concept name or symbol is updated, not duplicated).', {
    subject: { type: 'string' }, chapter: { type: 'string' },
    concepts: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, summary: { type: 'string', description: 'One line, may include LaTeX.' } }, required: ['name'] } },
    notation: { type: 'array', items: { type: 'object', properties: { symbol: { type: 'string', description: 'LaTeX, e.g. v_0' }, meaning: { type: 'string' }, units: { type: 'string' } }, required: ['symbol', 'meaning'] } },
    colors: { type: 'array', items: { type: 'object', properties: { color: { type: 'string' }, meaning: { type: 'string' } }, required: ['color', 'meaning'] } },
    layout: { type: 'string', description: 'How lessons in this chapter are laid out, e.g. "definition top-left in blue, diagram centre, formula boxed bottom-right".' },
    links: { type: 'array', items: { type: 'string' }, description: 'Related chapters or concepts, e.g. "Maths / Calculus: derivative".' },
    notes: { type: 'string', description: 'Anything else worth keeping consistent.' },
  }, ['subject', 'chapter']),
  fn('math_check', 'Compute and check maths with SymPy (Python) when available, else mathjs. Use plain syntax: 2*x^2 + 3*x, sqrt(2), sin(pi/6), log(x) is natural log, exp(x). Pass your own answer as claimed and it tells you whether they agree. ops: evaluate (numeric value), simplify, equal (is expr equal to claimed), solve (equations like "x^2-5x+6=0", several separated by ";"), diff, integrate (indefinite, or definite with lower/upper), limit, python (run SymPy code that prints its answer).', {
    op: { type: 'string', enum: ['evaluate', 'simplify', 'equal', 'solve', 'diff', 'integrate', 'limit', 'python'] },
    expr: { type: 'string', description: 'The expression or equation(s). For python: the code.' },
    claimed: { type: 'string', description: 'Your answer to check against, e.g. "4.9", "x=2, x=3", "3*x^2".' },
    variable: { type: 'string', description: 'Variable(s) for solve/diff/integrate/limit, e.g. "x" or "x,y". Default: guessed.' },
    order: { type: 'number', description: 'diff: derivative order (default 1).' },
    lower: { type: 'string', description: 'integrate: lower bound.' }, upper: { type: 'string', description: 'integrate: upper bound.' },
    point: { type: 'string', description: 'limit: the point, e.g. 0 or oo.' },
    tolerance: { type: 'number', description: 'Relative tolerance for numeric comparison (default 1e-6).' },
  }, ['op', 'expr']),
  fn('whiteboard_show', 'Show a hand-drawn, step-by-step explanation in the chat: a dark board where each step draws its strokes while its caption plays (with play/pause/replay). Board is 1000 wide x 600 high, origin top-left. Plan the layout first so nothing overlaps; keep text short. ' + COLOR_HELP + ' Ops: text {x,y,text,color,size}, math {x,y,tex,color,size} (LaTeX), arrow {from:[x,y],to:[x,y],bend,color,label}, line {from,to,dashed}, circle {x,y,r,fill}, ellipse {x,y,rx,ry}, rect {x,y,w,h,fill}, curve {points:[[x,y],...]}, polygon {points}, dots {points}, highlight {x,y,w,h} (marker behind text), underline {x,y,w}, label {x,y,text,at:[x,y]} (text with a pointer line to a spot), star {x,y,r}, check {x,y}, cross {x,y}. x,y of text and math is its left baseline. Sizes: text 28-44, labels 24-32 (the board is shown smaller than 1000 px, so never below 22).', {
    title: { type: 'string' }, subtitle: { type: 'string', description: 'Optional one-liner under the title.' },
    subject: { type: 'string' }, chapter: { type: 'string' },
    steps: { type: 'array', description: '2 to 12 steps in order. Each: caption (what you would say while drawing it, one or two sentences) and ops (what gets drawn).', items: { type: 'object', properties: { caption: { type: 'string' }, ops: { type: 'array', items: { type: 'object' } } }, required: ['caption', 'ops'] } },
  }, ['title', 'steps']),
  fn('canvas_show', 'Show an exact visual as a card in the chat (the user can expand it). kind graph: functions [{fn:"sin(x)", color, label}], x:[min,max], y:[min,max] optional, points [{x,y,label}]. kind animation: like graph plus param {name:"a", from, to, frames} to sweep a parameter used in fn. kind chart: chart "bar"|"line"|"pie", labels [...], series [{name, values:[...], color}], xlabel, ylabel. kind flow: nodes [{id,label,shape:"box"|"round"|"diamond",color}], edges [{from,to,label}], direction "TB"|"LR". kind image: src (file path or https URL), caption. ' + COLOR_HELP, {
    kind: { type: 'string', enum: ['graph', 'chart', 'flow', 'image', 'animation'] },
    title: { type: 'string' }, caption: { type: 'string' },
    functions: { type: 'array', items: { type: 'object' } }, x: { type: 'array', items: { type: 'number' } }, y: { type: 'array', items: { type: 'number' } },
    points: { type: 'array', items: { type: 'object' } }, param: { type: 'object' },
    chart: { type: 'string', enum: ['bar', 'line', 'pie'] }, labels: { type: 'array', items: { type: 'string' } }, series: { type: 'array', items: { type: 'object' } },
    xlabel: { type: 'string' }, ylabel: { type: 'string' },
    nodes: { type: 'array', items: { type: 'object' } }, edges: { type: 'array', items: { type: 'object' } }, direction: { type: 'string', enum: ['TB', 'LR'] },
    src: { type: 'string' },
  }, ['kind']),
];

const LABELS = {
  notebook_read: (a) => `Reading the ${a.subject || 'study'} notebook${a.chapter ? ': ' + a.chapter : ''}`,
  notebook_update: (a) => `Updating the ${a.subject || 'study'} notebook`,
  math_check: (a) => `Checking the maths (${a.op || 'evaluate'})`,
  whiteboard_show: (a) => `Drawing on the whiteboard: ${String(a.title || '').slice(0, 40)}`,
  canvas_show: (a) => `Drawing a ${a.kind === 'chart' ? (a.chart || '') + ' chart' : a.kind || 'canvas'}${a.title ? ': ' + String(a.title).slice(0, 36) : ''}`,
};
const label = (name, a) => (LABELS[name] ? LABELS[name](a || {}) : null);

// ---------------------------------------------------------------------------------------------
// Notebook: memory/study/<subject>/<chapter>.md
// ---------------------------------------------------------------------------------------------
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 60);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
const uncell = (s) => String(s ?? '').replace(/\\\|/g, '|').trim();

function emptyBook(subject, chapter) { return { subject: String(subject || ''), chapter: String(chapter || ''), concepts: [], notation: [], colors: [], layout: '', links: [], notes: '', updated: '' }; }

function formatBook(b) {
  const out = [`# ${b.subject} · ${b.chapter}`, `_Updated ${b.updated || new Date().toISOString().slice(0, 10)}_`, '', '## Concepts'];
  for (const c of b.concepts) out.push(`- **${cell(c.name)}**${c.summary ? ': ' + String(c.summary).replace(/\n+/g, ' ').trim() : ''}`);
  out.push('', '## Notation', '| Symbol | Meaning | Units |', '|---|---|---|');
  for (const n of b.notation) out.push(`| ${cell(n.symbol)} | ${cell(n.meaning)} | ${cell(n.units)} |`);
  out.push('', '## Colour key');
  for (const c of b.colors) out.push(`- ${cell(c.color)}: ${String(c.meaning || '').replace(/\n+/g, ' ').trim()}`);
  out.push('', '## Lesson layout', b.layout ? String(b.layout).trim() : '', '', '## Links');
  for (const l of b.links) out.push(`- ${String(l).replace(/\n+/g, ' ').trim()}`);
  out.push('', '## Notes', b.notes ? String(b.notes).trim() : '', '');
  return out.join('\n');
}

function parseBook(md, subject, chapter) {
  const b = emptyBook(subject, chapter);
  if (!md) return b;
  const lines = String(md).replace(/\r/g, '').split('\n');
  const h = lines[0] && lines[0].match(/^#\s+(.*?)\s+·\s+(.*)$/);
  if (h) { b.subject = h[1]; b.chapter = h[2]; }
  const u = md.match(/_Updated ([^_]+)_/); if (u) b.updated = u[1];
  let sec = '';
  const text = { layout: [], notes: [] };
  for (const line of lines.slice(1)) {
    const s = line.match(/^##\s+(.*)/);
    if (s) { sec = s[1].trim().toLowerCase(); continue; }
    if (sec === 'concepts') { const m = line.match(/^-\s+\*\*(.+?)\*\*(?::\s*(.*))?$/); if (m) b.concepts.push({ name: uncell(m[1]), summary: (m[2] || '').trim() }); }
    else if (sec === 'notation') {
      if (!/^\s*\|/.test(line) || /^\s*\|\s*-/.test(line) || /^\s*\|\s*Symbol\s*\|/.test(line)) continue;
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(uncell);
      if (cells[0]) b.notation.push({ symbol: cells[0], meaning: cells[1] || '', units: cells[2] || '' });
    } else if (sec === 'colour key' || sec === 'color key') { const m = line.match(/^-\s+(.+?):\s*(.*)$/); if (m) b.colors.push({ color: uncell(m[1]), meaning: m[2].trim() }); }
    else if (sec === 'lesson layout') text.layout.push(line);
    else if (sec === 'links') { const m = line.match(/^-\s+(.*)/); if (m) b.links.push(m[1].trim()); }
    else if (sec === 'notes') text.notes.push(line);
  }
  b.layout = text.layout.join('\n').trim();
  b.notes = text.notes.join('\n').trim();
  return b;
}

function mergeBy(list, add, key) {
  const k = (x) => String(x[key] || '').trim().toLowerCase();
  for (const a of add || []) {
    if (!a || !String(a[key] || '').trim()) continue;
    const i = list.findIndex(x => k(x) === k(a));
    const clean = Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '').map(([kk, v]) => [kk, String(v).trim()]));
    if (i >= 0) list[i] = { ...list[i], ...clean }; else list.push(clean);
  }
  return list;
}

class Notebook {
  constructor(memoryDir) { this.root = path.join(memoryDir, 'study'); }
  _file(subject, chapter) {
    const s = slug(subject), c = slug(chapter);
    if (!s) throw new Error('subject is required');
    if (!c) throw new Error('chapter is required');
    return path.join(this.root, s, c + '.md');
  }
  subjects() {
    try { return fs.readdirSync(this.root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch { return []; }
  }
  chapters(subject) {
    const dir = path.join(this.root, slug(subject));
    try { return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().map(f => parseBook(fs.readFileSync(path.join(dir, f), 'utf8'), subject, f.slice(0, -3))); } catch { return []; }
  }
  get(subject, chapter) {
    const f = this._file(subject, chapter);
    try { return parseBook(fs.readFileSync(f, 'utf8'), subject, chapter); } catch { return null; }
  }
  update(a) {
    const f = this._file(a.subject, a.chapter);
    const b = this.get(a.subject, a.chapter) || emptyBook(a.subject, a.chapter);
    mergeBy(b.concepts, a.concepts, 'name');
    mergeBy(b.notation, a.notation, 'symbol');
    mergeBy(b.colors, a.colors, 'color');
    if (a.layout && String(a.layout).trim()) b.layout = String(a.layout).trim();
    for (const l of a.links || []) if (l && !b.links.some(x => x.toLowerCase() === String(l).trim().toLowerCase())) b.links.push(String(l).trim());
    if (a.notes && String(a.notes).trim()) b.notes = b.notes && !b.notes.includes(String(a.notes).trim()) ? b.notes + '\n' + String(a.notes).trim() : String(a.notes).trim();
    b.updated = new Date().toISOString().slice(0, 10);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, formatBook(b));
    return { file: f, book: b };
  }
  // Notation and colours across every chapter of a subject: one table, so a symbol means one thing.
  subjectKey(subject, except) {
    const notation = [], colors = [];
    for (const b of this.chapters(subject)) {
      if (except && slug(b.chapter) === slug(except)) continue;
      for (const n of b.notation) if (!notation.some(x => x.symbol === n.symbol)) notation.push({ ...n, from: b.chapter });
      for (const c of b.colors) if (!colors.some(x => x.color.toLowerCase() === c.color.toLowerCase())) colors.push({ ...c, from: b.chapter });
    }
    return { notation, colors };
  }
  read({ subject, chapter } = {}) {
    if (!subject || !slug(subject)) {
      const subs = this.subjects();
      return subs.length ? `Study notebook subjects:\n${subs.map(s => `- ${s}: ${this.chapters(s).map(b => b.chapter).join(', ') || '(empty)'}`).join('\n')}` : 'The study notebook is empty. Start one with notebook_update after this lesson.';
    }
    const key = this.subjectKey(subject, chapter);
    const keyText = (key.notation.length || key.colors.length) ? `\n\n## Used elsewhere in ${subject} (keep the same meaning)\n${key.notation.map(n => `- $${n.symbol}$: ${n.meaning}${n.units ? ` [${n.units}]` : ''} (${n.from})`).join('\n')}${key.colors.length ? '\nColours: ' + key.colors.map(c => `${c.color} = ${c.meaning}`).join('; ') : ''}` : '';
    if (chapter && slug(chapter)) {
      const b = this.get(subject, chapter);
      const others = this.chapters(subject).filter(x => slug(x.chapter) !== slug(chapter));
      const cov = others.length ? `\n\n## Other chapters covered\n${others.map(x => `- ${x.chapter}: ${x.concepts.map(c => c.name).join(', ') || '(no concepts yet)'}`).join('\n')}` : '';
      if (!b) return `No notebook yet for ${subject} / ${chapter}. Pick a clear notation and colour key for this lesson, then save them with notebook_update.${keyText}${cov}`;
      return formatBook(b) + keyText + cov;
    }
    const books = this.chapters(subject);
    if (!books.length) return `No notebook yet for ${subject}.`;
    return `# ${subject}\n${books.map(b => `## ${b.chapter}\n${b.concepts.map(c => `- ${c.name}${c.summary ? ': ' + c.summary : ''}`).join('\n') || '- (no concepts yet)'}${b.layout ? `\nLayout: ${b.layout}` : ''}`).join('\n\n')}${keyText.replace('Used elsewhere in', 'Notation and colours in')}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Maths self-check: SymPy when there is a Python with sympy, else mathjs.
// ---------------------------------------------------------------------------------------------
let mathjs = null;
const getMath = () => mathjs || (mathjs = require('./vendor/math.js'));

// Normalise the friendly spellings models and people use.
function tidyExpr(s) {
  return String(s ?? '').replace(/[−–]/g, '-').replace(/×|·/g, '*').replace(/÷/g, '/').replace(/π/g, 'pi').replace(/√\s*\(/g, 'sqrt(').replace(/√\s*([\w.]+)/g, 'sqrt($1)')
    .replace(/²/g, '^2').replace(/³/g, '^3').replace(/∞/g, 'oo').replace(/\*\*/g, '^').replace(/\bln\(/g, 'log(').trim();
}

const PY_HELPER = String.raw`
import sys, json, io, contextlib
req = json.loads(sys.stdin.read())
import sympy as sp
from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication, implicit_application, convert_xor
T = standard_transformations + (implicit_multiplication, implicit_application, convert_xor)
LOC = {'e': sp.E, 'pi': sp.pi, 'oo': sp.oo, 'ln': sp.log, 'inf': sp.oo, 'E': sp.E, 'I': sp.I}
def P(s): return parse_expr(str(s), local_dict=dict(LOC), transformations=T, evaluate=True)
def eqs(s):
    out = []
    for part in [p for p in str(s).replace('\n', ';').split(';') if p.strip()]:
        if '=' in part:
            l, r = part.split('=', 1); out.append(P(l) - P(r))
        else: out.append(P(part))
    return out
def num(x):
    try:
        v = complex(sp.N(x, 30))
        return v.real if abs(v.imag) < 1e-12 * max(1, abs(v.real)) else v
    except Exception: return None
TOL = float(req.get('tolerance') or 1e-6)
def close(a, b):
    a, b = num(a), num(b)
    if a is None or b is None: return False
    return abs(a - b) <= TOL * max(1, abs(a), abs(b))
def same(a, b):
    try:
        d = sp.simplify(a - b)
        if d == 0: return True
    except Exception: pass
    fs = sorted((a - b).free_symbols, key=str)
    if not fs: return close(a, b)
    import random
    random.seed(7); good = 0
    for _ in range(8):
        sub = {s: sp.Rational(random.randint(31, 270), 100) for s in fs}
        try:
            if not close(a.subs(sub), b.subs(sub)): return False
            good += 1
        except Exception: pass
    return good >= 3
def vars_of(exprs, given):
    if given: return [sp.Symbol(v.strip()) for v in str(given).split(',') if v.strip()]
    fs = set()
    for e in exprs: fs |= e.free_symbols
    return sorted(fs, key=str)
def show(x):
    return {'result': str(x), 'latex': sp.latex(x)}
op = req.get('op') or 'evaluate'; claimed = req.get('claimed'); out = {'engine': 'sympy', 'op': op}
try:
    if op == 'python':
        buf = io.StringIO(); g = {}
        exec('from sympy import *\n', g)
        with contextlib.redirect_stdout(buf): exec(req['expr'], g)
        out['result'] = buf.getvalue().strip()[:6000]
        if claimed is not None and claimed != '':
            out['agree'] = out['result'].replace(' ', '') == str(claimed).replace(' ', '') or (lambda: same(P(out['result'].splitlines()[-1]), P(claimed)))()
    elif op == 'solve':
        E = eqs(req['expr']); V = vars_of(E, req.get('variable'))
        sols = sp.solve(E, V, dict=True)
        out['result'] = '; '.join(', '.join(f'{k} = {v}' for k, v in s.items()) for s in sols) or 'no solution'
        out['latex'] = r' \quad '.join(', '.join(f'{sp.latex(k)} = {sp.latex(v)}' for k, v in s.items()) for s in sols)
        out['count'] = len(sols)
        if claimed:
            groups = [g for g in str(claimed).replace('|', ';').split(';') if g.strip()]
            if len(V) == 1 and len(groups) == 1 and str(claimed).count('=') != 1:
                groups = [g for g in str(claimed).replace('{', '').replace('}', '').split(',') if g.strip()]
            cl = []
            for g in groups:
                d = {}
                for item in [i for i in g.split(',') if i.strip()]:
                    if '=' in item: k, v = item.split('=', 1); d[sp.Symbol(k.strip())] = P(v)
                    elif len(V) == 1: d[V[0]] = P(item)
                cl.append(d)
            ok = len(cl) > 0
            for d in cl:
                for e in E:
                    try:
                        r = sp.simplify(e.subs(d))
                        if not (r == 0 or close(r, 0)): ok = False
                    except Exception: ok = False
            if ok and all(not s or all(not v.free_symbols for v in s.values()) for s in sols) and len(cl) != len(sols):
                out['note'] = f'Your solutions satisfy the equations but there are {len(sols)} solution(s), you gave {len(cl)}.'; ok = False
            out['agree'] = ok
    else:
        x = P(req['expr'])
        V = vars_of([x], req.get('variable'))
        if op == 'evaluate': r = sp.simplify(x)
        elif op == 'simplify': r = sp.simplify(x)
        elif op == 'equal': r = sp.simplify(x)
        elif op == 'diff': r = sp.diff(x, V[0] if V else sp.Symbol('x'), int(req.get('order') or 1))
        elif op == 'integrate':
            v = V[0] if V else sp.Symbol('x')
            if req.get('lower') not in (None, '') and req.get('upper') not in (None, ''):
                r = sp.integrate(x, (v, P(req['lower']), P(req['upper'])))
                if isinstance(r, sp.Integral): r = sp.N(r)
            else: r = sp.integrate(x, v)
        elif op == 'limit': r = sp.limit(x, V[0] if V else sp.Symbol('x'), P(req.get('point') if req.get('point') not in (None, '') else 0))
        else: raise ValueError('unknown op ' + op)
        out.update(show(r))
        n = num(r) if not getattr(r, 'free_symbols', None) else None
        if n is not None and not isinstance(n, complex): out['numeric'] = n
        if claimed not in (None, ''):
            c = P(claimed)
            if op == 'integrate' and not (req.get('lower') not in (None, '') and req.get('upper') not in (None, '')):
                v = V[0] if V else sp.Symbol('x')
                out['agree'] = same(sp.diff(c, v), x)
                if out['agree']: out['note'] = 'Matches up to a constant of integration.'
            elif op == 'equal': out['agree'] = same(x, c)
            else: out['agree'] = same(r, c)
    out['ok'] = True
except Exception as ex:
    out['ok'] = False; out['error'] = f'{type(ex).__name__}: {ex}'
print(json.dumps(out, default=str))
`;

let pyCache; // undefined = not looked yet, null = none
function runProc(cmd, args, { input, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    let p; try { p = spawn(cmd, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    let out = '', err = '', done = false;
    const t = setTimeout(() => { if (!done) { done = true; try { p.kill(); } catch {} resolve({ code: -2, out, err: err + '\n(timed out)' }); } }, timeout);
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (err += d));
    p.on('error', (e) => { if (!done) { done = true; clearTimeout(t); resolve({ code: -1, out, err: e.message }); } });
    p.on('close', (code) => { if (!done) { done = true; clearTimeout(t); resolve({ code, out, err }); } });
    if (input != null) { p.stdin.on('error', () => {}); p.stdin.end(input); }
  });
}
// Windows: the py launcher first (py -3), then python, then python3. Elsewhere python3, then python.
async function findPython({ platform = process.platform, refresh = false } = {}) {
  if (pyCache !== undefined && !refresh) return pyCache;
  const tries = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  let found = null, noSympy = null;
  for (const [cmd, pre] of tries) {
    const r = await runProc(cmd, [...pre, '-c', 'import sys\ntry:\n import sympy; print("sympy", sympy.__version__)\nexcept Exception: print("nosympy", sys.version.split()[0])'], { timeout: 10000 });
    if (r.code !== 0) continue;
    if (/^sympy /m.test(r.out)) { found = { cmd, pre, sympy: r.out.trim().split(/\s+/)[1] }; break; }
    if (!noSympy && /^nosympy/m.test(r.out)) noSympy = { cmd, pre };
  }
  pyCache = found || (noSympy ? { ...noSympy, sympy: null } : null);
  return pyCache;
}
let helperPath = null;
function helperFile() {
  if (helperPath && fs.existsSync(helperPath)) return helperPath;
  const h = require('crypto').createHash('sha1').update(PY_HELPER).digest('hex').slice(0, 10);
  helperPath = path.join(os.tmpdir(), `orbit-mathcheck-${h}.py`);
  if (!fs.existsSync(helperPath)) fs.writeFileSync(helperPath, PY_HELPER);
  return helperPath;
}
async function sympyCheck(a, py) {
  const req = { ...a, expr: a.op === 'python' ? String(a.expr || '') : tidyExpr(a.expr), claimed: a.claimed == null ? null : (a.op === 'python' ? String(a.claimed) : tidyExpr(a.claimed)) };
  for (const k of ['lower', 'upper', 'point']) if (req[k] != null) req[k] = tidyExpr(req[k]);
  const r = await runProc(py.cmd, [...py.pre, helperFile()], { input: JSON.stringify(req), timeout: 30000 });
  const line = String(r.out).trim().split('\n').pop();
  try { return JSON.parse(line); } catch { return { ok: false, engine: 'sympy', op: a.op, error: (r.err || 'Python gave no answer').trim().slice(-600) }; }
}

// --- mathjs fallback ---
function jsVars(node, math) {
  const names = new Set();
  node.traverse((n, p, parent) => { if (n.isSymbolNode && !(parent && parent.isFunctionNode && parent.fn === n) && math[n.name] === undefined) names.add(n.name); });
  return [...names].sort();
}
const jsNum = (v) => { if (typeof v === 'number') return v; if (v && typeof v.toNumber === 'function') { try { return v.toNumber(); } catch {} } if (v && typeof v.re === 'number' && Math.abs(v.im) < 1e-12) return v.re; return typeof v === 'boolean' ? NaN : Number(v); };
function jsClose(a, b, tol) { a = jsNum(a); b = jsNum(b); return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)); }
function jsSame(math, A, B, vars, tol) {
  const fa = A.compile(), fb = B.compile();
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let good = 0;
  for (let i = 0; i < 10; i++) {
    const scope = {}; for (const v of vars) scope[v] = 0.31 + rnd() * 2.4;
    let a, b; try { a = jsNum(fa.evaluate(scope)); b = jsNum(fb.evaluate(scope)); } catch { continue; }
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (!jsClose(a, b, Math.max(tol, 1e-9))) return false;
    good++;
  }
  return good >= 3;
}
function jsEqs(math, s) {
  return String(s).replace(/\n/g, ';').split(';').filter(p => p.trim()).map(part => { const i = part.indexOf('='); return i >= 0 ? math.parse(`(${part.slice(0, i)}) - (${part.slice(i + 1)})`) : math.parse(part); });
}
function jsRoots(f, lo = -100, hi = 100, n = 40000) {
  const roots = []; let px = lo, py = f(lo);
  const add = (r) => { if (Number.isFinite(r) && !roots.some(x => Math.abs(x - r) < 1e-6 * Math.max(1, Math.abs(r)))) roots.push(+r.toPrecision(12)); };
  for (let i = 1; i <= n; i++) {
    const x = lo + (hi - lo) * i / n, y = f(x);
    if (Number.isFinite(py) && Number.isFinite(y)) {
      if (py === 0) add(px);
      else if (py * y < 0) { let a = px, b = x, fa = py; for (let k = 0; k < 80; k++) { const m = (a + b) / 2, fm = f(m); if (!Number.isFinite(fm)) break; if (fa * fm <= 0) b = m; else { a = m; fa = fm; } } const r = (a + b) / 2; if (Math.abs(f(r)) < 1e-6 * Math.max(1, Math.abs(py), Math.abs(y))) add(r); }
    }
    px = x; py = y;
  }
  return roots.sort((a, b) => a - b);
}
function fmt(v) { const n = jsNum(v); return Number.isFinite(n) ? String(+n.toPrecision(12)) : String(v); }
function jsCheck(a, why) {
  const math = getMath();
  const tol = Number(a.tolerance) || 1e-6;
  const op = a.op || 'evaluate';
  const out = { engine: 'mathjs', op, ok: true };
  if (why) out.note = why;
  try {
    const expr = tidyExpr(a.expr), claimed = a.claimed == null || a.claimed === '' ? null : tidyExpr(a.claimed);
    if (op === 'python') throw new Error('python needs Python with SymPy, which is not available on this computer. Use another op.');
    if (op === 'solve') {
      const E = jsEqs(math, expr);
      const vars = a.variable ? String(a.variable).split(',').map(s => s.trim()).filter(Boolean) : [...new Set(E.flatMap(e => jsVars(e, math)))];
      if (vars.length === 1 && E.length === 1) {
        const c = E[0].compile(); const f = (x) => { try { return jsNum(c.evaluate({ [vars[0]]: x })); } catch { return NaN; } };
        const roots = jsRoots(f);
        out.result = roots.length ? roots.map(r => `${vars[0]} = ${fmt(r)}`).join('; ') : 'no real solution found in [-100, 100]';
        out.count = roots.length;
        out.note = [out.note, 'Numeric real roots in [-100, 100] only (no SymPy).'].filter(Boolean).join(' ');
        if (claimed) {
          const vals = claimed.replace(/[{}]/g, '').split(/[;,|]/).map(s => s.split('=').pop().trim()).filter(Boolean).map(s => jsNum(math.evaluate(s)));
          out.agree = vals.length > 0 && vals.every(v => roots.some(r => jsClose(r, v, Math.max(tol, 1e-6)))) && vals.length === roots.length;
          if (!out.agree && vals.every(v => Math.abs(f(v)) < 1e-6)) { out.agree = vals.length === roots.length; if (!out.agree) out.note += ` Your values satisfy it but ${roots.length} real root(s) were found, you gave ${vals.length}.`; }
        }
      } else {
        out.result = 'Systems need SymPy to solve; checking your answer by substitution instead.';
        if (claimed) {
          const groups = claimed.split(/[;|]/).filter(g => g.trim());
          out.agree = groups.length > 0 && groups.every(g => { const scope = {}; for (const it of g.split(',')) { const [k, v] = it.split('='); if (k && v) scope[k.trim()] = jsNum(math.evaluate(v)); } return E.every(e => { try { return Math.abs(jsNum(e.evaluate(scope))) < 1e-7; } catch { return false; } }); });
        } else out.agree = null;
      }
      return out;
    }
    const node = math.parse(expr);
    const vars = a.variable ? String(a.variable).split(',').map(s => s.trim()).filter(Boolean) : jsVars(node, math);
    const v = vars[0] || 'x';
    let r;
    if (op === 'evaluate') { r = vars.length ? math.simplify(node) : math.evaluate(expr); out.result = vars.length ? r.toString() : fmt(r); if (!vars.length && Number.isFinite(jsNum(r))) out.numeric = jsNum(r); }
    else if (op === 'simplify' || op === 'equal') { r = math.simplify(node); out.result = r.toString(); }
    else if (op === 'diff') { r = node; for (let i = 0; i < (Number(a.order) || 1); i++) r = math.derivative(r, v); out.result = r.toString(); }
    else if (op === 'integrate') {
      if (a.lower != null && a.lower !== '' && a.upper != null && a.upper !== '') {
        const lo = jsNum(math.evaluate(tidyExpr(a.lower))), hi = jsNum(math.evaluate(tidyExpr(a.upper)));
        const c = node.compile(); const f = (x) => jsNum(c.evaluate({ [v]: x }));
        const n = 20000; const h = (hi - lo) / n; let s = f(lo) + f(hi);
        for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(lo + i * h);
        r = s * h / 3; out.result = fmt(r); out.numeric = jsNum(r);
        out.note = [out.note, 'Numeric (Simpson\'s rule), no SymPy.'].filter(Boolean).join(' ');
      } else {
        out.result = '(no symbolic integration without SymPy)';
        if (claimed) { out.agree = jsSame(math, math.derivative(math.parse(claimed), v), node, vars.length ? vars : [v], tol); out.note = [out.note, out.agree ? 'Your answer differentiates back to the integrand (up to a constant).' : 'Your answer does not differentiate back to the integrand.'].filter(Boolean).join(' '); }
        else out.agree = null;
        return out;
      }
    } else if (op === 'limit') {
      const c = node.compile(); const f = (x) => jsNum(c.evaluate({ [v]: x }));
      const pt = String(a.point ?? '0').trim();
      let vals;
      if (/^(\+)?oo$|^inf/i.test(pt)) vals = [1e3, 1e4, 1e5, 1e6].map(f);
      else if (/^-oo$/.test(pt)) vals = [-1e3, -1e4, -1e5, -1e6].map(f);
      else { const p0 = jsNum(math.evaluate(pt)); vals = [1e-3, 1e-4, 1e-5, 1e-6].map(h => (f(p0 + h) + f(p0 - h)) / 2); }
      const last = vals[vals.length - 1];
      if (!Number.isFinite(last) || Math.abs(last - vals[vals.length - 2]) > 1e-4 * Math.max(1, Math.abs(last))) { out.result = 'did not settle numerically (may not exist or be infinite)'; out.agree = null; return out; }
      r = last; out.result = fmt(+last.toPrecision(8)); out.numeric = +last.toPrecision(8);
      out.note = [out.note, 'Numeric estimate, no SymPy.'].filter(Boolean).join(' ');
    } else throw new Error('unknown op ' + op);
    if (claimed != null) {
      const C = math.parse(claimed);
      if (op === 'equal') out.agree = jsSame(math, node, C, [...new Set([...vars, ...jsVars(C, math)])], tol) || (!vars.length && jsClose(math.evaluate(expr), C.evaluate(), tol));
      else if (typeof r === 'number' || (r && !r.isNode)) out.agree = jsClose(r, C.evaluate(), op === 'limit' ? Math.max(tol, 1e-4) : op === 'integrate' ? Math.max(tol, 1e-7) : tol);
      else out.agree = jsSame(math, r, C, [...new Set([...vars, ...jsVars(C, math)])], tol);
    }
  } catch (e) { out.ok = false; out.error = e.message; }
  return out;
}

async function mathCheck(a, opts = {}) {
  a = a || {};
  if (!a.expr || !String(a.expr).trim()) return { ok: false, error: 'expr is required' };
  const engine = opts.engine || process.env.ORBIT_MATH_ENGINE || 'auto';
  if (engine !== 'js') {
    const py = opts.python !== undefined ? opts.python : await findPython();
    if (py && py.sympy) {
      const r = await sympyCheck(a, py);
      if (r.ok || a.op === 'python') return r;
      const js = jsCheck(a, `SymPy failed (${String(r.error || '').slice(0, 160)}), used mathjs.`);
      return js.ok ? js : r;
    }
    return jsCheck(a, py ? 'Python has no SymPy (pip install sympy), used mathjs.' : 'No Python found, used mathjs.');
  }
  return jsCheck(a);
}
function mathText(r, a) {
  if (!r.ok) return `Error: math_check (${r.engine || 'none'}) failed: ${r.error}`;
  const lines = [`Engine: ${r.engine}`, `Result: ${r.result}`];
  if (r.latex && r.latex !== r.result) lines.push(`LaTeX: ${r.latex}`);
  if (r.numeric !== undefined && String(r.numeric) !== String(r.result)) lines.push(`Numeric: ${r.numeric}`);
  if (a.claimed != null && a.claimed !== '') lines.push(r.agree === true ? `Check: AGREES with your answer (${a.claimed}).` : r.agree === false ? `Check: DOES NOT AGREE with your answer (${a.claimed}). Recheck; if it still differs, tell the user plainly.` : 'Check: could not be decided automatically.');
  if (r.note) lines.push(`Note: ${r.note}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Spec validation (whiteboard and canvas)
// ---------------------------------------------------------------------------------------------
const NAMED = ['ink', 'muted', 'accent', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red', 'white'];
const color = (c, d = 'ink') => { const s = String(c || '').trim().toLowerCase(); if (NAMED.includes(s)) return s; if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(s)) return s; return d; };
const BW = 1000, BH = 600;
const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const clampN = (v, lo, hi, d) => { const n = num(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const str = (v, n = 200) => (v == null ? '' : String(v)).slice(0, n);
const pt = (p) => { if (Array.isArray(p) && p.length >= 2 && Number.isFinite(num(p[0])) && Number.isFinite(num(p[1]))) return [clampN(p[0], -20, BW + 20), clampN(p[1], -20, BH + 20)]; if (p && typeof p === 'object' && Number.isFinite(num(p.x)) && Number.isFinite(num(p.y))) return [clampN(p.x, -20, BW + 20), clampN(p.y, -20, BH + 20)]; return null; };
const OPS = {
  text: (o) => (o.text ? { x: clampN(o.x, 0, BW, 40), y: clampN(o.y, 0, BH, 60), text: str(o.text, 160), size: clampN(o.size, 16, 90, 34) } : 'needs text'),
  math: (o) => ((o.tex || o.text) ? { x: clampN(o.x, 0, BW, 40), y: clampN(o.y, 0, BH, 60), tex: str(o.tex || o.text, 300), size: clampN(o.size, 16, 80, 34) } : 'needs tex'),
  arrow: (o) => { const a = pt(o.from), b = pt(o.to); return a && b ? { from: a, to: b, bend: clampN(o.bend, -300, 300, 0), label: str(o.label, 80), dashed: !!o.dashed } : 'needs from and to'; },
  line: (o) => { const a = pt(o.from), b = pt(o.to); return a && b ? { from: a, to: b, dashed: !!o.dashed } : 'needs from and to'; },
  circle: (o) => (Number.isFinite(num(o.r)) ? { x: clampN(o.x, 0, BW, 500), y: clampN(o.y, 0, BH, 300), r: clampN(o.r, 2, 400, 40), fill: o.fill ? color(o.fill, 'accent') : '' } : 'needs r'),
  ellipse: (o) => ({ x: clampN(o.x, 0, BW, 500), y: clampN(o.y, 0, BH, 300), rx: clampN(o.rx, 2, 500, 80), ry: clampN(o.ry, 2, 300, 50), fill: o.fill ? color(o.fill, 'accent') : '' }),
  rect: (o) => ({ x: clampN(o.x, 0, BW, 100), y: clampN(o.y, 0, BH, 100), w: clampN(o.w, 2, BW, 160), h: clampN(o.h, 2, BH, 90), fill: o.fill ? color(o.fill, 'accent') : '' }),
  curve: (o) => { const p = (o.points || []).map(pt).filter(Boolean).slice(0, 60); return p.length >= 2 ? { points: p } : 'needs 2+ points'; },
  polygon: (o) => { const p = (o.points || []).map(pt).filter(Boolean).slice(0, 40); return p.length >= 3 ? { points: p, fill: o.fill ? color(o.fill, 'accent') : '' } : 'needs 3+ points'; },
  dots: (o) => { const p = (o.points || []).map(pt).filter(Boolean).slice(0, 80); return p.length ? { points: p, r: clampN(o.r, 2, 20, 5) } : 'needs points'; },
  highlight: (o) => ({ x: clampN(o.x, 0, BW, 100), y: clampN(o.y, 0, BH, 100), w: clampN(o.w, 4, BW, 200), h: clampN(o.h, 4, 120, 34) }),
  underline: (o) => ({ x: clampN(o.x, 0, BW, 100), y: clampN(o.y, 0, BH, 100), w: clampN(o.w, 4, BW, 160) }),
  label: (o) => (o.text ? { x: clampN(o.x, 0, BW, 40), y: clampN(o.y, 0, BH, 60), text: str(o.text, 120), size: clampN(o.size, 16, 70, 28), at: pt(o.at) } : 'needs text'),
  star: (o) => ({ x: clampN(o.x, 0, BW, 500), y: clampN(o.y, 0, BH, 300), r: clampN(o.r, 4, 120, 18) }),
  check: (o) => ({ x: clampN(o.x, 0, BW, 500), y: clampN(o.y, 0, BH, 300), size: clampN(o.size, 8, 120, 30) }),
  cross: (o) => ({ x: clampN(o.x, 0, BW, 500), y: clampN(o.y, 0, BH, 300), size: clampN(o.size, 8, 120, 30) }),
};
const ALIAS = { box: 'rect', rectangle: 'rect', square: 'rect', oval: 'ellipse', path: 'curve', latex: 'math', equation: 'math', formula: 'math', note: 'label', mark: 'highlight', tick: 'check', x: 'cross', triangle: 'polygon', point: 'dots', points: 'dots' };

function validateWhiteboard(spec) {
  const errors = [], warnings = [];
  if (!spec || typeof spec !== 'object') return { ok: false, errors: ['spec must be an object'], warnings };
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  if (!steps.length) errors.push('steps must be a non-empty array');
  if (steps.length > 12) warnings.push(`only the first 12 of ${steps.length} steps are shown`);
  let total = 0;
  const out = { title: str(spec.title || 'Whiteboard', 120), subtitle: str(spec.subtitle, 160), subject: str(spec.subject, 60), chapter: str(spec.chapter, 80), steps: [] };
  steps.slice(0, 12).forEach((s, i) => {
    if (!s || typeof s !== 'object') { warnings.push(`step ${i + 1} is not an object, skipped`); return; }
    const ops = [];
    (Array.isArray(s.ops) ? s.ops : []).slice(0, 40).forEach((o, j) => {
      if (!o || typeof o !== 'object') return;
      const type = ALIAS[String(o.type || '').toLowerCase()] || String(o.type || '').toLowerCase();
      const mk = OPS[type];
      if (!mk) { warnings.push(`step ${i + 1} op ${j + 1}: unknown type "${o.type}", skipped`); return; }
      const v = mk(o);
      if (typeof v === 'string') { warnings.push(`step ${i + 1} op ${j + 1} (${type}): ${v}, skipped`); return; }
      ops.push({ type, color: color(o.color, type === 'highlight' ? 'yellow' : 'ink'), ...v });
    });
    if (!ops.length && !s.caption) { warnings.push(`step ${i + 1} is empty, skipped`); return; }
    total += ops.length;
    out.steps.push({ caption: str(s.caption, 400), ops });
  });
  if (!out.steps.length && !errors.length) errors.push('no usable steps');
  if (!total && out.steps.length) warnings.push('nothing is drawn: add ops to the steps');
  return { ok: !errors.length, spec: out, errors, warnings };
}

// Graph sampling runs here (mathjs), so the renderer only draws numbers.
function sampleFn(math, src, xr, n, scope = {}) {
  const code = math.compile(tidyExpr(String(src).replace(/^\s*[a-z]\s*\(\s*x\s*\)\s*=|^\s*y\s*=/i, '')));
  const ys = [];
  for (let i = 0; i <= n; i++) {
    const x = xr[0] + (xr[1] - xr[0]) * i / n;
    let y; try { y = jsNum(code.evaluate({ ...scope, x })); } catch { y = NaN; }
    ys.push(Number.isFinite(y) ? +y.toPrecision(7) : null);
  }
  return ys;
}
function autoRange(all) {
  const v = all.filter(y => y !== null && Number.isFinite(y)).sort((a, b) => a - b);
  if (!v.length) return [-1, 1];
  let lo = v[Math.floor(v.length * 0.02)], hi = v[Math.ceil(v.length * 0.98) - 1];
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08; return [+(lo - pad).toPrecision(6), +(hi + pad).toPrecision(6)];
}

async function validateCanvas(spec, { loadImage } = {}) {
  const errors = [], warnings = [];
  if (!spec || typeof spec !== 'object') return { ok: false, errors: ['spec must be an object'], warnings };
  const kind = String(spec.kind || '').toLowerCase();
  const out = { kind, title: str(spec.title, 120), caption: str(spec.caption, 300) };
  if (kind === 'graph' || kind === 'animation') {
    const math = getMath();
    const fns = (Array.isArray(spec.functions) ? spec.functions : []).map(f => (typeof f === 'string' ? { fn: f } : f)).filter(f => f && (f.fn || f.expr)).slice(0, kind === 'animation' ? 3 : 6);
    if (!fns.length) errors.push('functions must list at least one {fn}');
    let xr = Array.isArray(spec.x) && spec.x.length === 2 ? spec.x.map(num) : [-10, 10];
    if (!xr.every(Number.isFinite) || xr[0] >= xr[1]) { warnings.push('x range invalid, used [-10, 10]'); xr = [-10, 10]; }
    out.x = xr;
    const param = kind === 'animation' ? spec.param || {} : null;
    if (param) {
      const name = str(param.name || 'a', 12).replace(/[^a-zA-Z_]/g, '') || 'a';
      const from = num(param.from), to = num(param.to);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) errors.push('param needs numeric from and to');
      out.param = { name, from: Number.isFinite(from) ? from : 0, to: Number.isFinite(to) ? to : 1, frames: Math.round(clampN(param.frames, 2, 60, 30)) };
    }
    if (errors.length) return { ok: false, errors, warnings };
    const N = kind === 'animation' ? 200 : 400;
    out.functions = [];
    const allY = [];
    for (const f of fns) {
      const src = str(f.fn || f.expr, 200);
      try {
        if (param) {
          const frames = [];
          for (let k = 0; k < out.param.frames; k++) { const pv = out.param.from + (out.param.to - out.param.from) * k / (out.param.frames - 1); const ys = sampleFn(math, src, xr, N, { [out.param.name]: pv }); frames.push(ys); allY.push(...ys); }
          out.functions.push({ fn: src, label: str(f.label || src, 60), color: color(f.color, ['accent', 'blue', 'green'][out.functions.length % 3]), frames });
        } else {
          const ys = sampleFn(math, src, xr, N);
          if (!ys.some(y => y !== null)) { warnings.push(`${src}: no real values in this x range`); }
          allY.push(...ys);
          out.functions.push({ fn: src, label: str(f.label || src, 60), color: color(f.color, ['accent', 'blue', 'green', 'purple', 'orange', 'pink'][out.functions.length % 6]), ys });
        }
      } catch (e) { warnings.push(`${src}: ${e.message}`); }
    }
    if (!out.functions.length) return { ok: false, errors: ['none of the functions could be evaluated'], warnings };
    out.samples = N;
    let yr = Array.isArray(spec.y) && spec.y.length === 2 ? spec.y.map(num) : null;
    if (!yr || !yr.every(Number.isFinite) || yr[0] >= yr[1]) yr = autoRange(allY);
    out.y = yr;
    out.points = (Array.isArray(spec.points) ? spec.points : []).slice(0, 20).filter(p => p && Number.isFinite(num(p.x)) && Number.isFinite(num(p.y))).map(p => ({ x: num(p.x), y: num(p.y), label: str(p.label, 40), color: color(p.color, 'accent') }));
    out.xlabel = str(spec.xlabel || 'x', 30); out.ylabel = str(spec.ylabel || 'y', 30);
  } else if (kind === 'chart') {
    const chart = ['bar', 'line', 'pie'].includes(spec.chart) ? spec.chart : 'bar';
    const labels = (Array.isArray(spec.labels) ? spec.labels : []).slice(0, 50).map(l => str(l, 40));
    let series = (Array.isArray(spec.series) ? spec.series : []).slice(0, chart === 'pie' ? 1 : 6).map((s, i) => ({ name: str(s && s.name, 40), color: color(s && s.color, ['accent', 'blue', 'green', 'purple', 'orange', 'pink'][i % 6]), values: (Array.isArray(s && s.values) ? s.values : []).slice(0, 50).map(v => (Number.isFinite(num(v)) ? num(v) : null)) }));
    if (!series.length && Array.isArray(spec.values)) series = [{ name: '', color: 'accent', values: spec.values.slice(0, 50).map(v => (Number.isFinite(num(v)) ? num(v) : null)) }];
    if (!series.length || !series.some(s => s.values.some(v => v !== null))) errors.push('series needs numeric values');
    if (!labels.length && series.length) for (let i = 0; i < series[0].values.length; i++) labels.push(String(i + 1));
    for (const s of series) if (s.values.length !== labels.length) { warnings.push(`series "${s.name}" has ${s.values.length} values for ${labels.length} labels`); s.values = labels.map((_, i) => (s.values[i] ?? null)); }
    if (chart === 'pie' && series[0] && series[0].values.some(v => v !== null && v < 0)) errors.push('pie values must not be negative');
    Object.assign(out, { chart, labels, series, xlabel: str(spec.xlabel, 40), ylabel: str(spec.ylabel, 40) });
  } else if (kind === 'flow') {
    const nodes = []; const ids = new Set();
    for (const n of (Array.isArray(spec.nodes) ? spec.nodes : []).slice(0, 40)) {
      if (!n) continue; const id = str(n.id ?? n.label, 40); if (!id || ids.has(id)) { warnings.push(`node "${id}" missing or repeated, skipped`); continue; }
      ids.add(id); nodes.push({ id, label: str(n.label ?? n.id, 80), shape: ['box', 'round', 'diamond'].includes(n.shape) ? n.shape : 'box', color: color(n.color, 'accent') });
    }
    const edges = [];
    for (const e of (Array.isArray(spec.edges) ? spec.edges : []).slice(0, 80)) {
      if (!e) continue; const a = str(e.from, 40), b = str(e.to, 40);
      if (!ids.has(a) || !ids.has(b)) { warnings.push(`edge ${a} → ${b} names a missing node, skipped`); continue; }
      edges.push({ from: a, to: b, label: str(e.label, 40) });
    }
    if (!nodes.length) errors.push('nodes must list at least one {id, label}');
    Object.assign(out, { nodes, edges, direction: spec.direction === 'LR' ? 'LR' : 'TB' });
  } else if (kind === 'image') {
    const src = str(spec.src, 2000);
    if (!src) errors.push('src is required');
    else if (/^data:image\//.test(src)) out.src = src;
    else if (loadImage) { try { out.src = await loadImage(src); } catch (e) { errors.push(`couldn't load the image: ${e.message}`); } }
    else errors.push('images need a loader');
  } else errors.push(`kind must be graph, chart, flow, image or animation (got "${spec.kind}")`);
  return { ok: !errors.length, spec: errors.length ? undefined : out, errors, warnings };
}

// Local file or https URL -> data URL the renderer can show (the app's CSP allows data: images).
async function loadImage(src, base) {
  const MAX = 6 * 1024 * 1024;
  let buf, mime;
  if (/^https?:\/\//i.test(src)) {
    const r = await fetch(src, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    mime = (r.headers.get('content-type') || '').split(';')[0];
    buf = Buffer.from(await r.arrayBuffer());
  } else {
    let p = String(src).replace(/^file:\/\//, '').replace(/^~(?=$|[\\/])/, os.homedir());
    if (!path.isAbsolute(p) && base) p = path.join(base, p);
    buf = fs.readFileSync(p);
    const ext = path.extname(p).slice(1).toLowerCase();
    mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' }[ext] || '';
  }
  if (!/^image\//.test(mime)) throw new Error('not an image');
  if (buf.length > MAX) throw new Error('image is over 6 MB');
  let url = `data:${mime};base64,${buf.toString('base64')}`;
  try { url = require('./tools').shrinkImage(url); } catch {}
  return url;
}

// ---------------------------------------------------------------------------------------------
// Tools for a lane
// ---------------------------------------------------------------------------------------------
function buildStudyTools(agent) {
  const store = agent.store;
  const book = () => new Notebook(store.memoryDir || path.join(store.dir, 'memory'));
  return {
    async notebook_read(a) { return book().read(a || {}); },
    async notebook_update(a) {
      const { file, book: b } = book().update(a || {});
      if (agent.emit) agent.emit({ type: 'memory_changed' });
      return `Saved to the ${b.subject} notebook (${path.relative(store.memoryDir || store.dir, file).replace(/\\/g, '/')}): ${b.concepts.length} concepts, ${b.notation.length} symbols, ${b.colors.length} colours.`;
    },
    async math_check(a) { const r = await mathCheck(a); return mathText(r, a || {}); },
    async whiteboard_show(a) {
      const v = validateWhiteboard(a);
      if (!v.ok) return `Error: whiteboard spec is not valid: ${v.errors.join('; ')}${v.warnings.length ? `. Also: ${v.warnings.join('; ')}` : ''}`;
      return { text: `Shown in the chat as a whiteboard lesson "${v.spec.title}" with ${v.spec.steps.length} steps; it plays with captions. Don't repeat it; give the key point in a line or two.${v.warnings.length ? `\nWarnings: ${v.warnings.slice(0, 8).join('; ')}` : ''}`, card: { kind: 'whiteboard', spec: v.spec } };
    },
    async canvas_show(a) {
      const v = await validateCanvas(a, { loadImage: (s) => loadImage(s, store.workDir) });
      if (!v.ok) return `Error: canvas spec is not valid: ${v.errors.join('; ')}${v.warnings.length ? `. Also: ${v.warnings.join('; ')}` : ''}`;
      return { text: `Shown in the chat as a ${v.spec.kind} card${v.spec.title ? ` "${v.spec.title}"` : ''}. Don't describe it again; say what it shows in a line.${v.warnings.length ? `\nWarnings: ${v.warnings.slice(0, 8).join('; ')}` : ''}`, card: { kind: 'canvas', spec: v.spec } };
    },
  };
}

module.exports = { STUDY_SCHEMAS, STUDY_PROMPT, BASE_PROMPT, PARALLEL, label, buildStudyTools, Notebook, parseBook, formatBook, mathCheck, mathText, jsCheck, findPython, validateWhiteboard, validateCanvas, loadImage, tidyExpr, _resetPython: () => { pyCache = undefined; } };
