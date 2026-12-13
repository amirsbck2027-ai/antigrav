// Cloudflare Worker: serves the phone page and the relay's WebSocket endpoint (wss://<relay>/api/ws).
// Each room is one Durable Object, so the computer and its phones always meet in the same place.
// Idle sockets hibernate, and the keep-alive pings are answered without waking the room.
import { Room, ID_RE, parseQuery } from './lib/room.mjs';
import { pairOp, pairRequest } from './lib/pair.mjs';

const FORGET_AFTER = 45 * 24 * 60 * 60 * 1000; // a room nobody uses for 45 days is forgotten

export class RelayRoom {
  constructor(ctx) {
    this.ctx = ctx;
    this.room = new Room({
      sockets: (tag) => ctx.getWebSockets(tag),
      info: (ws) => ws.deserializeAttachment(),
      accept: (ws, info) => { ctx.acceptWebSocket(ws, [info.role, info.id]); ws.serializeAttachment(info); },
      get: (k) => ctx.storage.get(k),
      put: (k, v) => ctx.storage.put(k, v),
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(req) {
    const [client, server] = Object.values(new WebSocketPair());
    const err = await this.room.join(server, parseQuery(req.url));
    if (err) { server.accept(); server.close(err[0], err[1]); }
    else await this.ctx.storage.setAlarm(Date.now() + FORGET_AFTER);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, msg) { if (typeof msg === 'string') await this.room.message(ws, msg); }
  async webSocketClose(ws, code) { const p = this.room.closed(ws); try { ws.close(code === 1005 ? 1000 : code); } catch {} await p; }
  async webSocketError(ws) { await this.room.closed(ws); }

  async alarm() {
    if (this.ctx.getWebSockets().length) await this.ctx.storage.setAlarm(Date.now() + FORGET_AFTER);
    else await this.ctx.storage.deleteAll();
  }
}

// One pairing code, or one address's attempt count. Wiped when its time is up.
export class PairBox {
  constructor(ctx) { this.ctx = ctx; }

  async fetch(req) {
    const { op, data } = await req.json();
    const st = this.ctx.storage;
    const { res, alarm } = await pairOp(op, data, { get: (k) => st.get(k), put: (k, v) => st.put(k, v), del: (k) => st.delete(k) });
    if (alarm) await st.setAlarm(alarm);
    return Response.json(res);
  }

  async alarm() { await this.ctx.storage.deleteAll(); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Hivemind relay: WebSocket only.', { status: 426 });
      const room = url.searchParams.get('room') || '';
      if (!ID_RE.test(room)) return new Response('Bad room', { status: 400 });
      return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(req);
    }
    if (url.pathname === '/api/pair') {
      const call = async (name, op, data) => (await env.PAIRS.get(env.PAIRS.idFromName(name)).fetch('https://pair/', { method: 'POST', body: JSON.stringify({ op, data }) })).json();
      const [status, body] = await pairRequest({ method: req.method, url: req.url, ip: req.headers.get('CF-Connecting-IP'), json: () => req.json() }, call);
      return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
    }
    return env.ASSETS.fetch(req);
  },
};
