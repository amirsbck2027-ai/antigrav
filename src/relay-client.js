// The computer's side of the Hivemind relay. Keeps one WebSocket open to the relay so a phone
// anywhere can reach this app. Everything is encrypted end to end (AES-256-GCM) with a key the
// relay never sees; the phone gets the key from the QR code's #fragment.
const crypto = require('crypto');
const WebSocket = require('ws');

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const unb64 = (s) => Buffer.from(String(s), 'base64url');
const CHUNK = 90 * 1024; // characters per encrypted piece, well under the relay's 256 KiB frame limit
const MAX_SKEW = 5 * 60 * 1000;
const QUEUE_AGE = 7 * 24 * 60 * 60 * 1000; // a message the relay held while this computer was off
const CACHE_MAX = 190 * 1024; // the relay keeps up to 200 KiB of sealed snapshot

function derive(keyB64, room) {
  const ikm = unb64(keyB64);
  const d = (info) => Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.from(room), Buffer.from(info), 32));
  return { enc: d('hv-enc'), host: b64(d('hv-host')), phone: b64(d('hv-phone')) };
}

function seal(encKey, room, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  c.setAAD(Buffer.from(room));
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final(), c.getAuthTag()]);
  return { iv: b64(iv), ct: b64(ct) };
}

function open(encKey, room, d) {
  const iv = unb64(d.iv);
  const all = unb64(d.ct);
  if (iv.length !== 12 || all.length < 17) throw new Error('bad frame');
  const c = crypto.createDecipheriv('aes-256-gcm', encKey, iv);
  c.setAAD(Buffer.from(room));
  c.setAuthTag(all.subarray(all.length - 16));
  return Buffer.concat([c.update(all.subarray(0, all.length - 16)), c.final()]).toString('utf8');
}

