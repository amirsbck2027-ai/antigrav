// The page talks to Drift's Rust core through one call and a set of push events.
// Inside the app that is Tauri; in a browser (dev harness) it is HTTP + server-sent events.
(function () {
  const T = window.__TAURI__;
  const listeners = {};
  const fire = (ch, v) => (listeners[ch] || []).forEach((fn) => { try { fn(v); } catch (e) { console.error(e); } });
  let es = null;

  const hive = {
    tauri: !!T,
    call(name, arg) {
      if (T) return T.core.invoke('call', { name, arg: arg === undefined ? null : arg });
      return fetch('/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, arg: arg === undefined ? null : arg }) }).then((r) => r.json());
    },
    on(ch, fn) {
      if (!listeners[ch]) {
        listeners[ch] = [];
        if (T) T.event.listen(ch, (e) => fire(ch, e.payload));
        else {
          if (!es) es = new EventSource('/events');
          es.addEventListener(ch, (e) => fire(ch, JSON.parse(e.data || 'null')));
        }
      }
      listeners[ch].push(fn);
    },
    // ---- native bits ----
    async pickFolder(title) {
      if (T) return (await T.dialog.open({ directory: true, title: title || 'Pick a folder' })) || null;
      return window.prompt(title || 'Folder path') || null;
    },
    async pickFiles() {
      if (T) { const r = await T.dialog.open({ multiple: true, title: 'Attach files' }); return r ? (Array.isArray(r) ? r : [r]) : []; }
      const p = window.prompt('File path'); return p ? [p] : [];
    },
    async copy(text) {
      if (T) return T.clipboardManager.writeText(String(text));
      return navigator.clipboard && navigator.clipboard.writeText(String(text));
    },
    openUrl(url) {
      if (!/^https?:\/\//.test(url)) return;
      if (T) return T.opener.openUrl(url);
      window.open(url, '_blank', 'noopener');
    },
    openPath(p) { if (T && p) return T.opener.openPath(p); },
    reveal(p) { if (T && p) return T.opener.revealItemInDir(p); },
    async notify(title, body) {
      if (!T || document.hasFocus()) return;
      try {
        const n = T.notification;
        let ok = await n.isPermissionGranted();
        if (!ok) ok = (await n.requestPermission()) === 'granted';
        if (ok) n.sendNotification({ title, body });
      } catch {}
    },
    win: {
      min() { if (T) T.window.getCurrentWindow().minimize(); },
      max() { if (T) T.window.getCurrentWindow().toggleMaximize(); },
      close() { if (T) T.window.getCurrentWindow().close(); },
      show() { if (T) { const w = T.window.getCurrentWindow(); w.show(); w.setFocus(); } },
      drag() { if (T) T.window.getCurrentWindow().startDragging(); },
      async isMax() { return T ? T.window.getCurrentWindow().isMaximized() : false; },
      onResize(fn) { if (T) T.window.getCurrentWindow().onResized(fn); },
    },
  };
  window.hive = hive;
})();
