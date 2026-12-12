// The Cloudflare side of the relay with a pretend Durable Object, so it runs in plain Node:
// node test/relay-worker.test.mjs
import assert from 'assert';

class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.att = null; this.peer = null; }
  send(t) { this.sent.push(JSON.parse(t)); }
  close(code, reason) { if (!this.closed) this.closed = [code, reason]; }
  accept() {}
  serializeAttachment(a) { this.att = structuredClone(a); }
  deserializeAttachment() { return structuredClone(this.att); }
}
globalThis.WebSocketPair = class { constructor() { const a = new FakeSocket(); const b = new FakeSocket(); a.peer = b; b.peer = a; return { 0: a, 1: b }; } };
globalThis.WebSocketRequestResponsePair = class { constructor(req, res) { this.req = req; this.res = res; } };
const RealResponse = globalThis.Response;
const RealRequest = globalThis.Request;
globalThis.Response = class extends RealResponse {
  constructor(body, init = {}) { super(body, init.status === 101 ? { status: 200 } : init); this.ws = init.webSocket; this.realStatus = init.status || 200; }
};

const { RelayRoom, PairBox, default: worker } = await import('../relay/worker.mjs');

function fakeCtx() {
  const accepted = []; // [ws, tags]
  const store = new Map();
  return {
    accepted, store,
    alarm: 0,
    acceptWebSocket(ws, tags) { accepted.push([ws, tags]); },
    getWebSockets(tag) { return accepted.filter(([w, t]) => !w.closed && (!tag || t.includes(tag))).map(([w]) => w); },
    setWebSocketAutoResponse(p) { this.auto = p; },
    storage: {
      get: async (k) => structuredClone(store.get(k)),
      put: async (k, v) => { store.set(k, structuredClone(v)); },
      setAlarm: async (t) => { ctx.alarm = t; },
      deleteAll: async () => store.clear(),
    },
  };
}
const ctx = fakeCtx();
const obj = new RelayRoom(ctx);
assert.strictEqual(ctx.auto.req, '{"t":"ping"}', 'pings answered without waking the room');

const room = 'R'.repeat(22);
const hostTok = 'h'.repeat(43);
const phoneTok = 'p'.repeat(43);
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const url = (q) => `https://relay.test/api/ws?${new URLSearchParams(q)}`;
const server = (res) => res.ws.peer; // the side the Durable Object keeps

// Phone before the computer: told to wait.
let r = await obj.fetch(new Request(url({ room, role: 'phone', token: phoneTok })));
assert.strictEqual(r.realStatus, 101);
assert.strictEqual(server(r).closed[0], 4404);

r = await obj.fetch(new Request(url({ room, role: 'host', token: hostTok, phone: await sha(phoneTok) })));
const host = server(r);
assert.strictEqual(host.closed, null);
assert.ok(ctx.alarm > Date.now(), 'room is forgotten later if unused');
assert.strictEqual(host.sent[0].t, 'sys');

r = await obj.fetch(new Request(url({ room, role: 'phone', token: phoneTok })));
const ph = server(r);
assert.deepStrictEqual(ph.sent[0].host, true);
const phoneId = ph.sent[0].you;
assert.deepStrictEqual(host.sent.at(-1), { t: 'sys', phone: 'join', from: phoneId });

r = await obj.fetch(new Request(url({ room, role: 'phone', token: 'x'.repeat(43) })));
assert.strictEqual(server(r).closed[0], 4403, 'wrong key kept out');
r = await obj.fetch(new Request(url({ room, role: 'host', token: 'z'.repeat(43), phone: '0'.repeat(64) })));
assert.strictEqual(server(r).closed[0], 4403, 'room cannot be taken over');

// Messages pass through untouched, with routing added.
obj.webSocketMessage(ph, JSON.stringify({ t: 'msg', d: { iv: 'a', ct: 'b' } }));
assert.deepStrictEqual(host.sent.at(-1), { t: 'msg', d: { iv: 'a', ct: 'b' }, from: phoneId });
obj.webSocketMessage(host, JSON.stringify({ t: 'msg', d: { iv: 'c', ct: 'd' }, to: phoneId }));
assert.deepStrictEqual(ph.sent.at(-1), { t: 'msg', d: { iv: 'c', ct: 'd' }, to: phoneId });
obj.webSocketMessage(host, JSON.stringify({ t: 'msg', d: { iv: 'e', ct: 'f' } }));
assert.deepStrictEqual(ph.sent.at(-1), { t: 'msg', d: { iv: 'e', ct: 'f' } });
const before = host.sent.length;
obj.webSocketMessage(ph, 'not json');
obj.webSocketMessage(ph, 'x'.repeat(300 * 1024));
assert.strictEqual(host.sent.length, before, 'junk dropped');