// ---- pairing codes ----
// A short code the user types on the phone instead of scanning the QR code. The code is stretched
// with PBKDF2 into a lookup id and a key; the relay keeps only the id and the encrypted room and key,
// for 10 minutes and one pickup.
const CODE_ABC = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O, 1/I/L or U, so it is easy to read out
const PAIR_SALT = 'hivemind-pair-v1';
const PAIR_ITER = 210000;
function newPairCode() {
  let s = '';
  while (s.length < 8) { const b = crypto.randomBytes(1)[0]; if (b < 248) s += CODE_ABC[b % 31]; } // 248 = 31 * 8, so every letter is equally likely
  return s;
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function pairKeys(code) {
  return new Promise((resolve, reject) => crypto.pbkdf2(normCode(code), PAIR_SALT, PAIR_ITER, 64, 'sha256', (e, out) => (e ? reject(e) : resolve({ id: out.subarray(0, 32).toString('hex'), enc: out.subarray(32) }))));
}
async function pairSeal(code, data) {
  const k = await pairKeys(code);
  return { id: k.id, blob: JSON.stringify(seal(k.enc, PAIR_SALT, JSON.stringify(data))) };
}
async function pairOpen(code, blob) {
  const k = await pairKeys(code);
  return JSON.parse(open(k.enc, PAIR_SALT, JSON.parse(blob)));
}

// Splits a message into encrypted pieces: { mid, i, n, s }.
function pieces(encKey, room, text) {
  const mid = crypto.randomBytes(6).toString('hex');
  const n = Math.max(1, Math.ceil(text.length / CHUNK));
  const out = [];
  for (let i = 0; i < n; i++) out.push(seal(encKey, room, JSON.stringify({ mid, i, n, s: text.slice(i * CHUNK, (i + 1) * CHUNK) })));
  return out;
}

// ---- logins for Colab ----
// Sealed with a key made from the Colab key's own secret, so the phones (which only know the room
// key) cannot open them, and the relay cannot either.
const VAULT_SALT = 'hivemind-colab-vault-v1';
function vaultKey(secret) {
  return Buffer.from(crypto.hkdfSync('sha256', unb64(secret), Buffer.from(VAULT_SALT), Buffer.from('hv-vault'), 32));
}
const sealVault = (secret, room, obj) => seal(vaultKey(secret), `${VAULT_SALT}|${room}`, JSON.stringify(obj));
const openVault = (secret, room, d) => JSON.parse(open(vaultKey(secret), `${VAULT_SALT}|${room}`, d));

const newRoom = () => crypto.randomBytes(16).toString('base64url');
const newKey = () => crypto.randomBytes(32).toString('base64url');

class RelayLink {
  // route(method, path, body) -> { status, body } (may be async)
  // queuedSeen(id) -> true if that held message already ran; markQueued(id) remembers it.
  // kind 'cloud': a stand-in host (Hivemind in Colab). onCache(snapshot) gets the relay's last
  // snapshot when this host joins; onYield() runs when the real computer comes back.
  constructor({ url, room, key, route, onChange, onOpen, queuedSeen, markQueued, kind, onCache, onYield, onVault, onVaultAt }) {
    this.kind = kind === 'cloud' ? 'cloud' : 'pc';
    this.onVault = onVault || (() => {});
    this.onVaultAt = onVaultAt || (() => {});
    this.vaultAt = null; // when the relay last got logins for Colab (0: none); null until it says
    this.onCache = onCache || (() => {});
    this.onYield = onYield || (() => {});
    this.url = String(url || '').replace(/\/+$/, '');
    this.room = room;
    this.keys = derive(key, room);
    this.route = route;
    this.onChange = onChange || (() => {});
    this.onOpen = onOpen || (() => {});
    this.queuedSeen = queuedSeen || (() => false);
    this.markQueued = markQueued || (() => {});
    this.state = 'off';
    this.error = '';
    this.hostOnline = false;
    this.phones = new Set();
    this.lastPhone = 0;
    this.partial = new Map();
    this.seen = new Map();
    this.delay = 1000;
    this.queued = new Map(); // msg id -> latest event, sent at most 4 times a second
  }

  wsUrl() {
    const base = this.url.replace(/^http/, 'ws');
    const q = new URLSearchParams({ room: this.room, role: 'host', token: this.keys.host, phone: crypto.createHash('sha256').update(this.keys.phone).digest('hex') });
    if (this.kind === 'cloud') q.set('kind', 'cloud');
    return `${base}/api/ws?${q}`;
  }

  start() {
    if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(this.url)) {
      this.state = 'error';
      this.error = 'The relay address must start with https://';
      this.onChange();
      return;
    }
    this.stopped = false;
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    this.state = this.state === 'on' ? 'on' : 'connecting';
    this.onChange();
    let ws;
    try {
      ws = new WebSocket(this.wsUrl(), { handshakeTimeout: 15000, maxPayload: 512 * 1024 });
    } catch (e) {
      return this.retry(e.message);
    }
    this.ws = ws;
    ws.on('open', () => {
      this.delay = 1000;
      this.state = 'on';
      this.error = '';
      clearInterval(this.pinger);
      this.pinger = setInterval(() => this.raw({ t: 'ping' }), 25000);
      this.onChange();
      this.onOpen();
    });
    ws.on('message', (data) => this.onFrame(data.toString('utf8')));
    // With this listener set, ws leaves the request open, so close it here. Otherwise the
    // computer waits for the handshake to time out and only says "handshake timed out".
    let answered = '';
    ws.on('unexpected-response', (_req, res) => {
      const c = res.statusCode;
      answered = c === 200 || c === 404
        ? 'This address is not the Hivemind relay yet. In the relay folder run npx wrangler deploy, then try again.'
        : `The relay answered with error ${c}.`;
      this.lastErr = answered;
      res.resume();
      ws.terminate(); // ends the request and fires close, which retries with this message
    });
    ws.on('error', (e) => { this.lastErr = answered || (/handshake has timed out/i.test(e.message) ? 'The relay did not answer in time. Check the address and your internet.' : e.message); });
    ws.on('close', (code, reason) => {
      clearInterval(this.pinger);
      if (this.ws !== ws) return;
      this.ws = null;
      this.phones.clear();
      if (this.stopped) return;
      const why = String(reason || '');
      if (code === 4410) { this.fail(this.kind === 'cloud' ? 'Your computer is on, so Hivemind in Colab stepped aside.' : 'Another copy is using this room.'); return this.onYield(); }
      if (code === 4403) return this.fail('The relay already knows this room with another key. Make a new pairing key.');
      if (code === 4409) return this.fail('Another copy of Hivemind is using this pairing key. Close it, or make a new pairing key here.');
      if (code === 4400) return this.fail('The relay did not accept this computer. Make a new pairing key.');
      // Anything else: the network dropped or the relay restarted. Reconnect.
      this.retry(this.lastErr || why || '');
    });
  }

  retry(err, wait) {
    if (this.stopped) return;
    this.state = 'connecting';
    if (err) this.error = err;
    this.onChange();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), wait || this.delay);
    this.delay = Math.min(this.delay * 2, 30000);
  }

  fail(err) {
    this.state = 'error';
    this.error = err;
    this.stopped = true;
    this.onChange();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.pinger);
    for (const q of this.queued.values()) clearTimeout(q.timer);
    this.queued.clear();
    const ws = this.ws;
    this.ws = null;
    if (ws) { try { ws.close(1000); } catch {} }
    this.state = 'off';
    this.phones.clear();
    this.onChange();
  }

  raw(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  // Leaves a sealed snapshot on the relay, for phones that open while this computer is off.
  // Returns false when it is too big; the caller sends a smaller one.
  pushCache(obj) {
    const d = seal(this.keys.enc, this.room, JSON.stringify(obj));
    if (d.ct.length + 64 > CACHE_MAX) return false;
    this.raw({ t: 'cache', d });
    return true;
  }

  // Logins for Colab, already sealed with sealVault, or null to remove them from the relay.
  // Resolves with the time the relay saved them (0 when removed).
  pushVault(d) {
    return new Promise((resolve, reject) => {
      if (this.state !== 'on' || !this.ws) return reject(new Error('The relay is not connected right now.'));
      const done = (fn, v) => { clearTimeout(timer); this.vaultWait = null; fn(v); };
      const timer = setTimeout(() => done(reject, new Error('The relay did not save the logins. It may need the latest version: deploy the relay again.')), 8000);
      this.vaultWait = (m) => (m.error ? done(reject, new Error('The logins are too big for the relay.')) : done(resolve, m.at || 0));
      this.raw({ t: 'vault', d });
    });
  }

  sendMsg(obj, to) {
    for (const d of pieces(this.keys.enc, this.room, JSON.stringify(obj))) this.raw(to ? { t: 'msg', d, to } : { t: 'msg', d });
  }

  // Live events go out only while a phone is connected. A reply that is still being written
  // changes many times a second; the phone gets its latest state at most 4 times a second.
  event(ev, data) {
    if (!this.phones.size && Date.now() - this.lastPhone > 120000) return;
    const id = ev === 'msg' && data && data.msg && data.msg.id;
    if (!id) return this.sendMsg({ ev, data });
    const done = data.msg.status && data.msg.status !== 'running';
    const q = this.queued.get(id);
    if (q) { q.data = data; if (!done) return; clearTimeout(q.timer); }
    if (done || !q) {
      if (q) this.queued.delete(id);
      this.sendMsg({ ev, data });
      if (done) return;
    }
    const entry = { data: null, timer: null };
    entry.timer = setTimeout(() => {
      this.queued.delete(id);
      if (entry.data) this.sendMsg({ ev, data: entry.data });
    }, 250);
    this.queued.set(id, entry);
  }

  get phoneCount() { return this.phones.size; }

  onFrame(text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (m.t === 'sys') {
      if (Array.isArray(m.phones)) this.phones = new Set(m.phones.filter((x) => typeof x === 'string'));
      if (m.phone === 'join' && m.from) this.phones.add(m.from);
      if (m.phone === 'leave' && m.from) this.phones.delete(m.from);
      this.onChange();
      return;
    }
    if (m.t === 'vault-at') {
      this.vaultAt = +m.at || 0;
      if (this.vaultWait) this.vaultWait(m);
      try { this.onVaultAt(this.vaultAt); } catch {}
      return;
    }
    if (m.t === 'vault' && m.d && this.kind === 'cloud') { try { this.onVault(m.d, m.at); } catch {} return; }
    if (m.t === 'cache' && m.d) {
      let snap = null;
      try { snap = JSON.parse(open(this.keys.enc, this.room, m.d)); } catch {} // sealed with our key, or not ours
      if (snap && typeof snap === 'object') { try { this.onCache(snap, m.at); } catch {} }
      return;
    }
    if (m.t !== 'msg' || !m.d) return;
    let part;
    try { part = JSON.parse(open(this.keys.enc, this.room, m.d)); } catch { return; } // not from a paired phone
    const whole = this.join(part);
    if (whole == null) return;
    let req;
    try { req = JSON.parse(whole); } catch { return; }
    if (m.q === true) return this.handleQueued(req);
    if (m.from) { this.phones.add(m.from); this.lastPhone = Date.now(); }
    this.handle(req, m.from);
  }

  // A message a phone left while this computer was off. Only new messages run, and only once:
  // the relay could hand the same one over twice, so ids are remembered for a week.
  async handleQueued(req) {
    if (!req || req.q !== true || typeof req.id !== 'string' || req.id.length > 40) return;
    const age = Date.now() - (+req.ts || 0);
    if (!(age > -MAX_SKEW && age < QUEUE_AGE) || this.queuedSeen(req.id)) return;
    if (req.method !== 'POST' || !['/api/send', '/api/stop'].includes(req.path)) return;
    this.markQueued(req.id);
    let r;
    try {
      r = await this.route('POST', String(req.path), { ...(req.body || {}), queued: true });
    } catch (e) {
      r = { status: 500, body: { error: e.message || String(e) } };
    }
    this.sendMsg({ re: req.id, status: r.status, body: r.body, queued: true });
  }

  join(p) {
    if (!p || typeof p.mid !== 'string' || !(p.n >= 1) || p.n > 64) return null;
    if (p.n === 1) return p.s;
    const got = this.partial.get(p.mid) || { parts: [], t: Date.now() };
    got.parts[p.i] = p.s;
    this.partial.set(p.mid, got);
    for (const [k, v] of this.partial) if (Date.now() - v.t > 60000) this.partial.delete(k);
    if (got.parts.filter((x) => x != null).length < p.n) return null;
    this.partial.delete(p.mid);
    return got.parts.join('');
  }

  async handle(req, from) {
    if (!req || typeof req.id !== 'string' || req.id.length > 40) return;
    // A copied old message is refused: too old, or already handled.
    if (!(Math.abs(Date.now() - (+req.ts || 0)) < MAX_SKEW) || this.seen.has(req.id)) return this.sendMsg({ re: req.id, status: 400, body: { error: 'Old or repeated message. Check the phone clock.' } }, from);
    this.seen.set(req.id, Date.now());
    if (this.seen.size > 500) for (const [k, t] of this.seen) if (Date.now() - t > MAX_SKEW * 2) this.seen.delete(k);
    let r;
    try {
      r = await this.route(String(req.method || 'GET'), String(req.path || ''), req.body || {});
    } catch (e) {
      r = { status: 500, body: { error: e.message || String(e) } };
    }
    this.sendMsg({ re: req.id, status: r.status, body: r.body }, from);
  }
}

module.exports = { CACHE_MAX, RelayLink, derive, seal, open, sealVault, openVault, pieces, newRoom, newKey, newPairCode, pairKeys, pairSeal, pairOpen };
