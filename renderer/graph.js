// Force-directed graph of the brain, like Obsidian's graph view.
// Notes are dots, [[links]] are lines, agents glow in their own color next to what they wrote.
// Use: const g = BrainGraph.mount(canvas, data, { onSelect, onOpen })
(function () {
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FOLDER_COLORS = ['#8ab4f8', '#81c995', '#c58af9', '#fdd663', '#78d9ec', '#f28b82', '#fcad70', '#a8c7fa'];

  function css(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }

  function mount(cv, data, opts = {}) {
    const ctx = cv.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    let W = 0;
    let H = 0;
    let colors = {};
    const readColors = () => {
      colors = { accent: css('--accent', '#8ab4f8'), text: css('--text', '#e8eaed'), muted: css('--muted', '#9aa0a6'), faint: css('--faint', '#5f6368'), line: css('--line', '#2a2c31'), bg: css('--bg', '#0d0e11') };
    };
    readColors();

    const folderColor = {};
    let fi = 0;
    const colorFor = (n) => {
      if (n.type === 'agent') return n.color;
      if (n.type === 'ghost') return colors.faint;
      const top = (n.folder || '').split('/')[0];
      if (!top) return colors.accent;
      if (top === 'activity') return colors.muted;
      if (!folderColor[top]) folderColor[top] = FOLDER_COLORS[(1 + fi++) % FOLDER_COLORS.length];
      return folderColor[top];
    };

    let nodes = [];
    let links = [];
    let byId = new Map();
    let adj = new Map();
    let alpha = 1;
    const view = { s: 1, x: 0, y: 0 };
    let hover = null;
    let selected = null;
    let drag = null;
    let filter = '';
    let born = performance.now();
    let dead = false;
    let particles = [];
    let fitted = false;

    function setData(d, keep) {
      const old = byId;
      const R = Math.sqrt(d.nodes.length + 1) * 34;
      nodes = d.nodes.map((n, i) => {
        const o = keep && old.get(n.id);
        const ang = i * 2.39996;
        const rad = R * Math.sqrt((i + 0.5) / d.nodes.length);
        return {
          ...n,
          x: o ? o.x : Math.cos(ang) * rad * (n.type === 'agent' ? 0.3 : 1),
          y: o ? o.y : Math.sin(ang) * rad * (n.type === 'agent' ? 0.3 : 1),
          vx: 0, vy: 0, deg: 0, born: o ? 0 : i,
        };
      });
      byId = new Map(nodes.map((n) => [n.id, n]));
      links = d.links.map((l) => ({ s: byId.get(l.source), t: byId.get(l.target), kind: l.kind || 'link' })).filter((l) => l.s && l.t);
      adj = new Map(nodes.map((n) => [n.id, new Set()]));
      for (const l of links) {
        l.s.deg++; l.t.deg++;
        adj.get(l.s.id).add(l.t.id);
        adj.get(l.t.id).add(l.s.id);
      }
      for (const n of nodes) {
        n.r = n.type === 'agent' ? 7.5 : n.type === 'ghost' ? 2.6 : 3.2 + Math.sqrt(n.deg) * 1.45;
        n.c = colorFor(n);
      }
      if (selected) selected = byId.get(selected.id) || null;
      if (!keep) born = performance.now();
      alpha = keep ? Math.max(alpha, 0.5) : 1;
    }

    function size() {
      const r = cv.getBoundingClientRect();
      W = r.width;
      H = r.height;
      cv.width = Math.max(1, W * dpr);
      cv.height = Math.max(1, H * dpr);
      if (!view.init) { view.x = W / 2; view.y = H / 2; view.init = true; }
    }

    // ---- physics ----
    function tick() {
      const n = nodes.length;
      const k = 2600 * alpha;
      for (let i = 0; i < n; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < n; j++) {
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let d2 = dx * dx + dy * dy;
          if (d2 > 250000) continue;
          if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
          const f = k / d2;
          const d = Math.sqrt(d2);
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
      }
      for (const l of links) {
        const dx = l.t.x - l.s.x;
        const dy = l.t.y - l.s.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const want = l.kind === 'wrote' ? 110 : 78;
        const f = ((d - want) / d) * 0.07 * alpha;
        l.s.vx += dx * f; l.s.vy += dy * f;
        l.t.vx -= dx * f; l.t.vy -= dy * f;
      }
      for (const a of nodes) {
        a.vx -= a.x * 0.007 * alpha;
        a.vy -= a.y * 0.007 * alpha;
        if (drag && drag.node === a) { a.vx = a.vy = 0; continue; }
        a.vx *= 0.58; a.vy *= 0.58;
        a.x += Math.max(-30, Math.min(30, a.vx));
        a.y += Math.max(-30, Math.min(30, a.vy));
      }
      alpha = Math.max(0, alpha * 0.988 - 0.0004);
    }

    // ---- drawing ----
    const sx = (x) => x * view.s + view.x;
    const sy = (y) => y * view.s + view.y;
    const focus = () => hover || selected;
    const matches = (n) => !filter || n.name.toLowerCase().includes(filter);

    function draw(now) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const f = focus();
      const near = f ? adj.get(f.id) : null;
      const lit = (n) => !f || n === f || near.has(n.id);

      // links
      ctx.lineWidth = Math.max(0.6, Math.min(1.4, view.s));
      for (const l of links) {
        const on = f && (l.s === f || l.t === f);
        const dim = (f && !on) || (filter && !(matches(l.s) && matches(l.t)));
        ctx.strokeStyle = on ? (f.type === 'agent' ? f.c : colors.accent) : l.kind === 'wrote' ? l.s.c : colors.muted;
        ctx.globalAlpha = on ? 0.85 : dim ? 0.04 : l.kind === 'wrote' ? 0.22 : 0.2;
        ctx.beginPath();
        ctx.moveTo(sx(l.s.x), sy(l.s.y));
        ctx.lineTo(sx(l.t.x), sy(l.t.y));
        ctx.stroke();
      }

      // flowing sparks along the focused node's links
      if (f && !REDUCED) {
        if (particles.length < 40 && Math.random() < 0.5) {
          const ls = links.filter((l) => l.s === f || l.t === f);
          if (ls.length) {
            const l = ls[(Math.random() * ls.length) | 0];
            particles.push({ l, p: 0, out: l.s === f, v: 0.008 + Math.random() * 0.012 });
          }
        }
        ctx.fillStyle = f.type === 'agent' ? f.c : colors.accent;
        particles = particles.filter((q) => (q.l.s === f || q.l.t === f) && (q.p += q.v) < 1);
        for (const q of particles) {
          const a = q.out ? q.l.s : q.l.t;
          const b = q.out ? q.l.t : q.l.s;
          ctx.globalAlpha = Math.sin(q.p * Math.PI) * 0.9;
          ctx.beginPath();
          ctx.arc(sx(a.x + (b.x - a.x) * q.p), sy(a.y + (b.y - a.y) * q.p), 1.6, 0, 6.29);
          ctx.fill();
        }
      } else particles = [];

      // nodes
      const t = now - born;
      for (const n of nodes) {
        const grow = REDUCED ? 1 : Math.max(0, Math.min(1, (t - n.born * 9) / 420));
        if (grow <= 0) continue;
        const ease = 1 - Math.pow(1 - grow, 3);
        const r = n.r * Math.max(0.6, Math.min(1.8, Math.sqrt(view.s))) * (grow < 1 ? ease * (1 + 0.25 * Math.sin(grow * Math.PI)) : 1);
        const x = sx(n.x);
        const y = sy(n.y);
        if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
        const dim = (f && !lit(n)) || (filter && !matches(n));
        ctx.globalAlpha = dim ? 0.13 : 1;
        if (n.type === 'agent' || n === f || (filter && matches(n))) {
          const pulse = REDUCED ? 0 : (Math.sin(now / 600 + n.born) + 1) / 2;
          ctx.globalAlpha = dim ? 0.08 : 0.16 + pulse * 0.12;
          ctx.fillStyle = n.c;
          ctx.beginPath();
          ctx.arc(x, y, r * (2.1 + pulse * 0.5), 0, 6.29);
          ctx.fill();
          ctx.globalAlpha = dim ? 0.13 : 1;
        }
        if (n.type === 'ghost') {
          ctx.strokeStyle = n.c;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 6.29);
          ctx.stroke();
        } else {
          ctx.fillStyle = n.c;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, 6.29);
          ctx.fill();
        }
        if (n === selected) {
          ctx.strokeStyle = colors.text;
          ctx.lineWidth = 1.5;
          ctx.globalAlpha = 0.9;
          ctx.beginPath();
          ctx.arc(x, y, r + 3.5, 0, 6.29);
          ctx.stroke();
        }
        n.sr = r;
      }

      // labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const n of nodes) {
        const show = n === f || (f && near.has(n.id)) || n.type === 'agent' || (filter && matches(n)) ||
          view.s > 1.35 || (view.s > 0.8 && n.deg >= 3);
        if (!show) continue;
        const dim = (f && !lit(n)) || (filter && !matches(n));
        if (dim && n !== f) continue;
        const x = sx(n.x);
        const y = sy(n.y) + (n.sr || n.r) + 4;
        ctx.font = `${n === f ? 600 : n.type === 'agent' ? 600 : 500} ${n === f ? 12.5 : 11.5}px Inter, "Segoe UI", system-ui, sans-serif`;
        ctx.globalAlpha = n === f ? 1 : n.type === 'ghost' ? 0.55 : 0.85;
        ctx.fillStyle = colors.bg;
        const label = n.name.length > 34 ? n.name.slice(0, 33) + '…' : n.name;
        ctx.lineWidth = 3;
        ctx.strokeStyle = colors.bg;
        ctx.strokeText(label, x, y);
        ctx.fillStyle = n.type === 'agent' ? n.c : colors.text;
        ctx.fillText(label, x, y);
      }
      ctx.globalAlpha = 1;
    }

    function loop(now) {
      if (dead || !cv.isConnected) { dead = true; ro.disconnect(); return; }
      if (alpha > 0.002) { tick(); if (alpha > 0.3) tick(); }
      // Frame everything once the layout has mostly settled.
      if (!fitted && alpha < 0.12 && api) { fitted = true; api.fit(); }
      draw(now);
      requestAnimationFrame(loop);
    }

    // ---- interaction ----
    const world = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left - view.x) / view.s, y: (e.clientY - r.top - view.y) / view.s, px: e.clientX - r.left, py: e.clientY - r.top };
    };
    const hit = (p) => {
      let best = null;
      let bd = Infinity;
      for (const n of nodes) {
        const d = Math.hypot(n.x - p.x, n.y - p.y);
        const lim = ((n.sr || n.r) + 5) / view.s;
        if (d < lim && d < bd) { best = n; bd = d; }
      }
      return best;
    };
    cv.addEventListener('mousemove', (e) => {
      const p = world(e);
      if (drag) {
        if (drag.node) { drag.node.x = p.x; drag.node.y = p.y; alpha = Math.max(alpha, 0.25); } else { view.x = drag.vx + (p.px - drag.px); view.y = drag.vy + (p.py - drag.py); }
        drag.moved = drag.moved || Math.hypot(p.px - drag.px, p.py - drag.py) > 3;
        return;
      }
      const h = hit(p);
      if (h !== hover) { hover = h; cv.style.cursor = h ? 'pointer' : 'grab'; if (opts.onHover) opts.onHover(h); }
    });
    cv.addEventListener('mousedown', (e) => {
      const p = world(e);
      drag = { node: hit(p), px: p.px, py: p.py, vx: view.x, vy: view.y, moved: false };
      if (!drag.node) cv.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', function up() {
      if (dead) { window.removeEventListener('mouseup', up); return; }
      if (!drag) return;
      const d = drag;
      drag = null;
      cv.style.cursor = hover ? 'pointer' : 'grab';
      if (!d.moved) {
        selected = d.node;
        if (opts.onSelect) opts.onSelect(selected);
      }
    });
    cv.addEventListener('dblclick', (e) => { const n = hit(world(e)); if (n && opts.onOpen) opts.onOpen(n); });
    cv.addEventListener('mouseleave', () => { if (!drag && hover) { hover = null; if (opts.onHover) opts.onHover(null); } });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = world(e);
      const s = Math.max(0.2, Math.min(4, view.s * Math.exp(-e.deltaY * 0.0015)));
      view.x = p.px - p.x * s;
      view.y = p.py - p.y * s;
      view.s = s;
    }, { passive: false });

    const ro = new ResizeObserver(() => size());
    ro.observe(cv);
    size();
    setData(data);
    requestAnimationFrame(loop);

    const api = {
      setData: (d) => setData(d, true),
      setFilter: (q) => { filter = String(q || '').toLowerCase().trim(); },
      select: (id) => { selected = byId.get(id) || null; return selected; },
      clearSelection: () => { selected = null; },
      recolor: () => { readColors(); for (const n of nodes) n.c = colorFor(n); },
      reheat: () => { alpha = 1; },
      fit: () => {
        if (!nodes.length) return;
        const xs = nodes.map((n) => n.x);
        const ys = nodes.map((n) => n.y);
        const w = Math.max(...xs) - Math.min(...xs) + 120;
        const h = Math.max(...ys) - Math.min(...ys) + 120;
        const s = Math.max(0.25, Math.min(2, Math.min(W / w, H / h)));
        const target = { s, x: W / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * s, y: H / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * s };
        const from = { ...view };
        const t0 = performance.now();
        const step = (t) => {
          const p = Math.min(1, (t - t0) / 600);
          const e = 1 - Math.pow(1 - p, 3);
          view.s = from.s + (target.s - from.s) * e;
          view.x = from.x + (target.x - from.x) * e;
          view.y = from.y + (target.y - from.y) * e;
          if (p < 1 && !dead) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      },
      zoom: (k) => { const cx = W / 2; const cy = H / 2; const wx = (cx - view.x) / view.s; const wy = (cy - view.y) / view.s; view.s = Math.max(0.2, Math.min(4, view.s * k)); view.x = cx - wx * view.s; view.y = cy - wy * view.s; },
      folders: () => ({ ...folderColor }),
      destroy: () => { dead = true; },
    };
    return api;
  }

  window.BrainGraph = { mount };
})();