// A second connection from the computer replaces the first.
r = await obj.fetch(new Request(url({ room, role: 'host', token: hostTok, phone: await sha(phoneTok) })));
const host2 = server(r);
assert.strictEqual(host.closed[0], 4409);
obj.webSocketClose(host, 4409);
assert.ok(!ph.sent.some((m) => m.host === false), 'phone not told offline during the swap');
obj.webSocketClose(host2, 1006);
host2.closed = [1006];
assert.strictEqual(ph.sent.at(-1).host, false, 'phone told the computer left');
obj.webSocketClose(ph, 1000);

// Worker routing.
const env = { ROOMS: { idFromName: (n) => n, get: () => ({ fetch: async () => 'room' }) }, ASSETS: { fetch: async () => 'asset' } };
assert.strictEqual(await worker.fetch(new Request('https://relay.test/'), env), 'asset');
assert.strictEqual((await worker.fetch(new Request(url({ room })), env)).status, 426);
assert.strictEqual((await worker.fetch(new Request(url({ room: 'bad' }), { headers: { Upgrade: 'websocket' } }), env)).status, 400);
assert.strictEqual(await worker.fetch(new Request(url({ room }), { headers: { Upgrade: 'websocket' } }), env), 'room');

// Pairing codes through the worker, with one PairBox object per name.
{
  const boxes = new Map();
  const PAIRS = {
    idFromName: (n) => n,
    get: (n) => {
      if (!boxes.has(n)) {
        const st = new Map();
        const c = { alarm: 0, storage: { get: async (k) => structuredClone(st.get(k)), put: async (k, v) => { st.set(k, structuredClone(v)); }, delete: async (k) => st.delete(k), setAlarm: async (t) => { c.alarm = t; }, deleteAll: async () => st.clear() } };
        boxes.set(n, { obj: new PairBox(c), c, st });
      }
      return { fetch: (u, init) => boxes.get(n).obj.fetch(new RealRequest(u, init)) };
    },
  };
  const penv = { ...env, PAIRS };
  const ip = (n) => ({ 'CF-Connecting-IP': `10.0.0.${n}` });
  const call = async (method, q, body, n = 1) => {
    const res = await worker.fetch(new Request(`https://relay.test/api/pair${q}`, { method, headers: { ...ip(n), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }), penv);
    return [res.status, await res.json()];
  };
  const id = 'a'.repeat(64);
  assert.deepStrictEqual(await call('GET', ''), [200, { relay: true }], 'the phone page can tell it is on a relay');
  assert.strictEqual((await call('POST', '', { id: 'nope', blob: 'x' }))[0], 400);
  assert.strictEqual((await call('POST', '', { id, blob: 'x'.repeat(3000) }))[0], 400, 'blob size capped');
  let [st, body] = await call('POST', '', { id, blob: 'sealed' });
  assert.strictEqual(st, 200);
  assert.ok(body.expires > Date.now());
  assert.ok(boxes.get(`id:${id}`).c.alarm >= body.expires, 'code wiped when it runs out');
  assert.strictEqual((await call('POST', '', { id, blob: 'other' }))[0], 409, 'a live code is not replaced');
  assert.strictEqual((await call('GET', `?id=${'b'.repeat(64)}`, null, 2))[0], 404, 'wrong code');
  assert.deepStrictEqual(await call('GET', `?id=${id}`, null, 2), [200, { blob: 'sealed' }]);
  assert.strictEqual((await call('GET', `?id=${id}`, null, 2))[0], 404, 'a code works once');
  // Too many tries from one address.
  let last;
  for (let i = 0; i < 31; i++) last = await call('GET', `?id=${'c'.repeat(64)}`, null, 3);
  assert.strictEqual(last[0], 429);
  assert.strictEqual((await call('GET', `?id=${'c'.repeat(64)}`, null, 4))[0], 404, 'other addresses are not blocked');
  // An expired code is gone.
  const { pairOp } = await import('../relay/lib/pair.mjs');
  const m = new Map();
  const store = { get: async (k) => m.get(k), put: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); } };
  await pairOp('put', { blob: 'z' }, store, 1000);
  assert.strictEqual((await pairOp('take', {}, store, 1000 + 11 * 60 * 1000)).res.status, 404);
}

ph.closed = [1000];
await obj.alarm();
assert.strictEqual(ctx.store.size, 0, 'unused room forgotten');
console.log('relay worker tests passed');
