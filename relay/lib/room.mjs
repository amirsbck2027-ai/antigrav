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
  return { room: g('room'), role: g('role'), token: g('token'), phone: g('phone') };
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
    env.accept(ws, { role: q.role, id });
    // One computer per room: a new connection from it replaces a stale one.
    for (const s of old) { try { s.close(4409, 'replaced'); } catch {} }
    if (q.role === 'host') {
      sendTo([ws], { t: 'sys', you: id, phones: env.sockets('phone').map((s) => env.info(s).id) });
      sendTo(env.sockets('phone'), { t: 'sys', host: true });
    } else {
      sendTo([ws], { t: 'sys', host: env.sockets('host').length > 0, you: id });
      sendTo(env.sockets('host'), { t: 'sys', phone: 'join', from: id });
    }
    return null;
  }

  message(ws, text) {
    if (typeof text !== 'string' || text.length > MAX_FRAME) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ping') return sendTo([ws], { t: 'pong' });
    if (m.t !== 'msg' || !m.d || typeof m.d !== 'object') return;
    const { env } = this;
    const me = env.info(ws);
    if (!me) return;
    // Only routing fields are added; the encrypted body passes through untouched.
    const out = { t: 'msg', d: m.d };
    if (me.role === 'phone') {
      out.from = me.id;
      sendTo(env.sockets('host'), out);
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
      if (!env.sockets('host').some((s) => s !== ws)) sendTo(env.sockets('phone'), { t: 'sys', host: false });
    } else sendTo(env.sockets('host').filter((s) => s !== ws), { t: 'sys', phone: 'leave', from: me.id });
  }
}
