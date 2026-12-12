// Background and decoration: the glyph field, the pixel mascots and their hearts.
/* global window, document, requestAnimationFrame, getComputedStyle */
(function () {
  const GLYPHS = 'アイウエオカキクケコサシスセソタチツテトナニヌネノ0123456789ABCDEFabcdef<>/{}[]=+*#$%&_:;.';
  let runId = 0;

  // A dim field of code glyphs that drift and flicker, brightest near the top,
  // with a few faint falling streaks. Speed follows the motion level.
  function glyphs(cv, { motion = 'standard', on = true } = {}) {
    const run = ++runId;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!on) { ctx.clearRect(0, 0, cv.width, cv.height); return; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cell = 13;
    let w = 0, h = 0, cols = 0, rows = 0, grid = [], drops = [];
    const color = () => getComputedStyle(document.documentElement).getPropertyValue('--glyph').trim() || '#8ab4f8';
    let tint = color();
    const size = () => {
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = Math.max(1, w * dpr); cv.height = Math.max(1, h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cols = Math.ceil(w / (cell * 0.72)); rows = Math.ceil(h / cell);
      grid = Array.from({ length: cols * rows }, (_, i) => {
        const y = Math.floor(i / cols) / rows;
        const x = (i % cols) / cols;
        // Denser and brighter at the top, thinning out toward the bottom-left.
        const keep = Math.random() < (0.62 - y * 0.55) * (0.55 + x * 0.6);
        return keep ? { c: GLYPHS[(Math.random() * GLYPHS.length) | 0], a: 0.04 + Math.random() * 0.11 * (1 - y) } : null;
      });
      drops = Array.from({ length: Math.ceil(cols / 9) }, () => ({ x: (Math.random() * cols) | 0, y: Math.random() * rows, v: 0.08 + Math.random() * 0.18 }));
    };
    size();
    const speed = { off: 0, subtle: 0.4, standard: 1, ultra: 1.8 }[motion] ?? 1;
    const onResize = () => size();
    window.addEventListener('resize', onResize);
    let last = 0;
    const frame = (t) => {
      if (run !== runId || !cv.isConnected) { window.removeEventListener('resize', onResize); return; }
      if (t - last < 66 && speed) { requestAnimationFrame(frame); return; }
      last = t;
      ctx.clearRect(0, 0, w, h);
      ctx.font = `11px ${getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace'}`;
      ctx.textBaseline = 'top';
      ctx.fillStyle = tint;
      const flips = Math.round(grid.length * 0.004 * speed);
      for (let k = 0; k < flips; k++) {
        const g = grid[(Math.random() * grid.length) | 0];
        if (g) g.c = GLYPHS[(Math.random() * GLYPHS.length) | 0];
      }
      for (let i = 0; i < grid.length; i++) {
        const g = grid[i];
        if (!g) continue;
        ctx.globalAlpha = g.a;
        ctx.fillText(g.c, (i % cols) * cell * 0.72, Math.floor(i / cols) * cell);
      }
      for (const d of drops) {
        d.y += d.v * speed;
        if (d.y > rows + 8) { d.y = -4; d.x = (Math.random() * cols) | 0; }
        for (let k = 0; k < 7; k++) {
          const r = Math.floor(d.y) - k;
          if (r < 0 || r >= rows) continue;
          ctx.globalAlpha = (0.24 - k * 0.032) * (1 - r / rows);
          ctx.fillText(GLYPHS[(r * 7 + d.x) % GLYPHS.length], d.x * cell * 0.72, r * cell);
        }
      }
      ctx.globalAlpha = 1;
      if (speed) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return { recolor() { tint = color(); } };
  }

  // Original pixel sprites. '#' body, 'o' eye, 'h' highlight.
  const SPRITES = {
    ember: { color: '#e8774f', hi: '#ffb08f', map: ['..#####..', '.#hh####.', '##o###o##', '#########', '#########', '.#.#.#.#.'] },
    iris: { color: '#8f7cf0', hi: '#c4b8ff', map: ['#.......#', '##.....##', '#h#######', '##o###o##', '#########', '#########', '.#.....#.'] },
  };
  function sprite(name, px = 3) {
    const s = SPRITES[name];
    const h = s.map.length;
    const w = s.map[0].length;
    let rects = '';
    s.map.forEach((row, y) => [...row].forEach((c, x) => {
      if (c === '.') return;
      const fill = c === 'o' ? '#141018' : c === 'h' ? s.hi : s.color;
      rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${fill}"/>`;
    }));
    return `<svg class="sprite ${name}" width="${w * px}" height="${h * px}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">${rects}</svg>`;
  }
  function mascots() {
    return `<div class="mascots" id="mascots"><span class="m ember" title="Ember">${sprite('ember')}</span><span class="m iris" title="Iris">${sprite('iris')}</span></div>`;
  }
  const HEART = '<svg width="10" height="9" viewBox="0 0 5 4.5" shape-rendering="crispEdges"><path fill="#ff5c7a" d="M0 1h1V0h1v1h1V0h1v1h1v1H4v1H3v1H2V3H1V2H0z"/></svg>';
  function heart(which) {
    const box = document.getElementById('mascots');
    if (!box) return;
    const m = box.querySelector(which ? `.m.${which}` : '.m');
    if (!m) return;
    const h = document.createElement('span');
    h.className = 'heart';
    h.innerHTML = HEART;
    m.appendChild(h);
    setTimeout(() => h.remove(), 1400);
  }

  window.Prism = { glyphs, mascots, heart, sprite };
})();
