// Small, safe markdown renderer. Escapes all HTML first.
(function () {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Links and file paths. Agents write links like [app.tsx](file:///C:/Users/me/proj/app/(tabs)/app.tsx),
  // with brackets inside the address, and long raw paths. Show just the file's name as a chip.
  const PATH_ABS = /^(file:\/\/\/?|[A-Za-z]:[\\/]|\/(Users|home|mnt|tmp|var|opt|private)\/|~\/)/;
  function fileName(p) {
    let s = p.replace(/^file:\/\/\/?/, '');
    try { s = decodeURIComponent(s); } catch {}
    let line = '';
    const m = /(?:#L|:)(\d+)(?:[-:]\d+)?$/.exec(s);
    if (m && !/^[A-Za-z]:$/.test(s.slice(0, m.index))) { line = m[1]; s = s.slice(0, m.index); }
    const name = s.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || s;
    return { name, line, full: s };
  }
  function fileChip(path, label) {
    const f = fileName(path);
    const show = label && label !== path && !PATH_ABS.test(label) ? label : f.name + (f.line ? `:${f.line}` : '');
    return `<span class="md-file" data-openfile="${f.full}" title="${f.full}"><i></i>${show}</span>`;
  }
  function isUrl(u) { return /^https?:\/\//i.test(u); }

  // Finds [label](target) with balanced brackets in the target. Returns HTML with links done.
  function links(s, stash, put) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('[', i);
      if (open < 0) { out += s.slice(i); break; }
      const img = open > 0 && s[open - 1] === '!';
      let depth = 0;
      let close = -1;
      for (let j = open; j < s.length; j++) {
        if (s[j] === '[') depth++;
        else if (s[j] === ']') { depth--; if (!depth) { close = j; break; } }
      }
      if (close < 0 || s[close + 1] !== '(') { out += s.slice(i, open + 1); i = open + 1; continue; }
      let d = 0;
      let end = -1;
      for (let j = close + 1; j < s.length; j++) {
        if (s[j] === '(') d++;
        else if (s[j] === ')') { d--; if (!d) { end = j; break; } }
      }
      if (end < 0) { out += s.slice(i, open + 1); i = open + 1; continue; }
      const label = s.slice(open + 1, close);
      const target = s.slice(close + 2, end).trim().replace(/\s+&quot;[^&]*&quot;$/, '');
      out += s.slice(i, img ? open - 1 : open);
      if (img) {
        out += put(/^data:image\//.test(target) ? `<img class="md-pic" src="${target}" alt="${label}">` : `<button class="m-img md" data-img="${target}" data-openfile="${target}" title="${label || target}"><span class="ph"></span></button>`);
      } else if (isUrl(target)) {
        out += put(`<a href="${target}" target="_blank" rel="noopener">${inline(label, true)}</a>`);
      } else if (/^(mailto:|#)/.test(target) || /^\w+:/.test(target) && !/^file:/.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) {
        out += label; // other link kinds: keep the words only
      } else {
        out += put(fileChip(target, label.replace(/<[^>]+>/g, '').replace(/^`|`$/g, '')));
      }
      i = end + 1;
    }
    return out;
  }

  function inline(s, noLinks) {
    const stash = [];
    const put = (html) => `\u0000${stash.push(html) - 1}\u0000`;
    // Code first, so nothing inside it is touched. A code span that is only an absolute path becomes a chip.
    s = s.replace(/`([^`]+)`/g, (_, c) => put(PATH_ABS.test(c) && !/\s/.test(c) ? fileChip(c) : /^https?:\/\/\S+$/.test(c) ? `<a href="${c}" target="_blank" rel="noopener">${c.replace(/^https?:\/\//, '').replace(/\.git$/, '')}</a>` : `<code>${c}</code>`));
    if (!noLinks) {
      s = links(s, stash, put);
      // Bare file addresses and long Windows paths in the words.
      s = s.replace(/file:\/\/\/?[^\s<>"'\u0000]+[^\s<>"'.,;:)\u0000]/g, (m) => put(fileChip(m)));
      s = s.replace(/(^|[\s(])([A-Za-z]:[\\/][^\s<>"'\u0000]+[^\s<>"'.,;:)\u0000])/g, (_, pre, m) => pre + put(fileChip(m)));
      s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>"'\u0000]+[^\s<>"'.,;:)\u0000])/g, (_, pre, u) => pre + put(`<a href="${u}" target="_blank" rel="noopener">${u.replace(/^https?:\/\//, '').replace(/\.git$/, '')}</a>`));
    }
    s = s
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[\s(])_([^_]+)_(?=[\s).,]|$)/g, '$1<em>$2</em>')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, label) => `<a class="wikilink" data-wiki="${t.trim()}">${label || t}</a>`);
    for (let k = 0; k < 3 && s.includes('\u0000'); k++) s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[+n]);
    return s;
  }

  function md(src) {
    const lines = esc(src || '').split('\n');
    const out = [];
    let i = 0;
    let para = [];
    const flush = () => {
      if (para.length) out.push(`<p>${inline(para.join('<br>'))}</p>`);
      para = [];
    };
    while (i < lines.length) {
      const l = lines[i];
      const fence = /^```(\S*)/.exec(l);
      if (fence) {
        flush();
        const code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++;
        // An AI's offer to start a dev server: a button, since it must run in a terminal, not in the AI.
        const run = (fence[1] === 'drift-run' || fence[1] === 'hivemind-run') && code.map((x) => x.trim()).find(Boolean);
        if (run) {
          out.push(`<div class="md-run"><span class="md-run-ic"></span><code>${run}</code><button class="md-run-go" data-run="${run}">Run</button></div>`);
          continue;
        }
        out.push(`<pre class="code"><div class="code-lang"><span>${fence[1] || 'code'}</span><button class="code-copy" data-codecopy="1">Copy</button></div><code>${code.join('\n')}</code></pre>`);
        continue;
      }
      const hd = /^(#{1,4})\s+(.*)/.exec(l);
      if (hd) { flush(); out.push(`<h${hd[1].length + 1}>${inline(hd[2])}</h${hd[1].length + 1}>`); i++; continue; }
      if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
        flush();
        const ordered = /^\s*\d+\./.test(l);
        const items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
          let item = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '');
          item = item.replace(/^\[ \]\s*/, '☐ ').replace(/^\[x\]\s*/i, '☑ ');
          items.push(`<li>${inline(item)}</li>`);
          i++;
        }
        out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
        continue;
      }
      if (/^&gt;\s?/.test(l)) { flush(); out.push(`<blockquote>${inline(l.replace(/^&gt;\s?/, ''))}</blockquote>`); i++; continue; }
      if (!l.trim()) { flush(); i++; continue; }
      para.push(l);
      i++;
    }
    flush();
    return out.join('');
  }

  window.md = md;
  window.esc = esc;
})();
