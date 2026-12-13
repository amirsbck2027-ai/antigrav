/* global S, $, $$, esc, icon, setting, saveSettings, toast, fail, hive, askBox, modal, closeModal */
// Themes: a handful of colours that drive the whole look. Presets, your own saved ones,
// and a small editor in Settings → Appearance. Colours apply live as you pick them.

const THEMES = [
  { name: 'Drift', theme: null },
  { name: 'Midnight', theme: { accent: '#8ab4f8', bg: '#05070d', surface: '#0c111c', text: '#e6ebf5', g1: '#4f7cff', g2: '#7b61ff', g3: '#00b3ff', g4: '#36d6c3' } },
  { name: 'Graphite', theme: { accent: '#e8e8ea', bg: '#0c0c0d', surface: '#151517', text: '#ededee', g1: '#9a9aa2', g2: '#c9c9cf', g3: '#6f6f76', g4: '#b4b4bb' } },
  { name: 'Forest', theme: { accent: '#86d9a3', bg: '#060e0a', surface: '#0d1913', text: '#e4efe8', g1: '#2fa36b', g2: '#77c66e', g3: '#d9c65c', g4: '#3aa7a0' } },
  { name: 'Ember', theme: { accent: '#ffb38a', bg: '#0e0806', surface: '#1a0f0b', text: '#f3e9e4', g1: '#ff6b4a', g2: '#ff9f43', g3: '#ffd166', g4: '#ef476f' } },
  { name: 'Rosé', theme: { accent: '#f5a3c7', bg: '#0d090c', surface: '#181116', text: '#f2e8ee', g1: '#f28ab2', g2: '#c38bf2', g3: '#8ab4f8', g4: '#f6c177' } },
];
const T_DEFAULT = { accent: '#8ab4f8', bg: '#070708', surface: '#101013', text: '#ececef', g1: '#4285f4', g2: '#a274f5', g3: '#ea4335', g4: '#34a853' };
const T_KEYS = [['accent', 'Accent'], ['bg', 'Background'], ['surface', 'Panels'], ['text', 'Text'], ['g1', 'Glow 1'], ['g2', 'Glow 2'], ['g3', 'Glow 3'], ['g4', 'Glow 4']];

