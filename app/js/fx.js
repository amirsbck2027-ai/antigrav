// Drift background: the glyph field, the pixel mascots (Ember and Iris) and their hearts.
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
    // The still letters live on a second canvas that only changes where a letter flips,
    // so each frame is one copy plus the falling drops (it used to redraw every letter).
    const bg = document.createElement('canvas');
    const bx = bg.getContext('2d');
    const font = `11px ${getComputedStyle(document.documentElement).getPropertyValue('--mono') || 'monospace'}`;
    const cellAt = (i) => {
      const g = grid[i];
      const x = (i % cols) * cell * 0.72;
      const y = Math.floor(i / cols) * cell;
      bx.clearRect(x - 1, y - 1, cell * 0.72 + 2, cell + 1);
      if (!g) return;
      bx.globalAlpha = g.a;
      bx.fillText(g.c, x, y);
    };
    const paintBg = () => {
      bx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bx.clearRect(0, 0, w, h);
      bx.font = font; bx.textBaseline = 'top'; bx.fillStyle = tint;
      for (let i = 0; i < grid.length; i++) if (grid[i]) cellAt(i);
      bx.globalAlpha = 1;
    };
    const size = () => {
      w = cv.clientWidth; h = cv.clientHeight;
      cv.width = Math.max(1, w * dpr); cv.height = Math.max(1, h * dpr);
      bg.width = cv.width; bg.height = cv.height;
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
      paintBg();
    };
    size();
    const speed = { off: 0, subtle: 0.4, standard: 1, ultra: 1.8 }[motion] ?? 1;
    const onResize = () => size();
    window.addEventListener('resize', onResize);
    let last = 0;
    const frame = (t) => {
      if (run !== runId || !cv.isConnected) { window.removeEventListener('resize', onResize); return; }
      // About 10 frames a second, and none while the window is hidden.
      if ((t - last < 100 || document.hidden) && speed) { requestAnimationFrame(frame); return; }
      last = t;
      const flips = Math.round(grid.length * 0.004 * speed);
      bx.font = font; bx.textBaseline = 'top'; bx.fillStyle = tint;
      for (let k = 0; k < flips; k++) {
        const i = (Math.random() * grid.length) | 0;
        const g = grid[i];
        if (g) { g.c = GLYPHS[(Math.random() * GLYPHS.length) | 0]; cellAt(i); }
      }
      bx.globalAlpha = 1;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(bg, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = font;
      ctx.textBaseline = 'top';
      ctx.fillStyle = tint;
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
    return { recolor() { tint = color(); paintBg(); } };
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
    return `<div class="mascots" id="mascots" aria-hidden="true"><span class="m ember" title="Ember">${sprite('ember')}</span><span class="m iris" title="Iris">${sprite('iris')}</span></div>`;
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

  window.Fx = { glyphs, mascots, heart, sprite };
})();
