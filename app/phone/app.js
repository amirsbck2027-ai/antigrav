// Drift: the phone side. Reaches the desktop app over the home network, or anywhere
// through the Drift relay (end to end encrypted). While the computer is off, the relay hands
// over the computer's last sealed snapshot, and keeps new messages until the computer is back.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const app = $('#app');
  // Dress like the phone: Liquid Glass on iPhone and iPad, Material on Android.
  const LOOK = (() => {
    const saved = localStorage.getItem('look');
    if (saved === 'ios' || saved === 'android') return saved;
    const ua = navigator.userAgent;
    if (/Android/i.test(ua)) return 'android';
    return 'ios';
  })();
  document.documentElement.classList.add(LOOK);
  { const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = LOOK === 'android' ? '#111318' : '#000000'; }
  // Keep the app the size of what is visible, so the keyboard never pushes the page around.
  (function fitView() {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const fit = () => {
      root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.style.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
      root.classList.toggle('kb', vv.height < window.innerHeight - 120);
      if (window.scrollY) window.scrollTo(0, 0);
    };
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  })();
  const S = {
    agents: [], threads: [], thread: null, view: 'home', mode: 'solo', pick: localStorage.getItem('pick') || '',
    model: JSON.parse(localStorage.getItem('pickModel') || '{}'), effort: JSON.parse(localStorage.getItem('pickEffort') || '{}'),
    team: JSON.parse(localStorage.getItem('team') || 'null'), host: '', online: false, sending: false,
    hostOnline: undefined, cache: null, queued: 0, pendingList: JSON.parse(localStorage.getItem('pending') || '[]'),
    q: '', pics: [], wasRunning: {},
  };
  const esc = window.esc || ((s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const logo = (p, size = 'sm') => (window.Logos ? window.Logos.tile(p, size) : '');
  const I = {
    phone: '<rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6"/><path d="M7 11.8h2"/>', x: '<path d="M4 4l8 8M12 4l-8 8"/>',
    back: '<path d="M10 3 5 8l5 5"/>', send: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>', stop: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor"/>',
    plus: '<path d="M8 3v10M3 8h10"/>', team: '<circle cx="5.5" cy="6" r="2.2"/><circle cx="11" cy="6.5" r="1.8"/><path d="M1.8 13c.5-2.2 2-3.4 3.7-3.4s3.2 1.2 3.7 3.4M9.6 10c1.6-.4 3.6.4 4.3 2.6"/>',
    chat: '<path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a2 2 0 0 1-1.5-2z"/>', crown: '<path d="m2.5 5 2.8 2.2L8 3.5l2.7 3.7L13.5 5l-1 6.5h-9z"/>',
    check: '<path d="m3.5 8.5 3 3 6-7"/>', down: '<path d="m4 6 4 4 4-4"/>', logo: '<path d="M8 1.5 13.6 4.75v6.5L8 14.5 2.4 11.25v-6.5z"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>',
    cloud: '<path d="M4.6 12.5h7a2.8 2.8 0 0 0 .3-5.6 4 4 0 0 0-7.7-.9A3.2 3.2 0 0 0 4.6 12.5z"/>',
    clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.4"/>', moon: '<path d="M13 9.6A5.5 5.5 0 0 1 6.4 3a5.5 5.5 0 1 0 6.6 6.6z"/>',
    term: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="m4.8 6.5 1.8 1.5-1.8 1.5M8.5 10h2.8"/>', file: '<path d="M4 1.8h5l3 3v9.4H4z"/><path d="M9 1.8v3h3"/>',
    gear: '<g transform="scale(.6667)" stroke-width="2.25"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></g>',
    home: '<path d="M2.5 7.2 8 2.5l5.5 4.7v6.3h-3.7V10H6.2v3.5H2.5z"/>', more: '<circle cx="3.5" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.5" cy="8" r=".9" fill="currentColor"/>',
    right: '<path d="m6 3.5 4.5 4.5L6 12.5"/>', refresh: '<path d="M13 4.5v3h-3"/><path d="M12.6 7.5A5 5 0 1 0 11.4 11.6"/>', unlink: '<path d="M6.5 9.5 9.5 6.5M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1"/>',
    search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.3 10.3 3.2 3.2"/>',
    bell: '<path d="M4.2 10.8V7.2a3.8 3.8 0 0 1 7.6 0v3.6l1 1.4H3.2z"/><path d="M6.8 13.8a1.3 1.3 0 0 0 2.4 0"/>',
    brush: '<path d="M9.5 2.5 13.5 6.5 8 12 4 8z"/><path d="M4 8c-1.6.4-2 1.6-2 3.5 1.9 0 3.1-.4 3.5-2"/>',
    image: '<rect x="2" y="2.8" width="12" height="10.4" rx="2"/><circle cx="5.8" cy="6.4" r="1.2"/><path d="m2.5 12 3.6-3.4 2.6 2.4 2-1.8 2.8 2.6"/>',
    spark: '<path d="M8 2v3M8 11v3M2 8h3M11 8h3M4 4l1.8 1.8M10.2 10.2 12 12M12 4l-1.8 1.8M5.8 10.2 4 12"/>',
  };
  const icon = (n, s = 16) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${I[n] || ''}</svg>`;
  const ago = (t) => {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  };
  const agoLong = (t) => {
    const s = (Date.now() - t) / 1000;
    if (s < 90) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
    if (s < 86400 * 1.5) return `${Math.round(s / 3600)} hours ago`;
    return `${Math.round(s / 86400)} days ago`;
  };
  const agent = (id) => S.agents.find((a) => a.id === id);
  const vib = (n = 8) => { try { navigator.vibrate && navigator.vibrate(n); } catch {} };
  const savePending = () => localStorage.setItem('pending', JSON.stringify(S.pendingList));

  // ---------- transport ----------
  // Two ways to reach the computer: straight over the home network (this page came from the
  // computer itself), or through the Drift relay, encrypted end to end with the pairing key.
  const RELAY = (() => {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('r') && h.get('k')) {
      const c = { room: h.get('r'), key: h.get('k') };
      localStorage.setItem('relay', JSON.stringify(c));
      history.replaceState(null, '', location.pathname); // keep the key out of the address bar and history
      return c;
    }
    try { const c = JSON.parse(localStorage.getItem('relay') || 'null'); if (c && c.room && c.key) return c; } catch {}
    return null;
  })();
  const offline = () => !!RELAY && S.hostOnline === false;

  async function api(path, body) {
    if (RELAY) return offline() ? offlineApi(path, body) : relay.call(body ? 'POST' : 'GET', `/api/${path}`, body);
    const r = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 404) { S.unpaired = true; render(); }
    if (!r.ok || j.error) throw new Error(j.error || `Error ${r.status}`);
    return j;
  }

  // The computer is off: read from its last snapshot, and leave messages on the relay.
  async function offlineApi(path, body) {
    if (!body) {
      if (path === 'state') { if (S.cache) return S.cache.state; throw new Error('Your computer is off and left no copy yet.'); }
      const m = /^thread\/(.+)$/.exec(path);
      if (m) {
        const t = S.cache && S.cache.threads && S.cache.threads[m[1]];
        if (t) return t;
        throw new Error('This chat was not saved for reading while your computer is off.');
      }
    }
    if (path === 'send' || path === 'stop') return relay.call('POST', `/api/${path}`, body, true);
    throw new Error('Your computer is off.');
  }

  const relay = (() => {
    const te = new TextEncoder();
    const td = new TextDecoder();
    const toB64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
    const fromB64 = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
    const rid = () => toB64(crypto.getRandomValues(new Uint8Array(9)));
    const CHUNK = 90 * 1024;
    let keys = null;
    let ws = null;
    let delay = 1000;
    const pending = new Map();
    const partial = new Map();
    let waiters = [];
    async function derive() {
      if (keys) return keys;
      const ikm = await crypto.subtle.importKey('raw', fromB64(RELAY.key), 'HKDF', false, ['deriveBits']);
      const bits = (info) => crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: te.encode(RELAY.room), info: te.encode(info) }, ikm, 256);
      const enc = await crypto.subtle.importKey('raw', await bits('hv-enc'), 'AES-GCM', false, ['encrypt', 'decrypt']);
      keys = { enc, token: toB64(await bits('hv-phone')) };
      return keys;
    }
    async function seal(text) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(RELAY.room) }, keys.enc, te.encode(text));
      return { iv: toB64(iv), ct: toB64(ct) };
    }
    async function unseal(d) {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(d.iv), additionalData: te.encode(RELAY.room) }, keys.enc, fromB64(d.ct));
      return td.decode(pt);
    }
    async function sendObj(obj, queue) {
      const text = JSON.stringify(obj);
      const mid = rid();
      const n = Math.max(1, Math.ceil(text.length / CHUNK));
      if (queue && n > 1) throw new Error('That message is too long to keep while your computer is off.');
      for (let i = 0; i < n; i++) {
        const frame = { t: 'msg', d: await seal(JSON.stringify({ mid, i, n, s: text.slice(i * CHUNK, (i + 1) * CHUNK) })) };
        if (queue) { frame.q = true; frame.qid = obj.id; }
        ws.send(JSON.stringify(frame));
      }
    }
    function joinPart(p) {
      if (p.n === 1) return p.s;
      const g = partial.get(p.mid) || [];
      g[p.i] = p.s;
      partial.set(p.mid, g);
      if (g.filter((x) => x != null).length < p.n) return null;
      partial.delete(p.mid);
      return g.join('');
    }
    function ready() {
      if (ws && ws.readyState === 1) return Promise.resolve();
      return new Promise((resolve, reject) => { waiters.push({ resolve, reject }); setTimeout(() => reject(new Error('Cannot reach the relay. Check your internet.')), 15000); });
    }
    function settle(id, err, body) {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      clearTimeout(p.timer);
      if (err) p.reject(new Error(err)); else p.resolve(body);
    }
    async function open() {
      await derive();
      if (ws && ws.readyState <= 1) return;
      const q = new URLSearchParams({ room: RELAY.room, role: 'phone', token: keys.token });
      const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws?${q}`);
      ws = sock;
      sock.onopen = () => {
        delay = 1000;
        const w = waiters; waiters = []; w.forEach((x) => x.resolve());
        const ping = setInterval(() => { if (sock.readyState === 1) sock.send('{"t":"ping"}'); else clearInterval(ping); }, 25000);
      };
      sock.onmessage = async (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'sys' && 'host' in m) {
          const was = S.hostOnline;
          S.hostOnline = !!m.host;
          S.cloud = !!(m.host && m.cloud);
          S.online = S.hostOnline;
          if (typeof m.queued === 'number') setQueued(m.queued);
          if (m.host) { S.offlineMsg = ''; hello(); }
          else if (was !== false) { useCache(); }
          paintStatus();
          return;
        }
        if (m.t === 'cache' && m.d) {
          try {
            const c = JSON.parse(await unseal(m.d));
            if (c && c.state) { S.cache = c; try { localStorage.setItem('cache', JSON.stringify(c)); } catch {} if (offline()) useCache(); }
          } catch {}
          return;
        }
        if (m.t === 'queued') {
          if (m.qid) settle(m.qid, m.full ? 'The relay is already holding a lot of messages. Try again once your computer is back.' : '', { ok: true, queued: true });
          if (typeof m.n === 'number') setQueued(m.n);
          return;
        }
        if (m.t !== 'msg' || !m.d) return;
        let part;
        try { part = JSON.parse(await unseal(m.d)); } catch { return; }
        const whole = joinPart(part);
        if (whole == null) return;
        const obj = JSON.parse(whole);
        if (obj.re) settle(obj.re, obj.status >= 400 || (obj.body && obj.body.error) ? (obj.body && obj.body.error) || `Error ${obj.status}` : '', obj.body);
        else if (obj.ev) onEvent(obj.ev, obj.data);
      };
      sock.onclose = (e) => {
        if (ws !== sock) return;
        ws = null;
        S.online = false;
        paintStatus();
        if (e.code === 4403) { localStorage.removeItem('relay'); S.unpaired = true; render(); return; }
        if (e.code === 4404) { S.offlineMsg = 'Drift on your computer has not reached the relay yet. Open it once and leave it running for a moment.'; render(); }
        setTimeout(open, delay);
        delay = Math.min(delay * 2, 20000);
      };
    }
    async function call(method, path, body, queue) {
      await open();
      await ready();
      const id = rid();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(S.hostOnline === false ? 'Your computer is offline.' : 'No answer from your computer.')); }, queue ? 12000 : 20000);
        pending.set(id, { resolve, reject, timer });
        sendObj({ id, ts: Date.now(), method, path, body: body || null, ...(queue ? { q: true } : {}) }, queue).catch((e) => { clearTimeout(timer); pending.delete(id); reject(e); });
      });
    }
    return { call, open };
  })();

  function setQueued(n) {
    const before = S.queued;
    S.queued = n;
    if (n === 0 && S.pendingList.length && S.hostOnline) {
      S.pendingList = [];
      savePending();
      if (before > 0) toast('Your computer is back and got your messages.');
    }
    paintStatus();
    if (S.view === 'home') renderPending();
    else if (S.view === 'chat') paintPending();
  }

  function useCache() {
    if (!S.cache) { try { S.cache = JSON.parse(localStorage.getItem('cache') || 'null'); } catch {} }
    if (!S.cache || !offline()) { render(); return; }
    Object.assign(S, { agents: S.cache.state.agents || [], threads: S.cache.state.threads || [], host: S.cache.state.host || S.host });
    if (S.view === 'chat' && S.thread && S.thread.id && S.cache.threads[S.thread.id]) S.thread = S.cache.threads[S.thread.id];
    render();
  }

  async function hello() {
    try { onEvent('hello', await api('state')); } catch {}
  }

  function toast(t, bad) {
    for (const old of $$('.toast')) old.remove();
    const el = document.createElement('div');
    el.className = `toast ${bad ? 'bad' : ''}`;
    el.textContent = t;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('out'), 2800);
    setTimeout(() => el.remove(), 3300);
  }

  // ---------- live updates ----------
  function onEvent(ev, data) {
    if (ev === 'hello') {
      Object.assign(S, data);
      S.online = true;
      S.offlineMsg = '';
      if (S.view === 'home') render();
      else if (S.view === 'chat' && S.thread && S.thread.id) api(`thread/${S.thread.id}`).then((t) => { S.thread = t; renderChat(); }).catch(() => composerState());
      else composerState();
    } else if (ev === 'threads') { noteDone(data); S.threads = data; if (S.view === 'home') renderList(); }
    else if (ev === 'agents') { S.agents = data; renderAgents(); }
    else if (ev === 'expo') {
      if (!S.thread || S.thread.id !== data.threadId) return;
      S.thread.expo = data.expo;
      paintExpo();
    }
    else if (ev === 'msg') {
      msgQ.set(data.msg.id, data);
      if (!msgRaf) msgRaf = requestAnimationFrame(flushMsgs);
    }
  }
  const msgQ = new Map();
  let msgRaf = 0;
  function flushMsgs() {
    msgRaf = 0;
    const list = [...msgQ.values()];
    msgQ.clear();
    let any = false;
    for (const { threadId, msg } of list) {
      if (!S.thread || S.thread.id !== threadId) continue;
      const i = S.thread.messages.findIndex((m) => m.id === msg.id);
      if (i >= 0) S.thread.messages[i] = msg; else S.thread.messages.push(msg);
      paintMsg(msg, i < 0);
      any = true;
    }
    if (any) composerState();
  }

  // A short note when a chat finishes while you are somewhere else. Tap it to open the chat.
  function noteDone(threads) {
    const was = S.wasRunning;
    S.wasRunning = {};
    for (const t of threads) {
      if (t.running) S.wasRunning[t.id] = true;
      else if (was[t.id] && !(S.view === 'chat' && S.thread && S.thread.id === t.id)) notice(`${plainTitle(t.title)} is done`, () => openChat(t.id));
    }
  }
  function notice(text, onTap) {
    for (const old of $$('.notice')) old.remove();
    const el = document.createElement('button');
    el.className = 'notice';
    el.innerHTML = `${icon('check', 15)}<span>${esc(text)}</span><b>Open</b>`;
    el.onclick = () => { el.remove(); onTap(); };
    document.body.appendChild(el);
    vib([10, 60, 10]);
    setTimeout(() => el.classList.add('out'), 5200);
    setTimeout(() => el.remove(), 5600);
  }

  let es;
  function connect() {
    if (RELAY) { relay.open().catch(() => {}); return; }
    if (es) es.close();
    es = new EventSource('/api/events');
    for (const ev of ['hello', 'threads', 'agents', 'msg', 'expo']) es.addEventListener(ev, (e) => onEvent(ev, JSON.parse(e.data)));
    es.onerror = () => { S.online = false; paintStatus(); };
    es.onopen = () => { S.online = true; paintStatus(); };
  }

  // Online / offline pill in the header.
  // On the home page the banner already says the computer is off, so the pill stays out of it.
  // Connection pill in the header.
  function statusHtml() {
    if (offline()) return `<span class="pill off">${icon('moon', 13)}<span>Offline</span></span>`;
    if (S.online && S.cloud) return `<span class="pill on cloud">${icon('cloud', 13)}<span>Colab</span></span>`;
    if (S.online) return '<span class="pill on"><i></i><span>Live</span></span>';
    return '<span class="pill wait"><i></i><span>Connecting</span></span>';
  }
  function paintStatus() {
    for (const el of $$('[data-status]')) el.innerHTML = statusHtml();
    const b = $('#offBanner');
    if (b) b.outerHTML = bannerHtml();
    if (S.view === 'chat') composerState();
  }
  // The Colab notebook the computer pointed to, if it set one up.
  function colabLink() {
    const u = S.cache && S.cache.cloud && S.cache.cloud.notebook;
    return typeof u === 'string' && /^https:\/\/colab\.research\.google\.com\//.test(u) ? u : '';
  }
  function bannerHtml() {
    if (S.online && S.cloud) {
      return `<div id="offBanner" class="banner cloud"><span class="b-ic">${icon('cloud', 18)}</span><div class="b-t"><b>Running on Colab</b>
        <small>Your computer is off · Colab stops when idle</small></div></div>`;
    }
    if (!offline()) return '<div id="offBanner" hidden></div>';
    const at = S.cache && S.cache.at;
    const colab = colabLink();
    const synced = !at ? 'Not synced yet' : ago(at) === 'now' ? 'Synced just now' : `Synced ${ago(at)} ago`;
    return `<div id="offBanner" class="banner"><span class="b-ic">${icon('moon', 18)}</span><div class="b-t"><b>Computer is off</b>
      <small>${synced} · ${S.queued ? `${S.queued} waiting` : 'Messages queue'}</small></div>
      ${colab ? `<a class="b-go" href="${esc(colab)}" target="_blank" rel="noopener">${icon('cloud', 15)}<span>Run in Colab</span></a>` : ''}</div>`;
  }

  // ---------- views ----------
  function render() {
    if (S.unpaired) {
      if (S.codePair) return renderCodePair();
      app.innerHTML = `<div class="pair"><div class="p-logo"><img src="/icon.svg" alt=""></div><h1>Pair this phone</h1>
        <p>Open Drift on your computer, go to <b>Settings → Phone and Colab</b>, and scan the QR code.</p></div>`;
      if (S.codePair === undefined) {
        S.codePair = false;
        // The relay page can also pair with a short code (the computer's own page cannot).
        fetch('/api/pair', { cache: 'no-store' }).then((r) => r.json()).then((j) => { if (j && j.relay) { S.codePair = true; render(); } }).catch(() => {});
      }
      return;
    }
    app.classList.remove('lock');
    if (S.view === 'chat' && S.thread) return renderChat();
    if (S.offlineMsg && !S.agents.length) {
      app.innerHTML = `<div class="pair"><div class="p-logo"><img src="/icon.svg" alt=""></div><h1>Can't reach your computer</h1><p>${esc(S.offlineMsg)}</p></div>`;
      return;
    }
    const h = new Date().getHours();
    const greet = h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 18 ? 'Good afternoon' : 'Good evening';
    const team = S.tab === 'team';
    const again = !!$('.home', app);
    app.innerHTML = `<div class="home ${again ? 'still' : ''}" id="home">
      <header class="hero">
        <div class="hero-top"><span class="brand"><img src="/icon.svg" alt="">Drift</span>
          <span class="hero-r"><span data-status>${statusHtml()}</span><button class="ib" id="gearBtn" aria-label="Settings">${icon('gear', 22)}</button></span></div>
        <h1>${greet}</h1>
      </header>
      ${bannerHtml()}
      ${team ? '' : '<div class="sec-h"><span>Agents</span></div><section class="agents" id="agents"></section>'}
      <section id="pending"></section>
      <div class="sec-h"><span>${team ? 'Team chats' : 'Recent chats'}</span><span class="count" id="listCount"></span></div>
      <label class="search">${icon('search', 16)}<input id="q" type="search" placeholder="Search chats" autocomplete="off" value="${esc(S.q)}"></label>
      <section class="list" id="list"></section>
      <nav class="dock"><div class="tabs">
          <button data-tab="home" class="${team ? '' : 'on'}" aria-label="All chats">${icon('home', 20)}</button>
          <button data-tab="team" class="${team ? 'on' : ''}" aria-label="Team chats">${icon('team', 20)}</button></div>
        <button class="fab" id="newBtn">${icon('plus', 18)}<span>New chat</span></button></nav>
    </div>`;
    $('#newBtn').onclick = () => { vib(); if (team && S.agents.length >= 2) S.mode = 'team'; openChat(null); };
    $('#gearBtn').onclick = () => { vib(); settingsSheet(); };
    $('#q').oninput = (e) => { S.q = e.target.value; renderList(); };
    $$('[data-tab]').forEach((b) => (b.onclick = () => { if (S.tab === b.dataset.tab) return; vib(); S.tab = b.dataset.tab; render(); }));
    renderAgents();
    renderPending();
    renderList();
  }

  // Pair by typing the code from the computer. Works inside an app added to the home screen,
  // which keeps its own storage and so never sees a QR code scanned in the browser.
  function renderCodePair() {
    app.innerHTML = `<div class="pair"><div class="p-logo"><img src="/icon.svg" alt=""></div><h1>Pair this phone</h1>
      <p>In Drift on your computer, open <b>Settings → Phone and Colab</b> and press <b>Get code</b>. Type it here.</p>
      <form id="codeForm" class="code-form"><input id="codeIn" class="code-in" placeholder="XXXX-XXXX" maxlength="9" autocomplete="one-time-code" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go">
        <button class="done" id="codeGo">Pair</button></form>
      <p class="code-err" id="codeErr"></p>
      <p class="code-tip">Want an app icon? Add this page to your home screen first, then pair from there.</p></div>`;
    const inp = $('#codeIn');
    inp.oninput = () => {
      const v = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      inp.value = v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v;
    };
    $('#codeForm').onsubmit = async (e) => {
      e.preventDefault();
      const go = $('#codeGo');
      $('#codeErr').textContent = '';
      go.disabled = true;
      go.textContent = 'Pairing…';
      try {
        await pairWithCode(inp.value);
        location.reload();
      } catch (err) {
        $('#codeErr').textContent = err.message || 'That did not work. Try a new code.';
        go.disabled = false;
        go.textContent = 'Pair';
      }
    };
  }

  async function pairWithCode(code) {
    const norm = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (norm.length !== 8) throw new Error('The code has 8 letters and numbers, like ABCD-2345.');
    const te = new TextEncoder();
    const fromB64 = (x) => { x = String(x).replace(/-/g, '+').replace(/_/g, '/'); while (x.length % 4) x += '='; return Uint8Array.from(atob(x), (c) => c.charCodeAt(0)); };
    const salt = te.encode('hivemind-pair-v1');
    const base = await crypto.subtle.importKey('raw', te.encode(norm), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 210000, hash: 'SHA-256' }, base, 512));
    const id = Array.from(bits.slice(0, 32), (b) => b.toString(16).padStart(2, '0')).join('');
    const r = await fetch(`/api/pair?id=${id}`, { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `The relay answered ${r.status}.`);
    const d = JSON.parse(j.blob);
    const key = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['decrypt']);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(d.iv), additionalData: salt }, key, fromB64(d.ct));
    const c = JSON.parse(new TextDecoder().decode(pt));
    if (!c || !c.r || !c.k) throw new Error('That code did not hold a pairing. Make a new one.');
    localStorage.setItem('relay', JSON.stringify({ room: c.r, key: c.k }));
  }

  const stateText = (a) => (offline() ? 'Offline' : a.state === 'working' ? a.lastLine || 'Working…' : a.state === 'limited' ? 'At plan limit' : 'Ready');
  function renderAgents() {
    const el = $('#agents');
    if (!el) { if (S.view === 'chat') composerState(); return; }
    el.innerHTML = S.agents.map((a) => {
      const st = offline() ? 'standby' : a.state;
      const label = offline() ? 'Standby' : a.state === 'working' ? 'Working' : a.state === 'limited' ? 'At limit' : 'Ready';
      return `<div class="ag ${st}" title="${esc(stateText(a))}"><span class="ag-ic">${logo(a.provider, 'md')}</span><b>${esc(a.name)}</b><small><i></i>${label}</small></div>`;
    }).join('') || '<div class="empty">No accounts yet. Add one on your computer.</div>';
  }

  function renderPending() {
    const el = $('#pending');
    if (!el) return;
    const list = S.pendingList;
    el.innerHTML = list.length ? `<div class="sec-h"><span>Waiting to run</span><span class="count">${list.length}</span></div>
      <div class="list pend">${list.map((p) => `<div class="pd">${icon('clock', 14)}<span class="pd-t"><b>${esc(p.title || 'New chat')}</b><small>${esc(p.text.slice(0, 90))}</small></span><span class="th-ago">${ago(p.at)}</span></div>`).join('')}</div>` : '';
  }

  function renderList() {
    const el = $('#list');
    if (!el) return;
    const team = S.tab === 'team';
    const q = S.q.trim().toLowerCase();
    const all = team ? S.threads.filter((t) => t.team) : S.threads;
    const list = q ? all.filter((t) => plainTitle(t.title).toLowerCase().includes(q) || ((agent(t.agentId) || {}).name || '').toLowerCase().includes(q)) : all;
    const cnt = $('#listCount');
    if (cnt) cnt.textContent = list.length || '';
    el.innerHTML = list.map((t) => {
      const a = agent(t.agentId);
      const saved = !t.away && (!offline() || (S.cache && S.cache.threads && S.cache.threads[t.id]));
      const sub = t.away ? 'On your computer' : !saved ? 'Not saved on this phone' : t.team ? 'Team chat' : (a || {}).name || '';
      return `<button class="th ${t.running && !offline() ? 'run' : ''} ${saved ? '' : 'dim'}" data-id="${t.id}">
        <span class="th-ic">${t.team ? icon('team', 18) : a ? logo(a.provider, 'sm') : icon('chat', 17)}</span>
        <span class="th-t"><b>${esc(plainTitle(t.title))}</b><small>${t.running && !offline() ? 'Working…' : esc(sub)}</small></span>
        <span class="th-ago">${ago(t.updated)}</span>${icon('right', 14)}</button>`;
    }).join('') || (q ? `<div class="empty-card"><b>No chats match "${esc(S.q.trim())}"</b><small>Try another word.</small></div>`
      : `<div class="empty-card"><b>${team ? 'No team chats yet' : 'No chats yet'}</b><small>Tap New chat to start one.</small></div>`);
    $$('.th', el).forEach((b) => (b.onclick = () => { vib(); openChat(b.dataset.id); }));
  }

  // Bottom sheet with a title, rows and a Done button. onPick gets the clicked row.
  function openSheet(html, onPick) {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = `<div class="sheet"><i class="grab"></i>${html}<button class="done" id="sheetDone">Done</button></div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('in'));
    const close = () => { wrap.classList.remove('in'); setTimeout(() => wrap.remove(), 320); };
    wrap.onclick = (e) => {
      if (e.target === wrap || e.target.id === 'sheetDone') return close();
      const r = e.target.closest('button.row');
      if (r) { vib(); close(); onPick(r.dataset.act); }
    };
  }

  function settingsSheet() {
    const state = offline() ? 'Computer is off' : S.cloud ? 'Running on Colab' : S.online ? 'Connected' : 'Connecting';
    const via = RELAY ? 'Works from any network' : 'Works on the same Wi-Fi as your computer';
    openSheet(`<h3>Settings</h3><div class="rows">
        <div class="row static"><span class="r-t"><b>${esc(state)}</b><small>${via}</small></span></div>
        <button class="row" data-act="alerts">${icon('bell', 17)}<span class="r-t"><b>Alerts</b><small>${esc(alertState().text)}</small></span></button>
        <button class="row" data-act="look">${icon('brush', 17)}<span class="r-t"><b>Look</b><small>${LOOK === 'ios' ? 'iPhone style' : 'Android style'} · tap to switch</small></span></button>
        <button class="row" data-act="refresh">${icon('refresh', 17)}<span class="r-t"><b>Refresh</b><small>Load chats and accounts again</small></span></button>
        ${RELAY ? `<button class="row bad" data-act="unpair">${icon('unlink', 17)}<span class="r-t"><b>Unpair this phone</b><small>Pair again later with a new code</small></span></button>` : ''}
      </div>`, (act) => {
      if (act === 'refresh') location.reload();
      if (act === 'alerts') toggleAlerts();
      if (act === 'look') { localStorage.setItem('look', LOOK === 'ios' ? 'android' : 'ios'); location.reload(); }
      if (act === 'unpair' && confirm('Unpair this phone? You can pair again with a new code from your computer.')) {
        localStorage.removeItem('relay');
        localStorage.removeItem('cache');
        location.reload();
      }
    });
  }

  // ---------- alerts (Web Push) ----------
  // The computer encrypts a short note to this phone when a chat finishes; the phone's own
  // push service delivers it, even with the page closed.
  const canPush = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function alertState() {
    if (!window.isSecureContext) return { on: false, text: 'Needs the relay link (https). Not on home Wi-Fi links.' };
    if (!('PushManager' in window)) return { on: false, text: /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone ? 'Add this page to your Home Screen first, then open it from there' : 'This browser cannot get alerts' };
    if (Notification.permission === 'denied') return { on: false, text: 'Blocked in your phone settings' };
    return localStorage.getItem('alerts') === 'on' ? { on: true, text: 'On · a note when a chat finishes' } : { on: false, text: 'Off · get a note when a chat finishes' };
  }
  const swReady = canPush() ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
  const keyBytes = (s) => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
  async function toggleAlerts() {
    const st = alertState();
    if (!canPush()) return toast(st.text, true);
    const reg = await swReady;
    if (!reg) return toast('Could not start alerts here.', true);
    try {
      const cur = await reg.pushManager.getSubscription();
      if (st.on) {
        if (cur) { await api('push/unsubscribe', { endpoint: cur.endpoint }).catch(() => {}); await cur.unsubscribe(); }
        localStorage.removeItem('alerts');
        return toast('Alerts off.');
      }
      if ((await Notification.requestPermission()) !== 'granted') return toast('Alerts need permission.', true);
      const { key } = await api('push/key', {});
      const sub = cur || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      await api('push/subscribe', { sub: sub.toJSON() });
      localStorage.setItem('alerts', 'on');
      toast('Alerts on. You get a note when a chat finishes.');
    } catch (e) { toast(e.message || 'Could not turn on alerts.', true); }
  }
  // A tapped alert opens its chat.
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.open && !S.unpaired) openChat(e.data.open); });

  function chatMenu() {
    const t = S.thread;
    const rows = [];
    if (busy()) rows.push(`<button class="row bad" data-act="stop">${icon('stop', 17)}<span class="r-t"><b>Stop work</b><small>Stops every account working in this chat</small></span></button>`);
    if (t.id && !offline()) rows.push(`<button class="row" data-act="refresh">${icon('refresh', 17)}<span class="r-t"><b>Refresh</b><small>Load this chat again</small></span></button>`);
    if (t.messages.length > 8 && !S.showAll) rows.push(`<button class="row" data-act="all">${icon('down', 17)}<span class="r-t"><b>Show all updates</b><small>${t.messages.length} messages</small></span></button>`);
    rows.push(`<button class="row" data-act="back">${icon('back', 17)}<span class="r-t"><b>All chats</b></span></button>`);
    openSheet(`<h3>${esc(t.title ? plainTitle(t.title) : 'New chat')}</h3><div class="rows">${rows.join('')}</div>`, (act) => {
      if (act === 'stop') stop();
      if (act === 'refresh') api(`thread/${t.id}`).then((x) => { S.thread = x; renderChat(); }).catch((e) => toast(e.message, true));
      if (act === 'all') { S.showAll = true; renderChat(); }
      if (act === 'back') back();
    });
  }

  // Old titles can still hold markdown; show them as plain words.
  function plainTitle(t) {
    const s = String(t || '').replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`#>~]+/g, '').replace(/\s+/g, ' ').trim();
    return s || 'Chat';
  }

  async function openChat(id) {
    const known = id && S.threads.find((t) => t.id === id);
    if (known && (known.away || (offline() && !(S.cache && S.cache.threads && S.cache.threads[id])))) {
      return toast(known.away ? 'This chat is on your computer. It opens here once your computer is back.' : 'This chat was not saved on your phone. It opens once your computer is back.');
    }
    S.view = 'chat';
    S.showAll = false;
    if (!id) {
      S.thread = { id: null, title: 'New chat', messages: [] };
      return renderChat();
    }
    S.thread = { id, title: (S.threads.find((t) => t.id === id) || {}).title || '', messages: [], loading: true };
    renderChat();
    try {
      S.thread = await api(`thread/${id}`);
      if (S.thread.team && S.thread.team.agentIds) { S.team = { ids: S.thread.team.agentIds, lead: S.thread.team.leadId }; }
      S.mode = S.thread.messages.some((m) => m.role === 'team') ? 'team' : 'solo';
      if (S.thread.messages.length && !S.pick) S.pick = S.thread.messages.filter((m) => m.agentId).pop()?.agentId || '';
      renderChat();
    } catch (e) { S.thread.loading = false; renderChat(); toast(e.message, true); }
  }

  function back() {
    vib();
    S.view = 'home';
    S.thread = null;
    render();
  }

  function renderChat() {
    const t = S.thread;
    const a = agent(S.pick);
    const again = !!$('.chat', app);
    app.classList.add('lock');
    app.innerHTML = `<div class="chat ${again ? 'still' : ''}">
      <header class="top chat-top"><button class="ib round" id="backBtn" aria-label="Back">${icon('back', 20)}</button>
        <div class="ct"><b>${esc(t.title ? plainTitle(t.title) : 'New chat')}</b><small id="ctSub"></small></div><button class="ib round" id="menuBtn" aria-label="More">${icon('more', 20)}</button></header>
      <main class="msgs" id="msgs">${t.loading ? '<div class="skel"></div><div class="skel s2"></div><div class="skel s3"></div>' : ''}</main>
      <footer class="composer" id="composer">
        <div id="expoSlot"></div>
        <div class="box"><div class="pics" id="pics"></div><textarea id="input" rows="1" placeholder="Message…"></textarea>
          <div class="box-row"><button class="picb" id="picBtn" aria-label="Add photos">${icon('image', 18)}</button><input type="file" id="picIn" accept="image/*" multiple hidden>
            <div class="who" id="who"></div><button class="sendb" id="sendBtn" aria-label="Send">${icon('send', 18)}</button></div></div>
      </footer></div>`;
    $('#backBtn').onclick = back;
    $('#menuBtn').onclick = () => { vib(); chatMenu(); };
    const msgs = $('#msgs');
    msgs.onclick = (e) => {
      if (e.target.closest('#prevBtn')) { vib(); S.showAll = true; renderChat(); return; }
      const rn = e.target.closest('[data-run]');
      if (rn) { startRun(rn.dataset.run, rn); return; }
      const b = e.target.closest('[data-more]');
      if (!b) return;
      const id = b.dataset.more;
      if (opened.has(id)) opened.delete(id); else opened.add(id);
      const box = b.closest('[data-id]');
      const m = box && S.thread && S.thread.messages.find((x) => x.id === box.dataset.id);
      if (m) { const top = box.getBoundingClientRect().top; box.outerHTML = msgHtml(m); const nb = msgs.querySelector(`[data-id="${CSS.escape(m.id)}"]`); if (nb) { nb.classList.add('still'); if (!opened.has(id)) msgs.scrollTop += nb.getBoundingClientRect().top - top; } }
    };
    if (!t.loading && !t.messages.length) {
      msgs.innerHTML = `<div class="hello-chat"><span class="hc-orb">${S.mode === 'team' ? icon('team', 22) : a ? logo(a.provider, 'lg') : icon('logo', 22)}</span>
        <b>${S.mode === 'team' ? 'What should the team build?' : `Ask ${esc((a || {}).name || 'an account')}`}</b>
        <small>${offline() ? 'Your computer is off. This runs when it is back.' : 'It runs on your computer, in your projects.'}</small></div>`;
    }
    // Long chats open on the latest updates; older ones load on a tap.
    const cut = !S.showAll && t.messages.length > 8 ? t.messages.length - 6 : 0;
    if (cut) msgs.insertAdjacentHTML('beforeend', `<button class="prev" id="prevBtn">Previous updates · Show all${icon('down', 13)}</button>`);
    for (const m of t.messages.slice(0, cut)) if (m.text && !typing.has(m.id)) typed.set(m.id, m.text.length);
    for (const m of t.messages.slice(cut)) {
      msgs.insertAdjacentHTML('beforeend', msgHtml(m));
      if (m.text && !typing.has(m.id)) typed.set(m.id, m.text.length); // already on screen: only new words get typed
    }
    paintPending();
    paintExpo();
    msgs.scrollTop = msgs.scrollHeight;
    const input = $('#input');
    input.oninput = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } };
    $('#sendBtn').onclick = () => (busy() ? stop() : send());
    $('#picBtn').onclick = () => {
      if (offline()) return toast('Photos go when your computer or Colab is on.', true);
      if (S.pics.length >= 4) return toast('Up to 4 photos per message.', true);
      vib(); $('#picIn').click();
    };
    $('#picIn').onchange = async (e) => {
      const files = [...e.target.files].slice(0, 4 - S.pics.length);
      e.target.value = '';
      for (const f of files) { try { S.pics.push(await shrink(f)); } catch { toast('That photo could not be read.', true); } }
      paintPics();
    };
    $('#pics').onclick = (e) => { const x = e.target.closest('[data-rm]'); if (x) { S.pics.splice(+x.dataset.rm, 1); paintPics(); } };
    paintPics();
    composerState();
  }

  // Photos are made smaller on the phone (longest side 1600 px) so they send quickly.
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
  function paintPics() {
    const el = $('#pics');
    if (!el) return;
    el.innerHTML = S.pics.map((p, i) => `<span class="pic"><img src="${p}" alt=""><button data-rm="${i}" aria-label="Remove">${icon('x', 12)}</button></span>`).join('');
    el.hidden = !S.pics.length;
  }

  // Messages left on the relay for this chat, shown until the computer takes them.
  function paintPending() {
    const box = $('#msgs');
    if (!box || !S.thread) return;
    $$('.pend-m', box).forEach((x) => x.remove());
    const mine = S.pendingList.filter((x) => (x.threadId || null) === (S.thread.id || null));
    if (mine.length) { const hc = $('.hello-chat', box); if (hc) hc.remove(); }
    for (const p of mine) {
      box.insertAdjacentHTML('beforeend', `<div class="m u pend-m"><div class="bub">${esc(p.text)}</div><small>${icon('clock', 11)} Waiting for your computer</small></div>`);
    }
  }

  const busy = () => {
    const t = S.thread;
    if (!t || !t.id || offline()) return false;
    return t.messages.some((m) => m.status === 'running' || (m.role === 'team' && ['planning', 'running', 'reviewing'].includes(m.status)));
  };

  function teamSel() {
    const ids = (S.team && S.team.ids || []).filter(agent);
    const pick = ids.length >= 2 ? ids : S.agents.filter((a) => a.state !== 'limited').map((a) => a.id);
    const lead = S.team && pick.includes(S.team.lead) ? S.team.lead : (pick.find((id) => agent(id).provider === 'claude') || pick[0]);
    return { ids: pick, lead };
  }

  function composerState() {
    const who = $('#who');
    if (!who) return;
    const team = S.mode === 'team';
    if (!agent(S.pick)) S.pick = (S.agents.find((a) => a.state !== 'limited') || S.agents[0] || {}).id || '';
    const sel = teamSel();
    who.innerHTML = `<div class="seg">
        <button data-m="solo" class="${team ? '' : 'on'}">Solo</button>
        <button data-m="team" class="${team ? 'on' : ''}">Team</button></div>
      <button class="pickb" id="pickBtn">${team
        ? `${icon('team', 15)}<span>${sel.ids.length} accounts</span>`
        : agent(S.pick) ? `${logo(agent(S.pick).provider, 'xs')}<span>${esc(pickLabel(agent(S.pick)))}</span>` : '<span>Pick account</span>'}${icon('down', 13)}</button>`;
    $$('[data-m]', who).forEach((b) => (b.onclick = () => {
      if (b.dataset.m === 'team' && S.agents.length < 2) return toast('Team needs two accounts.', true);
      vib(); S.mode = b.dataset.m; composerState();
    }));
    $('#pickBtn').onclick = () => { vib(); sheet(); };
    const b = busy();
    const bx = $('.box'); if (bx) bx.classList.toggle('busy', b);
    const sb = $('#sendBtn');
    sb.classList.toggle('stop', b);
    sb.classList.toggle('later', offline());
    sb.innerHTML = icon(b ? 'stop' : offline() ? 'clock' : 'send', 18);
    $('#input').placeholder = offline() ? 'Leave a message for later…' : team ? 'What should the team build?' : `Message ${(agent(S.pick) || {}).name || ''}…`;
    const sub = $('#ctSub');
    if (sub) {
      const tm = S.thread.messages.filter((m) => m.role === 'team').pop();
      const ws = String(S.thread.workspace || '').split(/[\\/]/).filter(Boolean).pop() || '';
      sub.innerHTML = offline() ? `<span class="st off">${icon('moon', 12)}Offline</span> · Saved copy`
        : b ? `<span class="st on"><i></i>${tm && ['planning', 'running', 'reviewing'].includes(tm.status) ? esc(teamLine(tm)) : 'Working'}</span>`
        : S.cloud ? `<span class="st on">${icon('cloud', 12)}Colab</span>${ws ? ` · ${esc(ws)}` : ''}`
        : S.online ? `<span class="st on"><i></i>Live</span>${ws ? ` · ${esc(ws)}` : ''}` : 'Connecting';
    }
  }

  function teamLine(m) {
    const done = m.tasks.filter((t) => ['done', 'error', 'stopped'].includes(t.status)).length;
    const eta = m.status === 'running' ? etaText(m.etaAt) : '';
    return m.status === 'planning' ? `${m.leadName} is planning` : m.status === 'reviewing' ? `${m.leadName} is reviewing` : `${done} of ${m.tasks.length} tasks done${eta ? ` · ${eta}` : ''}`;
  }
  // A rough guess from how long the finished tasks took.
  function etaText(at) {
    if (!at) return '';
    const min = Math.round((at - Date.now()) / 60000);
    return min <= 0 ? 'almost done' : min < 60 ? `~${min} min left` : `~${Math.round(min / 6) / 10} h left`;
  }

  // The Start button on a command an AI suggested: it runs in a terminal on the computer.
  async function startRun(command, btn) {
    if (!S.thread || !S.thread.id) return;
    if (offline()) return toast('Your computer is off. Start it from there when it is back.', true);
    vib();
    btn.disabled = true;
    btn.textContent = 'Starting…';
    try {
      await api('run', { threadId: S.thread.id, command });
      btn.textContent = 'Started';
      toast('Started in a terminal on your computer.');
    } catch (e) { btn.disabled = false; btn.textContent = 'Start in terminal'; toast(e.message, true); }
  }

  // Expo dev server link: a button that opens it in Expo Go on this phone.
  const EXPO_RX = /^exps?:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?(?:\/[A-Za-z0-9._~%\/-]*)?$/;
  function paintExpo() {
    const slot = $('#expoSlot');
    if (!slot) return;
    const x = S.thread && S.thread.expo;
    if (!x || !x.url || !EXPO_RX.test(x.url) || offline()) { slot.innerHTML = ''; return; }
    const lan = /^exps?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|localhost)/.test(x.url);
    slot.innerHTML = `<div class="expo"><span class="ex-ic">${icon('phone', 16)}</span><div class="ex-t"><b>App running</b><small>${lan ? 'Same Wi-Fi as your computer only' : esc(x.url.replace(/^exps?:\/\//, ''))}</small></div>
      <a class="ex-go" href="${esc(x.url)}">Open in Expo Go</a><button class="ex-x" id="expoX" aria-label="Hide">${icon('x', 14)}</button></div>`;
    $('#expoX').onclick = async () => {
      vib();
      slot.innerHTML = '';
      S.thread.expo = null;
      try { await api('expo/clear', { threadId: S.thread.id }); } catch {}
    };
  }

  // Model and thinking time per account, like the desktop: saved on this phone.
  const EFF_TIER = { none: 0, minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4, max: 5, ultra: 5, persistent: 5 };
  const EFF = { none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
  const savePicks = () => { localStorage.setItem('pickModel', JSON.stringify(S.model)); localStorage.setItem('pickEffort', JSON.stringify(S.effort)); };
  const pickModels = (a) => (a && a.models && a.models.list) || [];
  function pickEfforts(a) {
    if (!a || !a.models) return [];
    const m = pickModels(a).find((x) => x.id === S.model[a.id]);
    return (m ? m.efforts : a.models.efforts) || [];
  }
  function fixEffort() {
    const a = agent(S.pick);
    const e = a && S.effort[a.id];
    if (e && !pickEfforts(a).includes(e)) { delete S.effort[a.id]; savePicks(); return ''; }
    return e || '';
  }
  function pickLabel(a) {
    const m = pickModels(a).find((x) => x.id === S.model[a.id]);
    const e = S.effort[a.id];
    return [a.name, m ? m.name : '', e ? EFF[e] || e : ''].filter(Boolean).join(' · ');
  }
  function modelSec() {
    const a = agent(S.pick);
    const list = pickModels(a);
    if (!a || !list.length) return '';
    const cur = S.model[a.id] || '';
    const row = (id, name, desc) => `<button class="row ${cur === id ? 'on' : ''}" data-model="${esc(id)}"><span class="r-t"><b>${esc(name)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}</span><span class="tick">${icon('check', 14)}</span></button>`;
    const effs = pickEfforts(a);
    const e = fixEffort();
    return `<h4 class="sh-sub">Model</h4><div class="rows">${row('', 'Auto', 'Let the CLI choose')}${list.map((m) => row(m.id, m.name, m.desc)).join('')}</div>
      ${effs.length ? `<h4 class="sh-sub">Thinking effort</h4>${effSlider(a, effs, e)}` : ''}`;
  }
  // The slider card: level on top, one stop per level, knob dragged or tapped. Auto sits on
  // the model's default, dimmed, until the user moves it.
  function effDef(a, effs) {
    const m = pickModels(a).find((x) => x.id === S.model[a.id]);
    return (m && m.def) || (effs.includes('medium') ? 'medium' : effs[0]);
  }
  function effSlider(a, effs, e) {
    const i = Math.max(0, effs.indexOf(e || effDef(a, effs)));
    const pct = (k) => (effs.length > 1 ? (k / (effs.length - 1)) * 100 : 100);
    return `<div class="ef-card" data-tier="${e ? EFF_TIER[e] || 2 : 0}"><div class="ef-top"><b class="ef-name">${esc(e ? EFF[e] || e : 'Auto')}</b>${e ? '<button class="ef-auto" data-effort="">Auto</button>' : `<small>Model default · ${esc(EFF[effDef(a, effs)] || '')}</small>`}</div>
      <div class="ef-track ${e ? '' : 'auto'}" data-n="${effs.length}" style="--p:${pct(i)}%"><div class="ef-rail"><div class="ef-fill"></div>${effs.map((_, k) => `<i class="ef-dot ${k <= i ? 'in' : ''}" style="left:${pct(k)}%"></i>`).join('')}<div class="ef-knob"></div></div></div>
      <div class="ef-ends"><span>Faster</span><span>Smarter</span></div></div>`;
  }
  function wireEff(root, onPick) {
    const tr = $('.ef-track', root);
    if (!tr) return;
    const a = agent(S.pick);
    const effs = pickEfforts(a);
    let i = -1;
    const at = (x) => { const r = $('.ef-rail', tr).getBoundingClientRect(); return Math.max(0, Math.min(effs.length - 1, Math.round(((x - r.left) / r.width) * (effs.length - 1)))); };
    const show = (k) => {
      if (k === i) return;
      if (i >= 0) vib();
      i = k;
      tr.classList.remove('auto');
      tr.style.setProperty('--p', `${effs.length > 1 ? (k / (effs.length - 1)) * 100 : 100}%`);
      $$('.ef-dot', tr).forEach((d, n) => d.classList.toggle('in', n <= k));
      $('.ef-name', root).textContent = EFF[effs[k]] || effs[k];
      const card = $('.ef-card', root);
      const was = +card.dataset.tier;
      card.dataset.tier = EFF_TIER[effs[k]] || 2;
      // Reaching the top level throws a ring of sparks off the knob.
      if (card.dataset.tier === '5' && was < 5) {
        const kn = $('.ef-knob', tr);
        const sp = document.createElement('div');
        sp.className = 'ef-sparks';
        sp.innerHTML = Array.from({ length: 12 }, (_, n) => { const a = (n / 12) * Math.PI * 2; return `<i style="--x:${(Math.cos(a) * 30).toFixed(1)}px;--y:${(Math.sin(a) * 30).toFixed(1)}px;--c:${['#0a84ff', '#bf5af2', '#ff453a', '#ffd60a', '#30d158'][n % 5]}"></i>`; }).join('');
        kn.appendChild(sp);
        setTimeout(() => sp.parentNode && sp.parentNode.removeChild(sp), 800);
      }
    };
    tr.onpointerdown = (e) => {
      e.preventDefault();
      tr.setPointerCapture(e.pointerId);
      tr.classList.add('drag');
      show(at(e.clientX));
      tr.onpointermove = (ev) => show(at(ev.clientX));
      tr.onpointerup = tr.onpointercancel = () => {
        tr.onpointermove = tr.onpointerup = tr.onpointercancel = null;
        tr.classList.remove('drag');
        onPick(effs[i]);
      };
    };
  }

  // Bottom sheet: pick the account (solo) or the members and lead (team).
  function sheet() {
    const team = S.mode === 'team';
    const sel = teamSel();
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    const rows = () => S.agents.map((a, i) => {
      const on = team ? sel.ids.includes(a.id) : S.pick === a.id;
      return `<button class="row ${on ? 'on' : ''} ${a.state}" data-id="${a.id}" style="--i:${i};--c:${a.color}">${logo(a.provider)}<span class="r-t"><b>${esc(a.name)}</b><small>${esc(stateText(a))}</small></span>
        ${team ? `<span class="crown ${sel.lead === a.id ? 'on' : ''}" data-lead="${a.id}" title="Lead">${icon('crown', 15)}</span>` : ''}<span class="tick">${icon('check', 14)}</span></button>`;
    }).join('');
    wrap.innerHTML = `<div class="sheet"><i class="grab"></i><h3>${team ? 'Team members' : 'Who answers'}</h3>
      ${team ? '<p class="hint">Tap to add or remove. The crown picks the lead who plans and reviews.</p>' : ''}
      <div class="rows">${rows()}</div>${team ? '' : '<div id="mSec"></div>'}<button class="done" id="sheetDone">Done</button></div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('in'));
    const close = () => { wrap.classList.remove('in'); setTimeout(() => wrap.remove(), 320); composerState(); };
    const save = () => { S.team = { ids: sel.ids, lead: sel.lead }; localStorage.setItem('team', JSON.stringify(S.team)); };
    const pickEff = (x) => { if (x) S.effort[S.pick] = x; else delete S.effort[S.pick]; savePicks(); redraw(); };
    const redraw = () => { $('.rows', wrap).innerHTML = rows(); if (!team) { $('#mSec', wrap).innerHTML = modelSec(); wireEff(wrap, pickEff); } };
    if (!team) { $('#mSec', wrap).innerHTML = modelSec(); wireEff(wrap, pickEff); }
    wrap.onclick = (e) => {
      if (e.target === wrap || e.target.id === 'sheetDone') return close();
      const mr = e.target.closest('[data-model]');
      if (mr) { vib(); if (mr.dataset.model) S.model[S.pick] = mr.dataset.model; else delete S.model[S.pick]; fixEffort(); savePicks(); return redraw(); }
      const er = e.target.closest('[data-effort]');
      if (er) { vib(); return pickEff(er.dataset.effort); }
      const lead = e.target.closest('[data-lead]');
      if (lead) { vib(); sel.lead = lead.dataset.lead; if (!sel.ids.includes(sel.lead)) sel.ids.push(sel.lead); save(); return redraw(); }
      const r = e.target.closest('.row');
      if (!r) return;
      vib();
      if (!team) { S.pick = r.dataset.id; localStorage.setItem('pick', S.pick); return redraw(); }
      const id = r.dataset.id;
      if (sel.ids.includes(id)) { if (sel.ids.length <= 2) return toast('A team needs two accounts.', true); sel.ids = sel.ids.filter((x) => x !== id); if (sel.lead === id) sel.lead = sel.ids[0]; } else sel.ids.push(id);
      save(); redraw();
    };
  }

  async function send() {
    const input = $('#input');
    const text = input.value.trim() || (S.pics.length ? 'Look at the attached photo.' : '');
    if (!text || S.sending) return;
    if (S.pics.length && offline()) return toast('Photos go when your computer or Colab is on.', true);
    vib(12);
    S.sending = true;
    const team = S.mode === 'team';
    const sel = teamSel();
    const body = team ? { threadId: S.thread.id, text, mode: 'team', agentIds: sel.ids, leadId: sel.lead } : { threadId: S.thread.id, text, mode: 'solo', agentId: S.pick, model: S.model[S.pick] || '', effort: fixEffort() };
    if (S.pics.length) body.images = S.pics.slice();
    try {
      const r = await api('send', body);
      input.value = '';
      input.style.height = 'auto';
      S.pics = [];
      paintPics();
      if (r && r.queued) {
        S.pendingList.push({ threadId: S.thread.id || null, title: S.thread.id ? S.thread.title : 'New chat', text, at: Date.now() });
        savePending();
        toast(colabLink() ? 'Saved. It runs as soon as Colab or your computer is online.' : 'Saved. It runs when your computer is back.');
        if (!S.thread.id) back(); else { paintPending(); const box = $('#msgs'); if (box) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); }
      } else if (!S.thread.id) { await openChat(r.threadId); } else { const t = await api(`thread/${r.threadId}`); S.thread = t; renderChat(); }
    } catch (e) { toast(e.message, true); } finally { S.sending = false; }
  }

  async function stop() {
    vib(20);
    try { await api('stop', { threadId: S.thread.id }); toast('Stopping…'); } catch (e) { toast(e.message, true); }
  }

  // ---------- messages ----------
  // While a reply streams in, the new words are written out a little at a time.
  const typed = new Map(); // msg id -> characters shown so far
  const typing = new Map(); // msg id -> latest full text being typed
  function typeOut(el, id, full) {
    const first = !typing.has(id);
    typing.set(id, full);
    const body = el.querySelector('.md');
    if (!body) return;
    const shown = typed.get(id) || 0;
    body.innerHTML = window.md(full.slice(0, shown)) + '<span class="caret"></span>';
    if (!first) return; // a loop is already running and will pick up the longer text
    const step = () => {
      const now = typing.get(id);
      const live = document.querySelector(`#msgs [data-id="${CSS.escape(id)}"] .md`);
      if (!live || now == null) { typing.delete(id); return; }
      let n = typed.get(id) || 0;
      if (now.length - n > 2000) n = now.length; // a long burst: show it at once
      if (n >= now.length) { live.innerHTML = window.md(now); typing.delete(id); return; }
      n = Math.min(now.length, n + Math.max(6, Math.ceil((now.length - n) / 8)));
      typed.set(id, n);
      live.innerHTML = window.md(now.slice(0, n)) + (n < now.length ? '<span class="caret"></span>' : '');
      setTimeout(() => requestAnimationFrame(step), 60);
    };
    requestAnimationFrame(step);
  }

  // Long replies and long step lists fold on the phone; a tap opens them and they stay open.
  const opened = new Set();
  const LONG = 650;
  function foldMd(id, text, cls, live) {
    const long = !live && text.length > LONG;
    const open = opened.has(id);
    return `<div class="md ${cls || ''} ${long && !open ? 'clip' : ''}">${window.md(text)}</div>${long ? `<button class="more" data-more="${esc(id)}">${open ? 'Show less' : 'Show all'}${icon('down', 12)}</button>` : ''}`;
  }
  // "Write C:/Users/me/proj/app/page.tsx" reads as "Write page.tsx" on a small screen.
  const shortPath = (t) => String(t || '').replace(/(?:file:\/\/\/?)?(?:[A-Za-z]:)?(?:[\\/][^\s\\/]+)+[\\/]([^\s\\/]+)/g, '$1');
  function stepsHtml(m) {
    const st = m.steps || [];
    if (!st.length) return '';
    const key = `${m.id}:steps`;
    const open = opened.has(key);
    const files = st.filter((x) => x.kind !== 'command').length;
    const cmds = st.length - files;
    const one = (x) => {
      const lab = shortPath(x.label);
      const sp = x.kind === 'command' ? -1 : lab.indexOf(' ');
      const verb = sp > 0 ? lab.slice(0, sp) : x.kind === 'command' ? 'Ran' : lab;
      const rest = sp > 0 ? lab.slice(sp + 1) : x.kind === 'command' ? lab : '';
      return `<div class="stp ${x.done ? 'ok' : 'go'} ${x.err ? 'bad' : ''}"><i class="dot"></i><em>${esc(verb)}</em><span>${esc(rest)}</span></div>`;
    };
    const sum = [files && `${files} file${files > 1 ? 's' : ''}`, cmds && `${cmds} command${cmds > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
    const many = st.length > 3;
    const shown = !many || open ? st : st.slice(-2);
    return `<div class="steps"><div class="stp-h">${icon('term', 17)}<b>${sum}</b>${many ? `<button class="stp-more" data-more="${esc(key)}">${open ? 'Hide' : `Show ${st.length - shown.length} more`}${icon('down', 13)}</button>` : ''}</div>
      <div class="stp-list">${shown.map(one).join('')}</div></div>`;
  }

  function msgHtml(m) {
    if (m.role === 'user') return `<div class="m u" data-id="${m.id}"><div class="bub">${m.pics ? `<span class="bub-pics">${icon('image', 13)}${m.pics} photo${m.pics > 1 ? 's' : ''}</span>` : ''}${esc(m.text || '')}</div>${m.toName ? `<small>To ${esc(m.toName)}</small>` : ''}</div>`;
    if (m.role === 'team') return teamHtml(m);
    const a = agent(m.agentId);
    const run = m.status === 'running' && !offline();
    const tag = m.team ? `<span class="tag">${m.team.phase === 'plan' ? `${icon('crown', 11)}Lead · plan` : m.team.phase === 'answer' ? `${icon('crown', 11)}Lead · answer` : m.team.phase === 'review' ? `${icon('crown', 11)}Lead · review` : `#${esc(m.team.taskId)} ${esc(m.team.taskTitle || '')}`}</span>` : '';
    return `<div class="m a ${run ? 'run' : ''} ${m.error ? 'err' : ''}" data-id="${m.id}" style="--c:${m.color || (a && a.color) || '#8ea3d4'}">
      <div class="a-h">${logo(m.provider || (a && a.provider))}<b>${esc(m.agentName || '')}</b>${tag}</div>
      ${stepsHtml(m)}
      ${m.text ? foldMd(m.id, m.text, '', run || typing.has(m.id)) : run ? `<div class="think"><i></i><i></i><i></i><span>${esc(m.thinking ? m.thinking.split('\n').pop() : 'Thinking')}</span></div>` : ''}
      ${m.error ? `<div class="errt">${esc(m.error)}</div>` : ''}</div>`;
  }

  function teamHtml(m) {
    if (m.direct) return `<div class="m team done" data-id="${m.id}"><div class="tc"><div class="tc-h"><span class="orb">${icon('team', 15)}</span><div><b>Team run</b><small>${esc(m.leadName)} answered, so the team did not start</small></div></div></div></div>`;
    const live = ['planning', 'running', 'reviewing'].includes(m.status) && !offline();
    const done = m.tasks.filter((t) => t.status === 'done').length;
    const pct = m.tasks.length ? Math.round((done / m.tasks.length) * 100) : m.status === 'planning' ? 8 : 100;
    return `<div class="m team ${m.status}" data-id="${m.id}"><div class="tc">
      <div class="tc-h"><span class="orb ${live ? 'live' : ''}">${icon('team', 15)}</span><div><b>Team run</b><small>Lead ${esc(m.leadName)} · ${esc(live ? teamLine(m) : ({ done: 'Done', error: 'Stopped', stopped: 'Stopped' })[m.status] || m.status)}</small></div></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="tasks">${m.tasks.map((t) => `<div class="tk ${t.status}" style="--c:${t.color}"><i class="d"></i><span class="tt">${t.fix ? 'Fix · ' : t.check ? 'Check · ' : ''}${esc(t.title)}</span><span class="tw">${esc(t.agentName)}</span></div>`).join('') || '<div class="tk pending"><i class="d"></i><span class="tt shim">Lead is splitting the work…</span></div>'}</div>
      ${m.events && m.events.length ? `<div class="evs">${m.events.slice(-3).map((e) => `<div>${esc(e.text)}</div>`).join('')}</div>` : ''}
      ${m.summary && !live ? `<div class="sumw">${foldMd(`${m.id}:sum`, m.summary, 'sum', false)}</div>` : ''}${m.error ? `<div class="errt">${esc(m.error)}</div>` : ''}</div></div>`;
  }

  function paintMsg(m, isNew) {
    const box = $('#msgs');
    if (!box) return;
    const hc = $('.hello-chat', box);
    if (hc) hc.remove();
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const old = box.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
    if (!old && !isNew && $('#prevBtn', box)) return;
    const html = msgHtml(m);
    if (old) { old.outerHTML = html; } else {
      const firstPend = $('.pend-m', box);
      if (firstPend) firstPend.insertAdjacentHTML('beforebegin', html); else box.insertAdjacentHTML('beforeend', html);
    }
    const el = box.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
    if (el) {
      if (old) el.classList.add('still');
      // Type out a reply that is streaming in, and finish one that was mid-typing when it ended.
      if (m.role === 'assistant' && m.text && (m.status === 'running' || typing.has(m.id))) typeOut(el, m.id, m.text);
    }
    if (near || isNew) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }

  // ---------- start ----------
  (async () => {
    if (RELAY) {
      try { S.cache = JSON.parse(localStorage.getItem('cache') || 'null'); } catch {}
      render();
      connect(); // the computer's state arrives once the relay says it is online
    } else {
      try {
        Object.assign(S, await api('state'));
        S.online = true;
      } catch {}
      render();
      if (!S.unpaired) connect();
    }
    const op = /(?:^#|&)open=([^&]+)/.exec(location.hash);
    if (op && !S.unpaired) { history.replaceState(null, '', location.pathname); openChat(decodeURIComponent(op[1])); }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !S.unpaired) {
        connect();
        if (S.view === 'chat' && S.thread && S.thread.id && !offline()) api(`thread/${S.thread.id}`).then((t) => { S.thread = t; renderChat(); }).catch(() => {});
      }
    });
  })();
})();
