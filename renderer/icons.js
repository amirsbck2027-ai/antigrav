// Stroke icons, 16px grid, 1.5 stroke. Use: icon('plus')
(function () {
  const P = {
    overview: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>',
    terminal: '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5"/><path d="M4.5 6.25 6.75 8 4.5 9.75M8.5 10h3"/>',
    brain: '<circle cx="4" cy="4.5" r="1.75"/><circle cx="12" cy="4" r="1.75"/><circle cx="8" cy="12" r="1.75"/><path d="M5.6 5.3 7.1 10.4M10.6 5.2 8.9 10.4M5.75 4.4h4.5"/>',
    accounts: '<circle cx="6" cy="5.25" r="2.5"/><path d="M1.75 13.25c.5-2.3 2.2-3.5 4.25-3.5s3.75 1.2 4.25 3.5"/><path d="M10.5 3a2.4 2.4 0 0 1 0 4.6M12 9.9c1.2.5 2 1.6 2.25 3.35"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    folder: '<path d="M1.75 4.25c0-.7.55-1.25 1.25-1.25h3l1.5 1.75H13c.7 0 1.25.55 1.25 1.25v6c0 .7-.55 1.25-1.25 1.25H3c-.7 0-1.25-.55-1.25-1.25z"/>',
    up: '<path d="M8 13V3.5M4 7.5 8 3.5l4 4"/>',
    stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>',
    x: '<path d="M4 4l8 8M12 4l-8 8"/>',
    down: '<path d="M4 6l4 4 4-4"/>',
    right: '<path d="M6 4l4 4-4 4"/>',
    check: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
    refresh: '<path d="M13.25 8A5.25 5.25 0 1 1 11.7 4.3M13.25 2.5v3h-3"/>',
    external: '<path d="M9.5 2.75h3.75V6.5M13 3 7.5 8.5M11.5 9.5v3c0 .4-.35.75-.75.75h-7c-.4 0-.75-.35-.75-.75v-7c0-.4.35-.75.75-.75h3"/>',
    trash: '<path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4 4.25l.6 8.4c.05.6.55 1.1 1.15 1.1h4.5c.6 0 1.1-.5 1.15-1.1l.6-8.4"/>',
    edit: '<path d="M10.25 2.75 13.25 5.75 5.5 13.5H2.5v-3z"/>',
    more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
    login: '<path d="M9.5 2.75h2.75c.55 0 1 .45 1 1v8.5c0 .55-.45 1-1 1H9.5M2.75 8h7M7.25 5.25 10 8l-2.75 2.75"/>',
    gauge: '<path d="M2.5 11.5a5.5 5.5 0 1 1 11 0"/><path d="M8 11.5 10.5 7"/>',
    play: '<path d="M5 3.5v9l7-4.5z"/>',
    download: '<path d="M8 2.5V10M4.75 7 8 10.25 11.25 7M2.75 13.25h10.5"/>',
    chat: '<path d="M2.5 3.75c0-.7.55-1.25 1.25-1.25h8.5c.7 0 1.25.55 1.25 1.25v6c0 .7-.55 1.25-1.25 1.25H6.5l-3 2.5V11H3.75c-.7 0-1.25-.55-1.25-1.25z"/>',
    search: '<circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25 13.5 13.5"/>',
    alert: '<circle cx="8" cy="8" r="6"/><path d="M8 4.75v3.75M8 10.9v.1"/>',
    theme: '<circle cx="8" cy="8" r="5.75"/><path d="M8 2.25v11.5A5.75 5.75 0 0 0 8 2.25z" fill="currentColor" stroke="none"/>',
    code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
    bug: '<rect x="4.75" y="4.75" width="6.5" height="8.5" rx="3.25"/><path d="M8 7.5v5.5M2.5 8.5h2.25M11.25 8.5h2.25M3 4.5l1.9 1.4M13 4.5l-1.9 1.4M3 13l1.9-1.2M13 13l-1.9-1.2M6 3.25 7 4.5M10 3.25 9 4.5"/>',
    map: '<path d="M1.75 3.75 5.75 2.25l4.5 1.5 4-1.5v10l-4 1.5-4.5-1.5-4 1.5zM5.75 2.25v10M10.25 3.75v10"/>',
    book: '<path d="M2.25 3c2 0 4 .4 5.75 1.5v9C6.25 12.4 4.25 12 2.25 12zM13.75 3c-2 0-4 .4-5.75 1.5v9c1.75-1.1 3.75-1.5 5.75-1.5z"/>',
    logo: '<path d="M8 1.5 13.6 4.75v6.5L8 14.5 2.4 11.25v-6.5z"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>',
  };
  window.icon = (name, size = 16, cls = '') =>
    `<svg class="i ${cls}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
})();
