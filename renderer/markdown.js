// Small, safe markdown renderer. Escapes all HTML first.
(function () {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s) {
    return s
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => (/^data:image\//.test(src) ? `<img class="md-pic" src="${src}" alt="${alt}">` : `<button class="m-img md" data-img="${src}" data-openfile="${src}" title="${alt || src}"><span class="ph"></span></button>`))
      .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[\s(])_([^_]+)_(?=[\s).,]|$)/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank">$1</a>')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, label) => `<a class="wikilink" data-wiki="${t.trim()}">${label || t}</a>`);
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
