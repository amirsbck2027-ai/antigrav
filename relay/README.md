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
   From the repo root, `npm run relay:deploy` does the same (the root `wrangler.toml` also points at the relay).
   If you already made a Worker called `hivemind-relay` in the Cloudflare dashboard, Wrangler asks
   whether to replace it. Answer yes: the dashboard's "Hello World" code is not the relay.
3. Wrangler prints the address, like `https://hivemind-relay.<you>.workers.dev`. Opening it in a
   browser shows the phone page, not "Hello World!".
4. In Hivemind: Settings → Phone remote → Hivemind relay. Paste the address and turn it on.
5. Pick **Anywhere** above the QR code and scan it with the phone.

## Built into Hivemind

Hivemind can ship with one shared relay, so people only turn on the phone remote and scan the code.

1. Deploy the relay once, as above.
2. Put its address in the root `package.json`: `"hivemind": { "relayUrl": "https://hivemind-relay.<you>.workers.dev" }`.
3. Release a new version. New installs and updated apps use that relay unless someone pastes their own
   address in Settings → Phone remote → Hivemind relay.

Every computer gets its own random room and key, so people sharing the relay never see each other.

Cloudflare's free plan (per day, reset at 00:00 UTC) allows about 100,000 Worker requests and
100,000 Durable Object requests, and 13,000 GB-s of Durable Object time. Keep-alive pings are free and
idle rooms sleep, so a waiting computer costs almost nothing. Each phone opening or reconnecting counts a
request, messages from the computer and phone count 1 request per 20, and a room stays awake while
replies stream to a phone. If a day's limit runs out, phones cannot connect until the reset. The $5 a
month Workers Paid plan raises all of these a lot.

## Run it locally

`npm install && npm run dev` starts the page and the relay on http://127.0.0.1:8787 with rooms kept
in memory. Tests use the same server (`node test/hub.test.js`, `node test/relay-worker.test.mjs`).

## Files

- `lib/room.mjs`: the room rules (who may join, where each message goes). Shared by both servers.
- `worker.mjs` + `wrangler.toml`: the Cloudflare version.
- `lib/dev.mjs`: the same relay as one Node process.
- `build.mjs`: copies the phone page from `renderer/remote/` into `public/`.
