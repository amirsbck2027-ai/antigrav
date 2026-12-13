// One relay room: the computer ("host") and its paired phones. The same logic runs on
// Cloudflare (one Durable Object per room) and in the local Node server (lib/dev.mjs).
// The relay never sees what they say: messages are encrypted end to end with a key that only
// the computer and the phone know (it travels in the QR code's #fragment, which browsers never send).
// It only checks tokens derived from that key, so only the paired devices can join a room.
//
// env: {
//   sockets(tag)        -> open sockets with that tag ('host', 'phone' or a connection id)
//   info(ws)            -> { role, id } given to accept()
//   accept(ws, info)    -> start receiving messages for ws
//   get(key), put(key, value)  -> room storage
// }

export const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const HEX_RE = /^[a-f0-9]{64}$/;
const CONN_RE = /^[a-f0-9]{16}$/;
export const MAX_FRAME = 256 * 1024;
// While the computer is away the relay keeps two sealed things for its phones, still unreadable to it:
// the computer's last snapshot (so the phone can show chats), and messages to run when it is back.
export const MAX_CACHE = 200 * 1024;
export const MAX_QUEUE = 40;
// A third sealed thing: the AI logins the computer sends for Hivemind in Colab. It is sealed with a
// key that only the computer and the Colab key know (not the phone's), and handed only to Colab.
export const MAX_VAULT = 32 * 1024;
const MAX_QUEUE_BYTES = 600 * 1024;
const QUEUE_DAYS = 7;
const QID_RE = /^[A-Za-z0-9_-]{4,40}$/;
const sealed = (d) => d && typeof d === 'object' && typeof d.iv === 'string' && typeof d.ct === 'string' && d.iv.length <= 32;

export async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  a = String(a || '');
  b = String(b || '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const connId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function parseQuery(url) {
  const u = new URL(url || '/', 'http://x');
  const g = (k) => u.searchParams.get(k) || '';
  // kind: 'cloud' for a stand-in host (Hivemind in Google Colab) that runs only while the computer is off.
  return { room: g('room'), role: g('role'), token: g('token'), phone: g('phone'), kind: g('kind') === 'cloud' ? 'cloud' : 'pc' };
}

// Checks that need no storage. Returns [code, reason] or null.
export function badQuery(q) {
  if (!ID_RE.test(q.room) || !TOKEN_RE.test(q.token) || !['host', 'phone'].includes(q.role)) return [4400, 'bad request'];
  if (q.role === 'host' && !HEX_RE.test(q.phone)) return [4400, 'bad request'];
  return null;
}

function sendTo(list, obj) {
  const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
  for (const s of list) { try { s.send(text); } catch {} }
}

export class Room {
  constructor(env) { this.env = env; }

  // Returns null when ws joined, or [code, reason] to close it with.
  async join(ws, q) {
    const bad = badQuery(q);
    if (bad) return bad;
    const { env } = this;
    const rec = (await env.get('rec')) || null;
    const tok = await sha256hex(q.token);
    if (q.role === 'host') {
      // The first computer to arrive claims the room; after that only the same key gets in.
      if (rec && !same(rec.host, tok)) return [4403, 'not allowed'];
      await env.put('rec', { host: tok, phone: q.phone });
    } else {
      if (!rec) return [4404, 'computer not seen yet'];
      if (!same(rec.phone, tok)) return [4403, 'not allowed'];
    }
    const id = connId();
    const old = q.role === 'host' ? env.sockets('host') : [];
    const kindOf = (s) => (env.info(s) || {}).kind || 'pc';
    // The real computer always wins: a cloud stand-in may not join while it is on.
    if (q.role === 'host' && q.kind === 'cloud' && old.some((s) => kindOf(s) === 'pc')) return [4410, 'computer is on'];
    env.accept(ws, { role: q.role, id, kind: q.role === 'host' ? q.kind : undefined });
    // One computer per room: a new connection from it replaces a stale one, and a returning
    // computer sends the cloud stand-in home.
    for (const s of old) { try { kindOf(s) === 'cloud' && q.kind === 'pc' ? s.close(4410, 'computer is back') : s.close(4409, 'replaced'); } catch {} }
    if (q.role === 'host') {
      sendTo([ws], { t: 'sys', you: id, phones: env.sockets('phone').map((s) => env.info(s).id) });
      sendTo(env.sockets('phone'), { t: 'sys', host: true, cloud: q.kind === 'cloud' });
      // Colab gets its logins before anything it might have to run. The computer only hears whether they are there.
      const vault = await env.get('vault');
      if (q.kind === 'cloud') { if (vault && vault.d) sendTo([ws], { t: 'vault', d: vault.d, at: vault.at }); }
      else sendTo([ws], { t: 'vault-at', at: vault && vault.d ? vault.at : 0 });
      // The last snapshot, so a host that was away (or a cloud stand-in) can pick up chats it missed.
      const cache = await env.get('cache');
      if (cache && cache.d) sendTo([ws], { t: 'cache', d: cache.d, at: cache.at });
      // Hand over what the phones left while the computer was away, oldest first.
      const queue = await this.queue();
      if (queue.length) {
        for (const item of queue) sendTo([ws], { t: 'msg', d: item.d, q: true });
        await env.put('queue', []);
        sendTo(env.sockets('phone'), { t: 'queued', n: 0 });
      }
    } else {
      const hosts = env.sockets('host');
      const host = hosts.length > 0;
      sendTo([ws], { t: 'sys', host, cloud: host && hosts.every((s) => (env.info(s) || {}).kind === 'cloud'), you: id, queued: (await this.queue()).length });
      if (host) sendTo(env.sockets('host'), { t: 'sys', phone: 'join', from: id });
      else {
        const cache = await env.get('cache');
        if (cache && cache.d) sendTo([ws], { t: 'cache', d: cache.d, at: cache.at });
      }
    }
    return null;
  }

