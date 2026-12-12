// Pairing codes. The computer leaves its room and key at the relay, encrypted with a short code,
// for one phone to pick up within 10 minutes. The relay only ever sees a lookup id made from the
// code and the encrypted text, never the code, the room or the key.
export const PAIR_TTL = 10 * 60 * 1000;
export const PAIR_ID_RE = /^[0-9a-f]{64}$/;
export const MAX_BLOB = 2048;
const WINDOW = 10 * 60 * 1000;
const MAX_PUTS = 20; // codes one address may make in 10 minutes
const MAX_GETS = 30; // codes one address may try in 10 minutes

// One small box of state: a code's encrypted pairing, or one address's attempt count.
// store has get(k), put(k, v) and del(k). Returns { res, alarm } (alarm: when to wipe the box).
export async function pairOp(op, data, store, now = Date.now()) {
  if (op === 'hit') {
    let h = await store.get('hits');
    if (!h || now - h.start > WINDOW) h = { start: now, put: 0, get: 0 };
    const kind = data && data.kind === 'put' ? 'put' : 'get';
    h[kind] += 1;
    await store.put('hits', h);
    return { res: { ok: h[kind] <= (kind === 'put' ? MAX_PUTS : MAX_GETS) }, alarm: h.start + WINDOW + 1000 };
  }
  if (op === 'put') {
    const cur = await store.get('pair');
    if (cur && cur.exp > now) return { res: { status: 409, body: { error: 'This code is already in use. Make a new one.' } } };
    const exp = now + PAIR_TTL;
    await store.put('pair', { blob: String(data.blob), exp });
    return { res: { status: 200, body: { ok: true, expires: exp } }, alarm: exp + 1000 };
  }
  if (op === 'take') {
    const cur = await store.get('pair');
    await store.del('pair'); // a code works once
    if (!cur || cur.exp <= now) return { res: { status: 404, body: { error: 'That code is wrong or has run out. Make a new one on your computer.' } } };
    return { res: { status: 200, body: { blob: cur.blob } } };
  }
  return { res: { status: 400, body: { error: 'bad request' } } };
}

// The /api/pair endpoint. call(name, op, data) runs pairOp in the box with that name.
// req: { method, url, ip, json() }. Returns [status, body].
export async function pairRequest(req, call) {
  const url = new URL(req.url, 'http://relay');
  const ip = String(req.ip || 'unknown').slice(0, 64);
  if (req.method === 'GET' && !url.searchParams.has('id')) return [200, { relay: true }];
  if (req.method === 'POST') {
    const b = await Promise.resolve().then(() => req.json()).catch(() => null);
    if (!b || !PAIR_ID_RE.test(b.id || '') || typeof b.blob !== 'string' || !b.blob || b.blob.length > MAX_BLOB) return [400, { error: 'bad request' }];
    if (!(await call(`ip:${ip}`, 'hit', { kind: 'put' })).ok) return [429, { error: 'Too many codes from this network. Wait a few minutes.' }];
    const r = await call(`id:${b.id}`, 'put', { blob: b.blob });
    return [r.status, r.body];
  }
  if (req.method === 'GET') {
    const id = url.searchParams.get('id') || '';
    if (!PAIR_ID_RE.test(id)) return [400, { error: 'bad request' }];
    if (!(await call(`ip:${ip}`, 'hit', { kind: 'get' })).ok) return [429, { error: 'Too many tries. Wait a few minutes and try again.' }];
    const r = await call(`id:${id}`, 'take', {});
    return [r.status, r.body];
  }
  return [405, { error: 'method not allowed' }];
}

// Boxes kept in memory, for the Node relay and tests.
export function memoryBoxes() {
  const boxes = new Map();
  return async (name, op, data) => {
    if (!boxes.has(name)) boxes.set(name, new Map());
    const m = boxes.get(name);
    const store = { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); } };
    const { res } = await pairOp(op, data, store);
    if (!m.size) boxes.delete(name);
    return res;
  };
}
