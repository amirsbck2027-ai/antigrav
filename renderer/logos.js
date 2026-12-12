/* Provider marks. Small hand-drawn SVGs so each account shows what it is at a glance. */
(() => {
  let n = 0;
  const uid = () => `lg${++n}`;

  // Claude: a warm spark of uneven rays.
  function claude() {
    const rays = [];
    const len = [10.4, 7.6, 9.6, 8.2, 10.8, 7.2, 9.8, 8.4, 10.2, 7.8, 9.2, 8.8];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.12;
      const r0 = 2.2, r1 = len[i];
      const x0 = 12 + Math.cos(a) * r0, y0 = 12 + Math.sin(a) * r0;
      const x1 = 12 + Math.cos(a) * r1, y1 = 12 + Math.sin(a) * r1;
      rays.push(`<line x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"/>`);
    }
    return `<svg viewBox="0 0 24 24"><g stroke="#d97757" stroke-width="2.3" stroke-linecap="round">${rays.join('')}</g><circle cx="12" cy="12" r="2.6" fill="#d97757"/></svg>`;
  }

  // OpenAI-style knot (Codex, ChatGPT).
  const KNOT = 'M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.52 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07zM13.26 22.43a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5zM3.6 18.3a4.47 4.47 0 0 1-.54-3.01l.14.09 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.65zM2.34 7.9a4.49 4.49 0 0 1 2.37-1.98v5.68a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.87zm16.6 3.85l-5.84-3.39 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.68a.79.79 0 0 0-.4-.67zm2.01-3.02l-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66zM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.08a4.5 4.5 0 0 1 7.38-3.45l-.14.08-4.78 2.76a.8.8 0 0 0-.39.68zm1.1-2.37l2.6-1.5 2.61 1.5v3l-2.6 1.5-2.61-1.5z';
  const knot = (fill) => `<svg viewBox="0 0 24 24"><path fill="${fill}" d="${KNOT}"/></svg>`;

  // Gemini: four-point star with a blue to violet sweep.
  function gemini() {
    const g = uid();
    return `<svg viewBox="0 0 24 24"><defs><linearGradient id="${g}" x1="3" y1="20" x2="21" y2="5" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1c7df2"/><stop offset=".55" stop-color="#6f8cf6"/><stop offset="1" stop-color="#c9a1ff"/></linearGradient></defs>
      <path fill="url(#${g})" d="M12 1.5c.5 5.6 4.9 10 10.5 10.5-5.6.5-10 4.9-10.5 10.5C11.5 16.9 7.1 12.5 1.5 12 7.1 11.5 11.5 7.1 12 1.5z"/></svg>`;
  }

  // Antigravity: a lifting arch in Google colors.
  function antigravity() {
    const g = uid();
    return `<svg viewBox="0 0 24 24"><defs><linearGradient id="${g}" x1="3" y1="20" x2="21" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4285f4"/><stop offset=".38" stop-color="#34a853"/><stop offset=".66" stop-color="#fbbc04"/><stop offset="1" stop-color="#ea4335"/></linearGradient></defs>
      <path fill="none" stroke="url(#${g})" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" d="M4 20.5C5.6 13 8.2 4 12 4s6.4 9 8 16.5"/>
      <path fill="none" stroke="url(#${g})" stroke-width="2.4" stroke-linecap="round" opacity=".55" d="M8.6 15.4h6.8"/></svg>`;
  }

  // Copilot: pilot head with goggles.
  function copilot() {
    return `<svg viewBox="0 0 24 24"><g fill="none" stroke="#e6edf3" stroke-width="1.7" stroke-linejoin="round">
      <path d="M3.2 14.2c0-2.2.5-3.5 1.4-4.2C5 6.6 7.6 4.6 12 4.6s7 2 7.4 5.4c.9.7 1.4 2 1.4 4.2v1.4c0 .8-.4 1.4-1.1 1.8-2 1.1-4.6 2-7.7 2s-5.7-.9-7.7-2c-.7-.4-1.1-1-1.1-1.8z"/>
      <rect x="5.6" y="8.2" width="5.4" height="4.2" rx="2"/><rect x="13" y="8.2" width="5.4" height="4.2" rx="2"/></g>
      <rect x="9.6" y="14.4" width="1.6" height="2.6" rx=".8" fill="#e6edf3"/><rect x="12.8" y="14.4" width="1.6" height="2.6" rx=".8" fill="#e6edf3"/></svg>`;
  }

  function custom() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="#c9ced6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M7 10l3 2.5L7 15M12.5 15.5H17"/></svg>`;
  }

  const DRAW = {
    claude, codex: () => knot('#f2f2f2'), 'chatgpt-web': () => knot('#10a37f'),
    gemini, 'gemini-web': gemini, antigravity, copilot, custom,
  };
  const TINT = { claude: '#d97757', codex: '#e8e8e8', 'chatgpt-web': '#10a37f', gemini: '#5b8def', 'gemini-web': '#5b8def', antigravity: '#4285f4', copilot: '#8b949e', custom: '#9aa0a8' };

  // A tile with the mark. size: xs | sm | (md) | lg | xl
  function logoTile(provider, size = '', extra = '') {
    const d = DRAW[provider] || custom;
    const c = TINT[provider] || '#9aa0a8';
    return `<span class="logo ${size} ${extra}" data-prov="${provider || 'custom'}" style="--lc:${c}">${d()}</span>`;
  }
  window.Logos = { tile: logoTile, svg: (p) => (DRAW[p] || custom)(), tint: (p) => TINT[p] || '#9aa0a8' };
})();
