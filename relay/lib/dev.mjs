// The relay as one Node process: the phone page plus the WebSocket endpoint, rooms kept in memory.
// For tests and local runs; it also works on any always-on machine with a public https address.
//   node lib/dev.mjs [port]
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { Room, ID_RE, MAX_FRAME, parseQuery } from './room.mjs';
import { SOURCES } from '../build.mjs';
import { pairRequest, memoryBoxes } from './pair.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };

// A Node stand-in for what Cloudflare gives each room.
function memoryRoom() {
  const open = new Map(); // ws -> { role, id }
  const store = new Map();
  let chain = Promise.resolve(); // one message at a time, like a Durable Object
  const env = {
    sockets: (tag) => [...open].filter(([, i]) => i.role === tag || i.id === tag).map(([ws]) => ws),
    info: (ws) => open.get(ws),
    accept: (ws, info) => {
      open.set(ws, info);
      ws.on('message', (d, bin) => {
        if (bin) return;
        const text = d.toString('utf8');
        if (text === '{"t":"ping"}') return ws.send('{"t":"pong"}');
        chain = chain.then(() => room.message(ws, text)).catch(() => {});
      });
      ws.on('close', () => { room.closed(ws); open.delete(ws); });
    },
    get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : undefined),
    put: async (k, v) => { store.set(k, structuredClone(v)); },
  };
  const room = new Room(env);
  return room;
}

export function startDevRelay(port = 0, host = '127.0.0.1') {
  const rooms = new Map();
  const boxes = memoryBoxes();
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/api/pair')) {
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 8192) break; }
      const [status, body] = await pairRequest({ method: req.method, url: req.url, ip: req.socket.remoteAddress, json: () => JSON.parse(raw) }, boxes);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(body));
    }
    const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    const src = SOURCES[name];
    if (!src) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] || 'text/plain', 'Cache-Control': 'no-store' });
    res.end(fs.readFileSync(path.join(here, '..', src)));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  server.on('upgrade', (req, socket, head) => {
    const q = parseQuery(req.url);
    if (!req.url.startsWith('/api/ws') || !ID_RE.test(q.room)) return socket.destroy();
    wss.handleUpgrade(req, socket, head, async (ws) => {
      if (!rooms.has(q.room)) rooms.set(q.room, memoryRoom());
      const err = await rooms.get(q.room).join(ws, q).catch(() => [1011, 'relay error']);
      if (err) ws.close(err[0], err[1]);
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({
    server, wss, port: server.address().port,
    close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); server.close(() => r()); }),
  })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startDevRelay(+process.argv[2] || 8787).then(({ port }) => console.log(`Hivemind relay on http://127.0.0.1:${port}`));
}
