// Small, safe markdown renderer (escapes all HTML first).
(function () {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
    s = esc(s);
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
    return s;
  }

  // v14-C start: maths. $...$, $$...$$, \(...\) and \[...\] are lifted out before markdown runs
  // (outside code fences and `inline code`), then rendered with KaTeX into the finished HTML.
  function liftMath(src, store) {
    const put = (tex, display) => { store.push({ tex, display }); const ph = `\u0001${store.length - 1}\u0001`; return display ? `\n\n${ph}\n\n` : ph; };
    const chunk = (t) => {
      const codes = [];
      t = t.replace(/`[^`\n]+`/g, (m) => { codes.push(m); return `\u0002${codes.length - 1}\u0002`; });
      t = t.replace(/\$\$([\s\S]+?)\$\$/g, (_, x) => put(x.trim(), true));
      t = t.replace(/\\\[([\s\S]+?)\\\]/g, (_, x) => put(x.trim(), true));
      t = t.replace(/\\\(([\s\S]+?)\\\)/g, (_, x) => put(x.trim(), false));
      t = t.replace(/(^|[^\\$])\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<![\s\\])\$(?![\d$])/g, (_, pre, x) => pre + put(x, false));
      t = t.replace(/\\\$/g, '$');
      return t.replace(/\u0002(\d+)\u0002/g, (_, i) => codes[+i]);
    };
    const lines = src.split('\n'); let out = [], buf = [], fence = false;
    for (const l of lines) {
      if (/^```/.test(l)) { if (!fence) { out.push(chunk(buf.join('\n'))); buf = []; out.push(l); fence = true; } else { out.push(l); fence = false; } continue; }
      fence ? out.push(l) : buf.push(l);
    }
    if (buf.length) out.push(chunk(buf.join('\n')));
    return out.join('\n');
  }
  function mathHTML(m) {
    try { if (window.katex) return window.katex.renderToString(m.tex, { displayMode: m.display, throwOnError: false, strict: 'ignore', output: 'html' }); } catch {}
    return `<code class="math-raw">${esc(m.display ? `$$${m.tex}$$` : `$${m.tex}$`)}</code>`;
  }
  function render(md) {
    const maths = [];
    const out = renderBlocks(liftMath(String(md || '').replace(/\r/g, ''), maths));
    if (!maths.length) return out;
    return out.replace(/<p>\u0001(\d+)\u0001<\/p>/g, (all, i) => (maths[+i].display ? `<div class="math-block">${mathHTML(maths[+i])}</div>` : all))
      .replace(/\u0001(\d+)\u0001/g, (_, i) => (maths[+i].display ? `<span class="math-block">${mathHTML(maths[+i])}</span>` : mathHTML(maths[+i])));
  }
  // v14-C end
  function renderBlocks(md) {
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    let html = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^```(\w*)/);
      if (fence) {
        const lang = fence[1];
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
        i++;
        html += `<div class="code"><div class="code-head"><span>${esc(lang || 'code')}</span><button class="copy">Copy</button></div><pre><code>${esc(buf.join('\n'))}</code></pre></div>`;
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const row = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
        const head = row(line);
        i += 2;
        let body = '';
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { body += '<tr>' + row(lines[i]).map(c => `<td>${c}</td>`).join('') + '</tr>'; i++; }
        html += `<div class="table"><table><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
        continue;
      }
      const h = line.match(/^(#{1,4})\s+(.*)/);
      if (h) { html += `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`; i++; continue; }
      if (/^\s*[-*]\s+/.test(line)) {
        html += '<ul>';
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { html += `<li>${inline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`; i++; }
        html += '</ul>';
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        html += '<ol>';
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { html += `<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`; i++; }
        html += '</ol>';
        continue;
      }
      if (/^>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
        html += `<blockquote>${inline(buf.join(' '))}</blockquote>`;
        continue;
      }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { html += '<hr/>'; i++; continue; }
      if (!line.trim()) { i++; continue; }
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*[-*]\s|\s*\d+[.)]\s|>|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
      html += `<p>${buf.map(inline).join('<br/>')}</p>`;
    }
    return html;
  }
  window.renderMarkdown = render;
})();