const hexRgb = (h) => { const n = parseInt(String(h).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgba = (h, a) => `rgba(${hexRgb(h).join(', ')}, ${a})`;
const lum = (h) => { const [r, g, b] = hexRgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

// Sets the colour variables. null brings back the built-in Drift look.
function applyTheme(t) {
  const r = document.documentElement.style;
  const keys = ['--accent', '--accent-ink', '--accent-soft', '--bg', '--bg-2', '--surface', '--text', '--text-2', '--blue', '--violet', '--red', '--yellow', '--green', '--g-grad', '--g-conic', '--glyph', '--a1', '--a2', '--a3', '--a4'];
  keys.forEach((k) => r.removeProperty(k));
  document.documentElement.dataset.theme = t ? 'custom' : '';
  if (!t) return;
  const x = { ...T_DEFAULT, ...t };
  r.setProperty('--accent', x.accent);
  r.setProperty('--accent-ink', lum(x.accent) > 0.4 ? '#0a0a0b' : '#ffffff');
  r.setProperty('--accent-soft', rgba(x.accent, 0.12));
  r.setProperty('--bg', x.bg);
  r.setProperty('--bg-2', x.bg);
  r.setProperty('--surface', rgba(x.surface, 0.82));
  r.setProperty('--text', x.text);
  r.setProperty('--text-2', rgba(x.text, 0.8));
  r.setProperty('--blue', x.g1);
  r.setProperty('--violet', x.g2);
  r.setProperty('--red', x.g3);
  r.setProperty('--yellow', x.g3);
  r.setProperty('--green', x.g4);
  r.setProperty('--glyph', x.g1);
  r.setProperty('--g-grad', `linear-gradient(90deg, ${x.g1}, ${x.g2} 35%, ${x.g3} 65%, ${x.g4})`);
  r.setProperty('--g-conic', `conic-gradient(from var(--spin, 0deg), ${x.g1}, ${x.g2}, ${x.g3}, ${x.g4}, ${x.g1})`);
  r.setProperty('--a1', rgba(x.g1, 0.55));
  r.setProperty('--a2', rgba(x.g2, 0.45));
  r.setProperty('--a3', rgba(x.g3, 0.28));
  r.setProperty('--a4', rgba(x.g4, 0.3));
}

const themeSwatch = (t) => { const x = { ...T_DEFAULT, ...(t || {}) }; return `<i class="th-sw" style="background:${x.bg}"><i style="background:linear-gradient(90deg, ${x.g1}, ${x.g2}, ${x.g3}, ${x.g4})"></i><b style="background:${x.accent}"></b></i>`; };
const sameTheme = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

function themeHtml() {
  const cur = setting('theme') || null;
  const mine = setting('themes') || [];
  const x = { ...T_DEFAULT, ...(cur || {}) };
  const chip = (t, i, own) => `<button class="th-chip ${sameTheme(t.theme, cur) ? 'on' : ''}" data-th="${own ? 'm' : 'p'}${i}">${themeSwatch(t.theme)}<span>${esc(t.name)}</span>${own ? `<span class="th-x" data-thdel="${i}" title="Delete">${icon('x', 11)}</span>` : ''}</button>`;
  return `<div class="th-list">${THEMES.map((t, i) => chip(t, i, false)).join('')}${mine.map((t, i) => chip(t, i, true)).join('')}</div>
    <div class="th-edit">${T_KEYS.map(([k, l]) => `<label class="th-col"><input type="color" data-tk="${k}" value="${x[k]}"><span>${l}</span></label>`).join('')}</div>
    <div class="th-acts"><button class="btn sm" id="thSave">${icon('plus', 13)}Save as theme</button><button class="btn sm ghost" id="thCopy">${icon('copy', 13)}Copy</button><button class="btn sm ghost" id="thPaste">${icon('download', 13)}Paste</button><span class="grow"></span><button class="btn sm ghost" id="thReset">Reset</button></div>`;
}

function wireTheme(root, redraw) {
  const box = $('#themeBox', root);
  if (!box) return;
  const cur = () => ({ ...T_DEFAULT, ...(setting('theme') || {}) });
  let live = null;
  box.addEventListener('input', (e) => {
    const k = e.target.dataset.tk;
    if (!k) return;
    live = { ...(live || cur()), [k]: e.target.value };
    applyTheme(live);
  });
  box.addEventListener('change', (e) => {
    if (!e.target.dataset.tk || !live) return;
    const t = live;
    live = null;
    saveSettings({ theme: t }).then(redraw);
  });
  box.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-thdel]');
    if (del) {
      e.stopPropagation();
      const list = (setting('themes') || []).filter((_, i) => i !== +del.dataset.thdel);
      return saveSettings({ themes: list }).then(redraw);
    }
    const c = e.target.closest('[data-th]');
    if (c) {
      const id = c.dataset.th;
      const t = id[0] === 'p' ? THEMES[+id.slice(1)] : (setting('themes') || [])[+id.slice(1)];
      if (t) return saveSettings({ theme: t.theme }).then(redraw);
    }
    if (e.target.closest('#thSave')) {
      const n = await askBox('Save theme', 'Name', '', 'Save');
      if (!n) return;
      const list = (setting('themes') || []).filter((t) => t.name !== n).concat([{ name: n.slice(0, 30), theme: cur() }]).slice(-12);
      return saveSettings({ themes: list, theme: cur() }).then(redraw);
    }
    if (e.target.closest('#thCopy')) return hive.copy(JSON.stringify(cur())).then(() => toast('Theme copied. Share it as text.'));
    if (e.target.closest('#thPaste')) {
      const v = await askBox('Paste a theme', 'Theme text', '', 'Use it');
      if (!v) return;
      try {
        const t = JSON.parse(v);
        const ok = Object.fromEntries(Object.entries(t).filter(([k, c]) => T_KEYS.some((x) => x[0] === k) && /^#[0-9a-f]{6}$/i.test(c)));
        if (!Object.keys(ok).length) throw new Error('No colours in that text.');
        return saveSettings({ theme: { ...T_DEFAULT, ...ok } }).then(redraw);
      } catch (er) { return fail(er.message.includes('JSON') ? new Error('That is not a theme.') : er); }
    }
    if (e.target.closest('#thReset')) return saveSettings({ theme: null }).then(redraw);
  });
}
