// Drift icon set. Drawn on a 20px grid, 1.6 stroke, round caps. Use: icon('plus', 16)
(function () {
  const P = {
    plus: '<path d="M10 4.5v11M4.5 10h11"/>',
    compose: '<path d="M11.5 3.5H6a2.5 2.5 0 0 0-2.5 2.5v8A2.5 2.5 0 0 0 6 16.5h8a2.5 2.5 0 0 0 2.5-2.5V8.5"/><path d="M14.6 3.1a1.4 1.4 0 0 1 2 2L10.4 11.3l-2.7.7.7-2.7z"/>',
    search: '<circle cx="9" cy="9" r="5.25"/><path d="m13 13 3.5 3.5"/>',
    brain: '<circle cx="5" cy="6" r="2"/><circle cx="15" cy="5" r="2"/><circle cx="10" cy="15" r="2"/><path d="M6.7 7.4 9 13.2M13.6 6.6 11 13.1M7 5.8l6-.6"/>',
    github: '<path d="M7.5 16.2c-3.5 1-3.5-1.8-5-2.2M12.5 18v-2.8c0-.9.1-1.3-.5-1.9 2.5-.3 4.8-1.2 4.8-5.3a4.1 4.1 0 0 0-1.1-2.9 3.9 3.9 0 0 0-.1-2.8s-.9-.3-3 1.1a10.2 10.2 0 0 0-5.3 0C5.2 2 4.3 2.3 4.3 2.3a3.9 3.9 0 0 0-.1 2.8A4.1 4.1 0 0 0 3.1 8c0 4.1 2.3 5 4.8 5.3-.5.5-.6 1.1-.5 1.9V18"/>',
    settings: '<circle cx="10" cy="10" r="2.4"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
    sidebar: '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.5"/><path d="M8 4v12"/>',
    terminal: '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.5"/><path d="m6 8 2.2 2L6 12M10.5 12.5H14"/>',
    phone: '<rect x="5.5" y="2.5" width="9" height="15" rx="2.4"/><path d="M8.6 4.6h2.8"/>',
    device: '<rect x="5.5" y="2.5" width="9" height="15" rx="2.4"/><path d="M8.6 4.6h2.8"/><circle cx="10" cy="14.6" r=".5" fill="currentColor"/>',
    folder: '<path d="M2.75 6.25A1.75 1.75 0 0 1 4.5 4.5h3l1.6 1.8h6.4a1.75 1.75 0 0 1 1.75 1.75v6.2a1.75 1.75 0 0 1-1.75 1.75h-11a1.75 1.75 0 0 1-1.75-1.75z"/>',
    branch: '<circle cx="6" cy="4.5" r="1.75"/><circle cx="6" cy="15.5" r="1.75"/><circle cx="14" cy="7" r="1.75"/><path d="M6 6.25v7.5M14 8.75c0 3-4.5 2.5-7.4 5"/>',
    send: '<path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9"/>',
    stop: '<rect x="6" y="6" width="8" height="8" rx="1.8" fill="currentColor" stroke="none"/>',
    x: '<path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/>',
    down: '<path d="m6 8 4 4 4-4"/>',
    up: '<path d="m6 12 4-4 4 4"/>',
    right: '<path d="m8 6 4 4-4 4"/>',
    left: '<path d="m12 6-4 4 4 4"/>',
    check: '<path d="m4.75 10.5 3.25 3.25 7.25-7.5"/>',
    dot: '<circle cx="10" cy="10" r="2.5" fill="currentColor" stroke="none"/>',
    refresh: '<path d="M16 10a6 6 0 1 1-1.8-4.3M16 3.75v3.5h-3.5"/>',
    rotate: '<path d="M4 10a6 6 0 0 1 10.3-4.2M16 10a6 6 0 0 1-10.3 4.2M14.5 3v3h-3M5.5 17v-3h3"/>',
    external: '<path d="M11.5 3.75h4.75V8.5M16 4l-6.5 6.5M14 11.5v3.25c0 .8-.7 1.5-1.5 1.5H5.25c-.8 0-1.5-.7-1.5-1.5V7.5c0-.8.7-1.5 1.5-1.5H8.5"/>',
    trash: '<path d="M3.75 5.75h12.5M8 5.5V3.75h4V5.5M5.25 5.75l.7 9.6c.06.8.7 1.4 1.5 1.4h5.1c.8 0 1.44-.6 1.5-1.4l.7-9.6"/>',
    copy: '<rect x="6.75" y="6.75" width="9.5" height="9.5" rx="2"/><path d="M13.25 6.5V5.25c0-.8-.7-1.5-1.5-1.5H5.25c-.8 0-1.5.7-1.5 1.5v6.5c0 .8.7 1.5 1.5 1.5H6.5"/>',
    more: '<circle cx="5" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1.2" fill="currentColor" stroke="none"/>',
    pin: '<path d="M12.5 3.5 16.5 7.5M11 5l4 4-3 3 .5 3.5-1 1-3.5-3.5L4.5 16.5M8 13 4 9l1-1 3.5.5z"/>',
    edit: '<path d="M13.4 3.6a1.6 1.6 0 0 1 2.3 2.3L7.2 14.4l-3.2.9.9-3.2z"/>',
    paperclip: '<path d="m15.5 9.5-5.6 5.6a3.5 3.5 0 0 1-5-5l6-6a2.3 2.3 0 0 1 3.3 3.3l-6 6a1.1 1.1 0 0 1-1.6-1.6l5.4-5.4"/>',
    team: '<circle cx="7" cy="7" r="2.5"/><circle cx="14" cy="8" r="2"/><path d="M2.75 16c.5-2.6 2.2-4 4.25-4s3.75 1.4 4.25 4M12.5 12.3c1.9-.3 3.6.9 4.25 3.2"/>',
    solo: '<circle cx="10" cy="7" r="2.75"/><path d="M4.75 16.25c.6-2.9 2.6-4.5 5.25-4.5s4.65 1.6 5.25 4.5"/>',
    bolt: '<path d="M11 2.75 4.75 11h5l-1 6.25L15.25 9h-5z"/>',
    spark: '<path d="M10 2.75v3.5M10 13.75v3.5M2.75 10h3.5M13.75 10h3.5M4.9 4.9l2.4 2.4M12.7 12.7l2.4 2.4M4.9 15.1l2.4-2.4M12.7 7.3l2.4-2.4"/>',
    book: '<path d="M10 5.25c-1.5-1.2-3.6-1.6-6.25-1.5v11c2.65-.1 4.75.3 6.25 1.5 1.5-1.2 3.6-1.6 6.25-1.5v-11c-2.65-.1-4.75.3-6.25 1.5zM10 5.25V16.25"/>',
    gauge: '<path d="M3.5 14a6.5 6.5 0 1 1 13 0"/><path d="m10 14 3-4"/><circle cx="10" cy="14" r="1" fill="currentColor"/>',
    chart: '<path d="M3.5 3.5v13h13"/><path d="m6.5 12 3-3.5 2.5 2 4-5"/>',
    user: '<circle cx="10" cy="7" r="3"/><path d="M4 16.5c.7-3 3-4.5 6-4.5s5.3 1.5 6 4.5"/>',
    users: '<circle cx="7.5" cy="7" r="2.75"/><path d="M2.75 16.25c.6-2.8 2.5-4.3 4.75-4.3s4.15 1.5 4.75 4.3"/><path d="M12.5 4.5a2.6 2.6 0 0 1 0 5M14 12.2c1.6.5 2.7 1.8 3.1 4"/>',
    key: '<circle cx="6.5" cy="13.5" r="3"/><path d="m8.6 11.4 7.15-7.15M13.5 6.5l2 2M11.75 8.25l1.5 1.5"/>',
    cloud: '<path d="M6 15.5h8.25a3.25 3.25 0 0 0 .3-6.48A4.75 4.75 0 0 0 5.4 8.3 3.6 3.6 0 0 0 6 15.5z"/>',
    wifi: '<path d="M3 8a10 10 0 0 1 14 0M5.6 10.7a6.3 6.3 0 0 1 8.8 0M8.2 13.4a2.6 2.6 0 0 1 3.6 0"/><circle cx="10" cy="16" r=".75" fill="currentColor"/>',
    qr: '<rect x="3.5" y="3.5" width="5" height="5" rx="1"/><rect x="11.5" y="3.5" width="5" height="5" rx="1"/><rect x="3.5" y="11.5" width="5" height="5" rx="1"/><path d="M11.5 11.5h2v2h-2zM14.5 14.5h2v2h-2zM11.5 15.5v1M15.5 11.5h1"/>',
    palette: '<path d="M10 3.25a6.75 6.75 0 1 0 0 13.5c1.1 0 1.6-.8 1.3-1.7-.35-1 .35-2 1.4-2h1.55a2.5 2.5 0 0 0 2.5-2.5c0-4-3-7.3-6.75-7.3z"/><circle cx="6.5" cy="9" r=".9" fill="currentColor"/><circle cx="9" cy="6.25" r=".9" fill="currentColor"/><circle cx="12.5" cy="6.75" r=".9" fill="currentColor"/>',
    sliders: '<path d="M4 5.5h7M14.5 5.5H16M4 10h2M9.5 10H16M4 14.5h7M14.5 14.5H16"/><circle cx="12.75" cy="5.5" r="1.75"/><circle cx="7.75" cy="10" r="1.75"/><circle cx="12.75" cy="14.5" r="1.75"/>',
    download: '<path d="M10 3.5v9M6 8.75l4 4 4-4M4 16.25h12"/>',
    upload: '<path d="M10 13V4M6 7.75l4-4 4 4M4 16.25h12"/>',
    info: '<circle cx="10" cy="10" r="6.75"/><path d="M10 9v4.25"/><circle cx="10" cy="6.6" r=".8" fill="currentColor"/>',
    warn: '<path d="M10 3.5 17 16H3z"/><path d="M10 8.25v3.5"/><circle cx="10" cy="13.75" r=".75" fill="currentColor"/>',
    clock: '<circle cx="10" cy="10" r="6.75"/><path d="M10 6.25V10l2.5 1.75"/>',
    play: '<path d="M6.5 4.5v11l9-5.5z"/>',
    login: '<path d="M11.5 3.75h3c.8 0 1.5.7 1.5 1.5v9.5c0 .8-.7 1.5-1.5 1.5h-3M8.5 6.5 12 10l-3.5 3.5M12 10H3.5"/>',
    logout: '<path d="M8.5 3.75h-3c-.8 0-1.5.7-1.5 1.5v9.5c0 .8.7 1.5 1.5 1.5h3M12.5 6.5 16 10l-3.5 3.5M16 10H7.5"/>',
    globe: '<circle cx="10" cy="10" r="6.75"/><path d="M3.5 10h13M10 3.25c2 2 2.75 4.3 2.75 6.75S12 14.75 10 16.75C8 14.75 7.25 12.45 7.25 10S8 5.25 10 3.25z"/>',
    commit: '<circle cx="10" cy="10" r="2.75"/><path d="M2.75 10h4.5M12.75 10h4.5"/>',
    pr: '<circle cx="5.5" cy="4.75" r="1.75"/><circle cx="5.5" cy="15.25" r="1.75"/><circle cx="14.5" cy="15.25" r="1.75"/><path d="M5.5 6.5v7M14.5 13.5V8.25c0-1.25-.75-2-2-2H9M10.75 4.25 8.75 6.25l2 2"/>',
    issue: '<circle cx="10" cy="10" r="6.75"/><circle cx="10" cy="10" r="1.5" fill="currentColor"/>',
    tag: '<path d="M3.25 3.25h6.2l7.3 7.3-6.2 6.2-7.3-7.3z"/><circle cx="7" cy="7" r="1.1" fill="currentColor"/>',
    actions: '<circle cx="10" cy="10" r="6.75"/><path d="M8.5 7.25v5.5l4.25-2.75z"/>',
    merge: '<circle cx="5.5" cy="4.75" r="1.75"/><circle cx="5.5" cy="15.25" r="1.75"/><circle cx="14.5" cy="11" r="1.75"/><path d="M5.5 6.5v7M5.5 7.25c0 2.5 2.5 3.75 7.25 3.75"/>',
    mic: '<rect x="7.5" y="2.75" width="5" height="9" rx="2.5"/><path d="M4.75 9.75a5.25 5.25 0 0 0 10.5 0M10 15v2.25"/>',
    image: '<rect x="3" y="3.75" width="14" height="12.5" rx="2"/><circle cx="7.25" cy="8" r="1.4"/><path d="m3.5 14.5 4-4 3 3 2-2 4 3.5"/>',
    file: '<path d="M11.25 2.75H6a1.5 1.5 0 0 0-1.5 1.5v11.5a1.5 1.5 0 0 0 1.5 1.5h8a1.5 1.5 0 0 0 1.5-1.5V7z"/><path d="M11 3v4.25h4.25"/>',
    layers: '<path d="m10 3 7 4-7 4-7-4z"/><path d="m3 10.5 7 4 7-4M3 14l7 4 7-4"/>',
    hash: '<path d="M7.5 3.5 6 16.5M14 3.5l-1.5 13M3.75 7.5h13M3.25 12.5h13"/>',
    minus: '<path d="M5 10h10"/>',
    square: '<rect x="5" y="5" width="10" height="10" rx="1.2"/>',
    restore: '<rect x="5" y="7" width="8" height="8" rx="1.2"/><path d="M7.5 5h6.3c.7 0 1.2.5 1.2 1.2v6.3"/>',
    reveal: '<path d="M2.5 10S5 4.75 10 4.75 17.5 10 17.5 10 15 15.25 10 15.25 2.5 10 2.5 10z"/><circle cx="10" cy="10" r="2.25"/>',
    filter: '<path d="M3.25 4.5h13.5l-5.25 6.25v4.75l-3 1.5v-6.25z"/>',
    star: '<path d="m10 3 2.1 4.4 4.7.6-3.4 3.3.8 4.7L10 13.8 5.8 16l.8-4.7L3.2 8l4.7-.6z"/>',
    leaf: '<path d="M4 16c0-7 4-11.5 12-12 0 8-4.5 12-11 12z"/><path d="M4 16c2.5-3.5 5-6 8-7.5"/>',
    sun: '<circle cx="10" cy="10" r="3.25"/><path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7 5.9 5.9M14.1 14.1l1.2 1.2M4.7 15.3l1.2-1.2M14.1 5.9l1.2-1.2"/>',
    diff: '<path d="M5.5 2.75h6l3.75 3.75v10.75H5.5z"/><path d="M11.5 2.75V6.5h3.75M10.25 8.75v4M8.25 10.75h4M8.25 14.75h4"/>',
    camera: '<path d="M3 7a1.75 1.75 0 0 1 1.75-1.75h1.6l1.2-1.75h4.9l1.2 1.75h1.6A1.75 1.75 0 0 1 17 7v7.25A1.75 1.75 0 0 1 15.25 16H4.75A1.75 1.75 0 0 1 3 14.25z"/><circle cx="10" cy="10.5" r="2.75"/>',
    bookmark: '<path d="M5.5 3.25h9v13.5L10 13.6l-4.5 3.15z"/>',
    bell: '<path d="M5.25 13.5V9a4.75 4.75 0 0 1 9.5 0v4.5l1.25 1.75H4z"/><path d="M8.5 17.25a1.6 1.6 0 0 0 3 0"/>',
    undo: '<path d="M5.5 8.5h7a3.75 3.75 0 0 1 0 7.5H9"/><path d="M8.25 5.25 5 8.5l3.25 3.25"/>',
    command: '<path d="M7.25 7.25h5.5v5.5h-5.5z"/><path d="M7.25 7.25V5.5a1.75 1.75 0 1 0-1.75 1.75zM12.75 7.25V5.5a1.75 1.75 0 1 1 1.75 1.75zM7.25 12.75v1.75a1.75 1.75 0 1 1-1.75-1.75zM12.75 12.75v1.75a1.75 1.75 0 1 0 1.75-1.75z"/>',
    eye: '<path d="M2.5 10s2.75-5 7.5-5 7.5 5 7.5 5-2.75 5-7.5 5-7.5-5-7.5-5z"/><circle cx="10" cy="10" r="2.25"/>',
  };
  function icon(name, size = 16, cls = '') {
    const d = P[name] || P.dot;
    return `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  }
  // The Drift mark: an orb inside a tilted Google-colour ring.
  let n = 0;
  function mark(size = 22) {
    const id = `dm${++n}`;
    // Same drawing as the app icon, scaled to a 64 box: orb at (32,29.4), ring 41x13 tilted -18deg.
    return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
      <defs><linearGradient id="${id}" x1="11" y1="0" x2="53" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4285F4"/><stop offset=".35" stop-color="#A274F5"/><stop offset=".6" stop-color="#EA4335"/><stop offset=".8" stop-color="#FBBC04"/><stop offset="1" stop-color="#34A853"/></linearGradient>
      <radialGradient id="${id}o" cx=".36" cy=".3" r=".8"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#eef0f5"/><stop offset="1" stop-color="#8d96a6"/></radialGradient></defs>
      <g transform="rotate(-18 32 32)"><path d="M11 32A21 6.6 0 0 1 53 32" fill="none" stroke="url(#${id})" stroke-width="2.6" stroke-linecap="round" opacity=".55"/></g>
      <circle cx="32" cy="29.4" r="10.5" fill="url(#${id}o)"/>
      <g transform="rotate(-18 32 32)"><path d="M11 32A21 6.6 0 0 0 53 32" fill="none" stroke="url(#${id})" stroke-width="3" stroke-linecap="round"/></g>
    </svg>`;
  }
  window.icon = icon;
  window.driftMark = mark;
})();
