// Expo links found in terminal output, the team's time-left guess, and short tool labels.
const assert = require('assert');
const { findExpo, teamEta } = require('../src/links');
const { toolDetail } = require('../src/providers');

// Metro prints the LAN link; with --tunnel it prints an exp.direct one. Colour codes are ignored.
assert.strictEqual(findExpo('\x1b[1m› Metro waiting on \x1b[4mexp://192.168.1.5:8081\x1b[0m\n› Scan the QR code above'), 'exp://192.168.1.5:8081');
assert.strictEqual(findExpo('Tunnel ready.\n› Metro waiting on exp://abc-amir-8081.exp.direct.'), 'exp://abc-amir-8081.exp.direct');
assert.ok(!findExpo('no link here http://localhost:8081'));
assert.strictEqual(findExpo('javascript:alert(1) exp://x"><img>'), 'exp://x');

// Nothing finished yet: no guess. Two finished 2-minute tasks, one running for a minute and one
// waiting, shared by two members: about (1 + 2) / 2 = 1.5 minutes left.
const now = 1_000_000_000;
const min = 60000;
assert.strictEqual(teamEta([{ status: 'running', startedAt: now - min, agentId: 'a' }], now), null);
const eta = teamEta([
  { status: 'done', startedAt: now - 5 * min, endedAt: now - 3 * min, agentId: 'a' },
  { status: 'done', startedAt: now - 4 * min, endedAt: now - 2 * min, agentId: 'b' },
  { status: 'running', startedAt: now - min, agentId: 'a' },
  { status: 'pending', agentId: 'b' },
], now);
assert.ok(Math.abs(eta - now - 1.5 * min) < 1000, String((eta - now) / min));
assert.strictEqual(teamEta([{ status: 'done', startedAt: 1, endedAt: 2 }], now), null);

// Tool rows never show raw JSON, whatever case the keys use.
assert.strictEqual(toolDetail({ EndLine: 200, Path: 'C:\\Users\\g\\app\\_layout.tsx' }), 'C:\\Users\\g\\app\\_layout.tsx');
assert.ok(!/[{}]/.test(toolDetail({ Weird: { a: 1 }, Other: [1, 2] }) || ''));
console.log('links ok');
