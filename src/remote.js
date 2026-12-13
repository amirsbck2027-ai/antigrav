// Remote control: a small web app on your own network, so a phone can see chats,
// send messages (solo or team) and stop runs. Off until you turn it on.
// Every request needs the pairing key. The phone gets it once from the QR code,
// then keeps it in a cookie. Optional: a Cloudflare quick tunnel reaches it from anywhere.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { RelayLink, newRoom, newKey: newRelayKey, newPairCode, pairSeal, sealVault, openVault } = require('./relay-client');

// The relay every copy of Hivemind uses unless the user pastes their own. Set once in
// package.json ("hivemind": { "relayUrl": "https://..." }) before a release.
const CLOUD_NOTEBOOK = String(((require('../package.json').hivemind || {}).cloudNotebook) || '');

// Reads a folder's GitHub origin from .git/config without running git. Only https GitHub addresses,
// with any user name or token taken out.
function gitOrigin(dir) {
  try {
    const txt = require('fs').readFileSync(require('path').join(dir, '.git', 'config'), 'utf8');
    const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(txt);
    if (!m) return '';
    let u = m[1].trim();
    const ssh = /^git@github\.com:(.+)$/.exec(u);
    if (ssh) u = `https://github.com/${ssh[1]}`;
    u = u.replace(/^https:\/\/[^@/]+@github\.com\//, 'https://github.com/');
    return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(\.git)?$/.test(u) ? u : '';
  } catch { return ''; }
}

const BUILT_IN_RELAY = String(process.env.HIVEMIND_RELAY_URL || ((require('../package.json').hivemind || {}).relayUrl) || '').trim().replace(/\/+$/, '');

const UI_DIR = path.join(__dirname, '..', 'renderer', 'remote');
const SHARED = path.join(__dirname, '..', 'renderer');
const FILES = {
  '/': [UI_DIR, 'index.html'], '/app.js': [UI_DIR, 'app.js'], '/app.css': [UI_DIR, 'app.css'],
  '/manifest.json': [UI_DIR, 'manifest.json'], '/icon.svg': [UI_DIR, 'icon.svg'],
  '/icon-180.png': [UI_DIR, 'icon-180.png'], '/icon-512.png': [UI_DIR, 'icon-512.png'],
  '/logos.js': [SHARED, 'logos.js'], '/markdown.js': [SHARED, 'markdown.js'],
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const COOKIE = 'hv_key';
const MAX_BODY = 9 * 1024 * 1024; // room for a few photos from the phone

const newKey = () => crypto.randomBytes(24).toString('base64url');

function same(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function clip(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

// What the phone needs from a message. Keeps payloads small.
function slimMsg(m) {
  if (!m) return m;
  if (m.role === 'team') {
    return {
      id: m.id, role: 'team', status: m.status, goal: clip(m.goal, 400), leadName: m.leadName, leadId: m.leadId, round: m.round || 0,
      members: m.members, summary: clip(m.summary, 1500), error: m.error, direct: !!m.direct,
      events: (m.events || []).slice(-6),
        etaAt: m.etaAt || null,
      tasks: (m.tasks || []).map((t) => ({ id: t.id, title: t.title, agentName: t.agentName, agentId: t.agentId, color: t.color, status: t.status, check: !!t.check, fix: !!t.fix })),
    };
  }
  return {
    id: m.id, role: m.role, text: clip(m.text, 20000), status: m.status, error: m.error, t: m.t,
    agentId: m.agentId, agentName: m.agentName, color: m.color, provider: m.provider, toName: m.toName, model: m.model,
    team: m.team ? { phase: m.team.phase, taskId: m.team.taskId, taskTitle: m.team.taskTitle } : null,
    steps: (m.steps || []).slice(-5).map((s) => ({ kind: s.type, label: clip(s.type === 'command' ? s.command : [s.name, s.detail].filter(Boolean).join(' '), 90), done: s.output != null, err: !!s.isError })),
    thinking: m.status === 'running' ? clip(m.thinking, 300) : '',
    pics: m.role === 'user' ? (m.attachments || []).filter((f) => /phone-photo-/.test(f)).length : 0,
  };
}

// Commands the AIs offered to start in this chat (```hivemind-run blocks), newest messages first.
function suggestedRuns(t) {
  const out = [];
  for (const m of (t.messages || []).slice(-40).reverse()) {
    if (m.role !== 'assistant' || !m.text) continue;
    const re = /```hivemind-run[^\n]*\n([\s\S]*?)```/g;
    let x;
    while ((x = re.exec(m.text))) { const c = x[1].split('\n').map((l) => l.trim()).find(Boolean); if (c) out.push(c); }
  }
  return out;
}

function lanUrls(port) {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' && n.family !== 4) continue;
      if (n.internal) continue;
      const vpn = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(n.address) || /tailscale|zerotier|wg/i.test(name);
      out.push({ kind: vpn ? 'vpn' : 'lan', name, url: `http://${n.address}:${port}` });
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'lan' ? -1 : 1));
}

class Remote {
  // kind 'cloud': this is Hivemind in Colab standing in while the computer is off.
  // onSnapshot(snap) sees the relay's last snapshot when the relay hands it over; onYield() runs when
  // the computer comes back and the cloud copy must step aside.
  // onLogins(logins) (Colab only) gets the logins the computer sent; onVaultAt(at) (computer only)
  // hears when the relay last saved them, 0 when it has none.
  constructor({ hub, getConfig, saveConfig, onChange, builtInRelay, kind, onSnapshot, onYield, runCommand, photoDir, onLogins, onVaultAt }) {
    this.hub = hub;
    this.onLogins = onLogins || (() => {});
    this.onVaultAt = onVaultAt || (() => {});
    this.photoDir = photoDir || path.join(os.homedir(), '.hivemind', 'phone-photos');
    this.runCommand = runCommand || null; // (thread, command) -> starts it in a terminal of that chat
    this.kind = kind === 'cloud' ? 'cloud' : 'pc';
    this.onSnapshot = onSnapshot || (() => {});
    this.onYield = onYield || (() => {});
    this.known = { repos: {}, cloud: null, threads: [] }; // carried in every snapshot, so neither host forgets them
    this.builtInRelay = builtInRelay === undefined ? BUILT_IN_RELAY : String(builtInRelay || '').replace(/\/+$/, '');
    this.getConfig = getConfig;
    this.saveConfig = saveConfig;
    this.onChange = onChange || (() => {});
    this.server = null;
    this.clients = new Set();
    this.bad = new Map(); // ip -> { n, until }
    this.tunnel = { state: 'off', url: '', error: '' };
    this.tunnelProc = null;
    this.error = '';
    this.lastSeen = 0;
    hub.on('msg', (m) => { this.broadcast('msg', { threadId: m.threadId, msg: slimMsg(m.msg) }); if (this.link && m.msg && m.msg.status !== 'running') this.cacheSoon(); });
    hub.on('thread', () => { this.broadcast('threads', this.threads()); if (this.link) this.cacheSoon(); });
    hub.on('expo', (e) => this.broadcast('expo', e));
    hub.on('agents', () => this.broadcastSoon('agents'));
  }

  cfg() {
    const c = this.getConfig();
    c.remote = c.remote || {};
    if (!c.remote.key) { c.remote.key = newKey(); this.saveConfig(); }
    if (!c.remote.port) c.remote.port = 7788;
    if (!c.remote.relayRoom || !c.remote.relayKey) { c.remote.relayRoom = newRoom(); c.remote.relayKey = newRelayKey(); this.saveConfig(); }
    return c.remote;
  }

  // The user's own relay if they pasted one, otherwise the built-in one.
  relayUrl(r = this.cfg()) {
    return String(r.relayUrl || this.builtInRelay || '').replace(/\/+$/, '');
  }

  // The relay is on unless the user turned it off. With no relay address at all it stays off.
  relayOn(r = this.cfg()) {
    return r.relayOn === undefined ? !!this.relayUrl(r) : !!r.relayOn;
  }

  // ---------- relay: reach the phone from anywhere ----------
  relayPair() {
    const r = this.cfg();
    return `${this.relayUrl(r)}/#r=${r.relayRoom}&k=${r.relayKey}`;
  }

  startRelay() {
    const r = this.cfg();
    this.stopRelay();
    if (!this.relayOn(r) || !this.relayUrl(r) || !(this.server && this.server.listening)) return;
    this.link = new RelayLink({
      url: this.relayUrl(r), room: r.relayRoom, key: r.relayKey,
      route: (m, p, b) => this.route(m, p, b),
      onChange: () => this.onChange(),
      // Wait a moment first: the relay hands over its last snapshot right after joining, and that
      // gets merged in before this side writes a new one.
      onOpen: () => this.cacheSoon(3000),
      kind: this.kind,
      onCache: (snap) => this.gotSnapshot(snap),
      onYield: () => this.onYield(),
      onVaultAt: (at) => this.onVaultAt(at),
      onVault: (d) => {
        const c = this.cfg();
        if (!c.colabSecret) return;
        let v = null;
        try { v = openVault(c.colabSecret, c.relayRoom, d); } catch { return; } // sealed for another Colab key
        if (v && v.v === 1) this.onLogins(v);
      },
      queuedSeen: (id) => !!(this.cfg().queuedIds || {})[id],
      markQueued: (id) => {
        const c = this.cfg();
        const ids = c.queuedIds || {};
        for (const [k, t] of Object.entries(ids)) if (Date.now() - t > 8 * 864e5) delete ids[k];
        ids[id] = Date.now();
        c.queuedIds = ids;
        this.saveConfig();
      },
    });
    this.link.start();
  }

  // ---------- offline snapshot ----------
  // What the phone shows while this computer is off: accounts, chats and the latest messages,
  // sealed with the pairing key before it leaves, so the relay cannot read it.
  snapshot(nThreads, nMsgs, textMax) {
    const st = this.state();
    const threads = {};
    for (const t of st.threads.slice(0, nThreads)) {
      const full = this.hub.thread(t.id);
      if (!full) continue;
      threads[t.id] = {
        id: full.id, title: full.title, workspace: full.workspace, team: full.team || null,
        messages: full.messages.slice(-nMsgs).map(slimMsg).map((m) => (m.text && m.text.length > textMax ? { ...m, text: clip(m.text, textMax) } : m)),
      };
    }
    return { v: 1, at: Date.now(), state: { ...st, agents: st.agents.map((a) => ({ ...a, state: 'offline', lastLine: '' })) }, threads, repos: this.repos(), cloud: this.cloudInfo(), by: this.kind };
  }

  gotSnapshot(snap) {
    if (!snap || snap.v !== 1) return;
    if (snap.repos && typeof snap.repos === 'object') for (const [k, v] of Object.entries(snap.repos)) if (typeof v === 'string' && /^https:\/\/github\.com\//.test(v)) this.known.repos[k] = v;
    if (snap.cloud && typeof snap.cloud.notebook === 'string' && this.kind === 'cloud') this.known.cloud = { notebook: snap.cloud.notebook };
    // Colab only holds the chats it was handed. Keep the computer's full list, so the phone still
    // lists every chat (and Colab's own snapshot does not shrink it to those few).
    if (this.kind === 'cloud' && snap.state && Array.isArray(snap.state.threads)) {
      this.known.threads = snap.state.threads.filter((t) => t && typeof t.id === 'string').slice(0, 200)
        .map((t) => ({ id: t.id, title: String(t.title || 'Chat').slice(0, 120), updated: +t.updated || 0, workspace: String(t.workspace || ''), pinned: !!t.pinned, agentId: t.agentId || null, team: !!t.team, running: false, away: !this.hub.thread(t.id) || !!t.away }));
    }
    try { this.onSnapshot(snap); } catch {}
    if (this.hub.mergeThreads(snap.threads)) this.cacheSoon(5000);
  }

  // The GitHub address of each chat's folder, so Hivemind in Colab can clone it.
  repos() {
    const out = { ...this.known.repos };
    for (const t of this.hub.threads.slice(0, 40)) {
      if (!t.workspace || out[t.workspace]) continue;
      const url = gitOrigin(t.workspace);
      if (url) out[t.workspace] = url;
    }
    return out;
  }

  // Where the Colab notebook lives. Set in Settings, otherwise this app's own GitHub repo.
  cloudInfo() {
    if (this.kind === 'cloud') return this.known.cloud;
    const r = this.cfg();
    return { notebook: r.cloudNotebook || CLOUD_NOTEBOOK };
  }

  // What Hivemind in Colab needs to stand in for this computer: the relay address and this room's key.
  // The user pastes it into a Colab secret; anyone with it can act as this computer, like the QR code.
  // c is a secret only this computer and Colab know: it seals the logins sent to Colab.
  cloudKey() {
    const r = this.cfg();
    const url = this.relayUrl(r);
    if (!url) throw new Error('Turn on the Hivemind relay first.');
    if (!r.colabSecret) { r.colabSecret = newRelayKey(); this.saveConfig(); }
    return Buffer.from(JSON.stringify({ v: 1, u: url, r: r.relayRoom, k: r.relayKey, c: r.colabSecret })).toString('base64url');
  }

  // Leaves the AI logins on the relay, sealed for Colab only. null removes them.
  async sendVault(logins) {
    const r = this.cfg();
    if (!this.link || this.link.state !== 'on') throw new Error('Turn on the Hivemind relay first, and wait until it says Connected.');
    if (logins === null) return this.link.pushVault(null);
    if (!r.colabSecret) { r.colabSecret = newRelayKey(); this.saveConfig(); }
    return this.link.pushVault(sealVault(r.colabSecret, r.relayRoom, { v: 1, at: Date.now(), ...logins }));
  }

  pushCache(l = this.link) {
    if (!l || l.state !== 'on') return false;
    for (const [n, m, x] of [[12, 30, 6000], [8, 20, 3000], [5, 12, 1500], [3, 6, 800], [0, 0, 0]]) if (l.pushCache(this.snapshot(n, m, x))) return true;
    return false;
  }

  // Keep the relay's copy fresh, but write it at most about once a minute (free plan limits).
  // Hivemind in Colab writes it within seconds: it can be sent home at any moment, and the computer
  // picks up its chats from this copy.
  cacheSoon(wait = this.kind === 'cloud' ? 2000 : 60000) {
    clearTimeout(this.cacheTimer);
    if (wait === 0) { this.lastCache = Date.now(); this.pushCache(); return; }
    const due = Math.max(this.kind === 'cloud' ? 1000 : 5000, (this.lastCache || 0) + wait - Date.now());
    this.cacheTimer = setTimeout(() => { this.lastCache = Date.now(); this.pushCache(); }, due);
  }

  // A short code for a phone that opens the relay page by itself (for example from the home screen).
  async pairCode() {
    const r = this.cfg();
    const url = this.relayUrl(r);
    if (!url || !this.link || this.link.state !== 'on') throw new Error('Turn on the Hivemind relay first, and wait until it says Connected.');
    const code = newPairCode();
    const { id, blob } = await pairSeal(code, { r: r.relayRoom, k: r.relayKey });
    const res = await fetch(`${url}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, blob }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(res.status === 404 ? 'This relay is older and has no pairing codes yet. Deploy the relay again.' : j.error || `The relay answered ${res.status}.`);
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires: j.expires || Date.now() + 10 * 60 * 1000, url };
  }

  stopRelay() {
    clearTimeout(this.cacheTimer);
    if (this.link) { const l = this.link; this.link = null; try { this.pushCache(l); } catch {} l.stop(); }
  }

  setRelay({ on, url }) {
    const r = this.cfg();
    if (typeof url === 'string') {
      const u = url.trim().replace(/\/+$/, '');
      if (u && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(u) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(u)) throw new Error('Use the relay address, like https://hivemind-relay.you.workers.dev');
      r.relayUrl = u;
    }
    if (on === true && !this.relayUrl(r)) throw new Error('Paste your relay address first.');
    if (typeof on === 'boolean') r.relayOn = on;
    this.saveConfig();
    this.startRelay();
    this.onChange();
    return this.status();
  }

  status() {
    const r = this.cfg();
    const on = !!(this.server && this.server.listening);
    const k = encodeURIComponent(r.key);
    const urls = on ? lanUrls(r.port).map((u) => ({ ...u, pair: `${u.url}/?k=${k}` })) : [];
    if (this.tunnel.url) urls.unshift({ kind: 'tunnel', name: 'Anywhere (Cloudflare)', url: this.tunnel.url, pair: `${this.tunnel.url}/?k=${k}` });
    const l = this.link;
    if (on && l && l.state === 'on') urls.unshift({ kind: 'relay', name: 'Anywhere (relay)', url: this.relayUrl(r), pair: this.relayPair() });
    return {
      on, port: r.port, urls, error: this.error, clients: this.clients.size + (l ? l.phoneCount : 0), lastSeen: this.lastSeen,
      relay: { on: this.relayOn(r), url: r.relayUrl || '', builtIn: this.builtInRelay || '', state: l ? l.state : 'off', error: l ? l.error : '', phones: l ? l.phoneCount : 0, vaultAt: l ? l.vaultAt : null },
      tunnel: { ...this.tunnel }, cloudflared: this.cloudflared || null, cloudNotebook: (this.cloudInfo() || {}).notebook || '',
    };
  }

  async start() {
    const r = this.cfg();
    r.on = true;
    this.saveConfig();
    if (this.server && this.server.listening) return this.status();
    this.error = '';
    await new Promise((resolve) => {
      const srv = http.createServer((req, res) => this.handle(req, res).catch((e) => this.json(res, 500, { error: e.message })));
      srv.on('error', (e) => {
        this.error = e.code === 'EADDRINUSE' ? `Port ${r.port} is in use. Pick another port.` : e.message;
        this.server = null;
        resolve();
      });
      srv.listen(r.port, '0.0.0.0', () => { this.server = srv; resolve(); });
    });
    this.findCloudflared();
    this.startRelay();
    this.onChange();
    return this.status();
  }

  stop(keepSetting) {
    if (!keepSetting) { this.cfg().on = false; this.saveConfig(); }
    this.stopTunnel();
    this.stopRelay();
    for (const c of this.clients) { try { c.end(); } catch {} }
    this.clients.clear();
    if (this.server) { try { this.server.close(); } catch {} }
    this.server = null;
    this.onChange();
    return this.status();
  }

  // New key: every paired phone must scan again.
  rotate() {
    const r = this.cfg();
    r.key = newKey();
    r.relayRoom = newRoom();
    r.relayKey = newRelayKey();
    r.colabSecret = newRelayKey();
    this.saveConfig();
    if (this.link) this.startRelay();
    for (const c of this.clients) { try { c.end(); } catch {} }
    this.clients.clear();
    this.onChange();
    return this.status();
  }

  setPort(port) {
    port = Math.round(+port);
    if (!(port >= 1024 && port <= 65535)) throw new Error('Port must be 1024 to 65535.');
    this.cfg().port = port;
    this.saveConfig();
    if (this.server) { this.stop(true); return this.start(); }
    return this.status();
  }

  findCloudflared() {
    if (this.cloudflared !== undefined) return;
    this.cloudflared = null;
    execFile(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], { windowsHide: true }, (err, out) => {
      const p = !err && String(out).split(/\r?\n/).find((x) => x.trim());
      this.cloudflared = p ? p.trim() : null;
      this.onChange();
    });
  }

  startTunnel() {
    if (!this.server) throw new Error('Turn remote control on first.');
    if (!this.cloudflared) throw new Error('Install cloudflared to reach Hivemind from anywhere.');
    if (this.tunnelProc) return this.status();
    this.tunnel = { state: 'starting', url: '', error: '' };
    const p = spawn(this.cloudflared, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.cfg().port}`], { windowsHide: true });
    this.tunnelProc = p;
    const read = (d) => {
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(String(d));
      if (m && !this.tunnel.url) { this.tunnel = { state: 'on', url: m[0], error: '' }; this.onChange(); }
    };
    p.stdout.on('data', read);
    p.stderr.on('data', read);
    p.on('error', (e) => { this.tunnel = { state: 'off', url: '', error: e.message }; this.tunnelProc = null; this.onChange(); });
    p.on('close', () => {
      if (this.tunnelProc === p) {
        this.tunnelProc = null;
        if (this.tunnel.state !== 'off') this.tunnel = { state: 'off', url: '', error: this.tunnel.url ? '' : 'The tunnel closed before it was ready.' };
        this.onChange();
      }
    });
    this.onChange();
    return this.status();
  }

  stopTunnel() {
    const p = this.tunnelProc;
    this.tunnelProc = null;
    this.tunnel = { state: 'off', url: '', error: '' };
    if (p) { try { p.kill(); } catch {} }
  }

  // ---------- http ----------
  ip(req) {
    const a = req.socket.remoteAddress || '';
    // Through the tunnel everything comes from this machine; use the visitor's address then.
    if (/^(::ffff:)?127\.|^::1$/.test(a) && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']);
    return a;
  }

  locked(ip) {
    const b = this.bad.get(ip);
    return b && b.n >= 10 && b.until > Date.now();
  }

  strike(ip) {
    const b = this.bad.get(ip) || { n: 0, until: 0 };
    if (b.until < Date.now()) b.n = 0;
    b.n++;
    b.until = Date.now() + 10 * 60 * 1000;
    this.bad.set(ip, b);
  }

  keyOf(req, url) {
    const ck = String(req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
    return url.searchParams.get('k') || req.headers['x-hive-key'] || (ck ? decodeURIComponent(ck.slice(COOKIE.length + 1)) : '');
  }

  head(res, code, type, extra = {}) {
    res.writeHead(code, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
      ...extra,
    });
  }

  // The page itself is not secret; without a key it shows how to pair.
  page(res, code) {
    this.head(res, code, TYPES['.html']);
    res.end(fs.readFileSync(path.join(UI_DIR, 'index.html')));
  }

  json(res, code, body) {
    this.head(res, code, 'application/json');
    res.end(JSON.stringify(body));
  }

  async handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const ip = this.ip(req);
    if (this.locked(ip)) return this.json(res, 429, { error: 'Too many wrong keys. Wait 10 minutes.' });
    const key = this.keyOf(req, url);
    const ok = same(key, this.cfg().key);
    const pathName = url.pathname;

    // Static files: the page loads without the key so it can show "scan to pair".
    if (req.method === 'GET' && FILES[pathName]) {
      if (pathName === '/' && url.searchParams.has('k')) {
        if (!ok) { this.strike(ip); return this.page(res, 401); }
        // Keep the key in a cookie and drop it from the address bar.
        const secure = this.tunnel.url && String(req.headers.host || '').endsWith('trycloudflare.com') ? '; Secure' : '';
        this.head(res, 302, 'text/plain', {
          'Set-Cookie': `${COOKIE}=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`,
          Location: '/',
        });
        return res.end();
      }
      if (pathName === '/' && !ok) return this.page(res, 401);
      const [dir, name] = FILES[pathName];
      const body = fs.readFileSync(path.join(dir, name));
      this.head(res, 200, TYPES[path.extname(name)] || 'application/octet-stream');
      return res.end(body);
    }
    if (!pathName.startsWith('/api/')) { this.head(res, 404, 'text/plain'); return res.end('Not found'); }
    if (!ok) { this.strike(ip); return this.json(res, 401, { error: 'Pair again: scan the QR code in Hivemind.' }); }
    this.lastSeen = Date.now();

    if (req.method === 'GET') {
      if (pathName === '/api/events') return this.events(req, res);
      const r = await this.route('GET', pathName, {});
      return this.json(res, r.status, r.body);
    }
    if (req.method !== 'POST') return this.json(res, 405, { error: 'Method not allowed' });
    // JSON only, and from this page: stops other sites from posting with the cookie.
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return this.json(res, 415, { error: 'JSON only' });
    const origin = req.headers.origin;
    let originHost = '';
    try { originHost = origin ? new URL(origin).host : ''; } catch { originHost = '?'; }
    if (origin && originHost !== req.headers.host) return this.json(res, 403, { error: 'Bad origin' });
    const body = await this.body(req);
    const r = await this.route('POST', pathName, body);
    return this.json(res, r.status, r.body);
  }

  // One request from a paired phone, over the home network or the relay.
  async route(method, p, body) {
    if (method === 'GET') {
      if (p === '/api/state') return { status: 200, body: this.state() };
      const m = /^\/api\/thread\/([\w-]+)$/.exec(p);
      if (m) {
        const t = this.hub.thread(m[1]);
        if (!t) return { status: 404, body: { error: 'Chat not found.' } };
        return { status: 200, body: { id: t.id, title: t.title, workspace: t.workspace, team: t.team || null, expo: t.expo || null, messages: t.messages.slice(-60).map(slimMsg) } };
      }
      return { status: 404, body: { error: 'Not found' } };
    }
    if (method !== 'POST') return { status: 405, body: { error: 'Method not allowed' } };
    try {
      return { status: 200, body: this.action(p, body && typeof body === 'object' ? body : {}) };
    } catch (e) {
      return { status: 400, body: { error: e.message || String(e) } };
    }
  }

  // Photos sent from the phone: up to 4 JPEG/PNG/WebP pictures, 4 MB each, saved as files the AI can open.
  savePhotos(list) {
    if (!Array.isArray(list) || !list.length) return [];
    const out = [];
    fs.mkdirSync(this.photoDir, { recursive: true });
    for (const [i, d] of list.slice(0, 4).entries()) {
      const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(d || ''));
      if (!m) continue;
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > 4 * 1024 * 1024) continue;
      const f = path.join(this.photoDir, `phone-photo-${Date.now()}-${i}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
      fs.writeFileSync(f, buf);
      out.push(f);
    }
    return out;
  }

  action(p, b) {
    const hub = this.hub;
    if (p === '/api/send') {
      const text = String(b.text || '').trim().slice(0, 20000);
      if (!text) throw new Error('Type a message first.');
      let t = b.threadId ? hub.thread(String(b.threadId)) : null;
      if (!t) {
        t = hub.newThread({ agentId: b.agentId });
        hub.emit('thread', t);
      }
      const photos = this.savePhotos(b.images);
      if (b.mode === 'team') {
        const ids = Array.isArray(b.agentIds) ? b.agentIds.map(String) : [];
        const withPics = photos.length ? `${text}\n\nPhotos from my phone:\n${photos.map((f) => `- ${f}`).join('\n')}` : text;
        hub.team.start({ threadId: t.id, agentIds: ids, leadId: String(b.leadId || ''), text: withPics, picks: {} });
      } else {
        hub.send({ threadId: t.id, agentId: String(b.agentId || t.agentId || ''), text, attachments: photos, effort: typeof b.effort === 'string' ? b.effort : '' });
      }
      return { ok: true, threadId: t.id };
    }
    if (p === '/api/stop') {
      const t = hub.thread(String(b.threadId || ''));
      if (!t) throw new Error('Chat not found.');
      if (hub.team.runs.has(t.id)) hub.team.stop(t.id);
      hub.stopThread(t.id);
      return { ok: true };
    }
    if (p === '/api/stopAll') { hub.team.stopAll(); hub.stopAll(); return { ok: true }; }
    if (p === '/api/run') {
      // Only a command an AI put in a hivemind-run block in this chat, started by the user's tap.
      const t = hub.thread(String(b.threadId || ''));
      if (!t) throw new Error('Chat not found.');
      const command = String(b.command || '').trim();
      if (!command || !suggestedRuns(t).includes(command)) throw new Error('That command was not suggested in this chat.');
      if (!this.runCommand) throw new Error('Start it from your computer. Colab has no terminal for this.');
      const r = this.runCommand(t, command);
      if (r && r.error) throw new Error(r.error);
      return { ok: true };
    }
    if (p === '/api/expo/clear') { hub.setExpo(String(b.threadId || ''), ''); return { ok: true }; }
    throw new Error('Unknown action');
  }

  body(req) {
    return new Promise((resolve, reject) => {
      let n = 0;
      const parts = [];
      req.on('data', (d) => {
        n += d.length;
        if (n > MAX_BODY) { reject(new Error('Too big')); req.destroy(); } else parts.push(d);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch { resolve({}); }
      });
      req.on('error', reject);
    });
  }

  threads() {
    const own = this.hub.threadList().filter((t) => !t.empty);
    const ids = new Set(own.map((t) => t.id));
    const away = this.kind === 'cloud' ? this.known.threads.filter((t) => !ids.has(t.id)).map((t) => ({ ...t, away: true })) : [];
    return own.concat(away).sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 200);
  }

  agents() {
    return this.hub.agentStatus().map((a) => ({
      id: a.id, name: a.name, provider: a.provider, color: a.color, state: a.state, lastLine: clip(a.lastLine, 120), threadId: a.threadId,
    }));
  }

  state() {
    const c = this.getConfig();
    return { agents: this.agents(), threads: this.threads(), caveman: (c.settings || {}).caveman || 'off', host: this.kind === 'cloud' ? 'Google Colab' : os.hostname(), cloud: this.kind === 'cloud' };
  }

  events(req, res) {
    this.head(res, 200, 'text/event-stream', { Connection: 'keep-alive' });
    res.write(`event: hello\ndata: ${JSON.stringify(this.state())}\n\n`);
    this.clients.add(res);
    this.onChange();
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); this.clients.delete(res); this.onChange(); });
  }

  broadcast(ev, data) {
    if (this.link && this.link.state === 'on') this.link.event(ev, data);
    if (!this.clients.size) return;
    const line = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) { try { c.write(line); } catch {} }
  }

  broadcastSoon(what) {
    if ((!this.clients.size && !(this.link && this.link.phoneCount)) || this.soon) return;
    this.soon = setTimeout(() => { this.soon = null; if (what === 'agents') this.broadcast('agents', this.agents()); }, 400);
  }
}

module.exports = { Remote, slimMsg, lanUrls };
