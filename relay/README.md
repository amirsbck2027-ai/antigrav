# Hivemind relay

Lets the phone remote reach Hivemind on your computer from any network (mobile data, another Wi-Fi),
at an address that does not change.

```
phone page  ──wss──▶  relay  ◀──wss──  Hivemind on your computer
```

Both sides connect out to the relay, so nothing on your home network has to be opened.

## How it stays private

- The QR code holds a room id and a secret key after `#`. Browsers never send that part to a server.
- Every message is encrypted with AES-256-GCM using a key derived from that secret. The relay only
  passes the encrypted text along.
- The relay checks tokens derived from the same secret: only your computer can hold the room, and only
  a phone that scanned the code can join it. Wrong tokens are closed straight away.
- The computer refuses copied or old messages (each has an id and a time).
- **New key** in Settings → Phone remote moves to a new room, which unpairs every phone.

## Run it on Cloudflare (free plan)

Each room is a Durable Object, so the computer and the phone always meet in the same place.
Idle connections hibernate, and keep-alive pings are answered without waking the room.

1. Make a free Cloudflare account.
2. In this folder: `npm install`, then `npx wrangler login`, then `npx wrangler deploy`.
   If you already made a Worker called `hivemind-relay` in the Cloudflare dashboard, Wrangler asks
   whether to replace it. Answer yes: the dashboard's "Hello World" code is not the relay.
3. Wrangler prints the address, like `https://hivemind-relay.<you>.workers.dev`. Opening it in a
   browser shows the phone page, not "Hello World!".
4. In Hivemind: Settings → Phone remote → Hivemind relay. Paste the address and turn it on.
5. Pick **Anywhere** above the QR code and scan it with the phone.

## Run it locally

`npm install && npm run dev` starts the page and the relay on http://127.0.0.1:8787 with rooms kept
in memory. Tests use the same server (`node test/hub.test.js`, `node test/relay-worker.test.mjs`).

## Files

- `lib/room.mjs`: the room rules (who may join, where each message goes). Shared by both servers.
- `worker.mjs` + `wrangler.toml`: the Cloudflare version.
- `lib/dev.mjs`: the same relay as one Node process.
- `build.mjs`: copies the phone page from `renderer/remote/` into `public/`.