  async queue() {
    const q = (await this.env.get('queue')) || [];
    const fresh = q.filter((x) => Date.now() - x.at < QUEUE_DAYS * 864e5);
    if (fresh.length !== q.length) await this.env.put('queue', fresh);
    return fresh;
  }

  async message(ws, text) {
    if (typeof text !== 'string' || text.length > MAX_FRAME) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return sendTo([ws], { t: 'pong' });
    const { env } = this;
    const me = env.info(ws);
    if (!me) return;
    // The computer's sealed snapshot, kept for phones that open while it is away.
    if (m.t === 'cache' && me.role === 'host') {
      if (sealed(m.d) && text.length <= MAX_CACHE) await env.put('cache', { d: m.d, at: Date.now() });
      return;
    }
    // Logins for Colab: only the real computer writes them (or clears them with d: null).
    if (m.t === 'vault' && me.role === 'host' && me.kind !== 'cloud') {
      if (m.d === null) { await env.put('vault', null); return sendTo([ws], { t: 'vault-at', at: 0 }); }
      if (!sealed(m.d) || text.length > MAX_VAULT) return sendTo([ws], { t: 'vault-at', at: 0, error: 'too big' });
      const at = Date.now();
      await env.put('vault', { d: m.d, at });
      return sendTo([ws], { t: 'vault-at', at });
    }
    if (m.t !== 'msg' || !m.d || typeof m.d !== 'object') return;
    // Only routing fields are added; the encrypted body passes through untouched.
    const out = { t: 'msg', d: m.d };
    if (me.role === 'phone') {
      out.from = me.id;
      const hosts = env.sockets('host');
      if (hosts.length) return sendTo(hosts, out);
      // The computer is away: keep a message the phone marked as one to run later.
      if (m.q !== true || !QID_RE.test(String(m.qid || '')) || !sealed(m.d)) return;
      const queue = await this.queue();
      const bytes = queue.reduce((n, x) => n + x.d.ct.length, 0) + m.d.ct.length;
      if (queue.length >= MAX_QUEUE || bytes > MAX_QUEUE_BYTES) return sendTo([ws], { t: 'queued', qid: m.qid, full: true, n: queue.length });
      queue.push({ d: m.d, at: Date.now() });
      await env.put('queue', queue);
      sendTo([ws], { t: 'queued', qid: m.qid, n: queue.length });
      sendTo(env.sockets('phone').filter((s) => s !== ws), { t: 'queued', n: queue.length });
    } else if (typeof m.to === 'string' && CONN_RE.test(m.to)) {
      out.to = m.to;
      sendTo(env.sockets(m.to), out);
    } else sendTo(env.sockets('phone'), out);
  }

  closed(ws) {
    const { env } = this;
    const me = env.info(ws);
    if (!me) return;
    if (me.role === 'host') {
      if (!env.sockets('host').some((s) => s !== ws)) {
        sendTo(env.sockets('phone'), { t: 'sys', host: false });
        // Phones that were watching keep working from the computer's last snapshot.
        return Promise.resolve(env.get('cache')).then((c) => { if (c && c.d) sendTo(env.sockets('phone'), { t: 'cache', d: c.d, at: c.at }); }).catch(() => {});
      }
    } else sendTo(env.sockets('host').filter((s) => s !== ws), { t: 'sys', phone: 'leave', from: me.id });
  }
}
