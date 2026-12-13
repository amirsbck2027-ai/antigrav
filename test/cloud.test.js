// Hivemind in Colab: a stand-in host joins the computer's relay room while the computer is off,
// runs what the phone sends with the same agent ids, and steps aside when the computer is back.
// The computer then has the chat the stand-in ran.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

if (process.platform === 'win32') { console.log('cloud tests skipped on Windows (Colab runs Linux)'); process.exit(0); }

(async () => {
  const { Hub } = require('../src/hub');
  const { Brain } = require('../src/brain');
  const { Usage } = require('../src/usage');
  const { Remote } = require('../src/remote');
  const { derive, pieces, open: unseal } = require('../src/relay-client');
  const { readKey, sentLogins } = require('../src/cloud');
  const WebSocket = require('ws');
  const { startDevRelay } = await import('../relay/lib/dev.mjs');

  const until = async (fn, ms = 15000, what = 'condition') => {
    const t0 = Date.now();
    while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 30)); }
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-cloud-'));
  const dev = await startDevRelay(0);
  const relayUrl = `http://127.0.0.1:${dev.port}`;

  // The computer.
  const fake = (n) => path.join(__dirname, 'fakes', `fake-${n}.js`);
  const config = {
    defaultWorkspace: dir, userName: 'Amir',
    agents: [
      { id: 'a1', name: 'Claude #1', provider: 'claude', cliPath: fake('claude'), approval: 'auto_edit', limits: {}, color: '#e08a5f' },
      { id: 'a2', name: 'Claude #2', provider: 'claude', cliPath: fake('claude'), approval: 'auto_edit', limits: {}, color: '#e08a5f' },
      { id: 'a3', name: 'Antigravity', provider: 'antigravity', approval: 'auto_edit', limits: {}, color: '#7aa2ff' },
    ],
    remote: { port: 46000 + Math.floor(Math.random() * 900), relayOn: true, relayUrl },
  };
  const pcData = path.join(dir, 'pc');
  fs.mkdirSync(pcData);
  const hub = new Hub({ dataDir: pcData, brain: new Brain(path.join(pcData, 'b')), usage: new Usage(path.join(pcData, 'u.json')), getConfig: () => config, githubEnv: () => null });
  const t0 = hub.newThread({ title: 'Login page', agentId: 'a1' });
  t0.messages.push({ id: 'm_first', role: 'user', text: 'build the login page', t: Date.now() });
  hub.saveThreads();
  const rem = new Remote({ hub, getConfig: () => config, saveConfig: () => {}, builtInRelay: '' });
  await rem.start();
  await until(() => rem.status().relay.state === 'on', 20000, 'computer joins');
  await new Promise((r) => setTimeout(r, 3500)); // its first snapshot
  rem.pushCache();
  const key = rem.cloudKey();
  const k = readKey(key);
  assert.ok(k && k.r === config.remote.relayRoom && k.u === relayUrl, 'the Colab key holds the relay and room');
  assert.ok(rem.status().cloudNotebook.startsWith('https://colab.research.google.com/'), 'notebook link');
  assert.ok(k.c && k.c.length >= 40, 'the Colab key has its own secret for sent logins');
  // Send logins: Claude #2 gets its own token from the computer.
  const sentTok = `sk-ant-oat01-${'x'.repeat(50)}`;
  const at = await rem.sendVault({ accounts: { a2: { provider: 'claude', token: sentTok }, a9: { provider: 'claude', token: 'not a token' } }, github: '' });
  assert.ok(at > 0 && rem.status().relay.vaultAt === at, 'the relay saved the logins');
  const kept = sentLogins({ accounts: { a2: { provider: 'claude', token: sentTok }, a9: { provider: 'claude', token: 'x' }, g1: { provider: 'gemini', google: { refresh_token: 'r' } }, g2: { provider: 'gemini', google: {} } } });
  assert.deepStrictEqual(Object.keys(kept).sort(), ['a2', 'g1'], 'only well-formed logins are used');
  rem.stopRelay(); // computer goes off

  // Hivemind in Colab, with a "claude" CLI on its PATH.
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // The shim notes which login each run got, then runs the fake CLI.
  const seen = path.join(dir, 'seen.log');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "$HIVEMIND_AGENT|$CLAUDE_CODE_OAUTH_TOKEN|\${CLAUDE_CODE_OAUTH_TOKEN_2:-none}" >> "${seen}"\nexec "${process.execPath}" "${fake('claude')}" "$@"\n`, { mode: 0o755 });
  const out = [];
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'cloud.js')], {
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: path.join(dir, 'home'), HIVE_CLOUD_KEY: key, CLAUDE_CODE_OAUTH_TOKEN: 'tok-one', CLAUDE_CODE_OAUTH_TOKEN_2: 'tok-two', HIVE_WORK: path.join(dir, 'work'), HIVE_DATA: path.join(dir, 'cloud') },
  });
  fs.mkdirSync(path.join(dir, 'home'));
  child.stdout.on('data', (d) => out.push(String(d)));
  child.stderr.on('data', (d) => out.push(String(d)));
  let exited = null;
  child.on('exit', (c) => { exited = c; });
  try {
    await until(() => /Online/.test(out.join('')), 20000, 'Colab copy online');

    // The phone sees a cloud host and talks to it like the computer.
    const keys = derive(k.k, k.r);
    const ws = new WebSocket(`${relayUrl.replace('http', 'ws')}/api/ws?room=${k.r}&role=phone&token=${keys.phone}`);
    const frames = [];
    const got = [];
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      frames.push(m);
      if (m.t === 'msg') { const part = JSON.parse(unseal(keys.enc, k.r, m.d)); if (part.n === 1) got.push(JSON.parse(part.s)); }
    });
    await until(() => frames.some((f) => f.t === 'sys' && f.host === true), 5000, 'phone sees a host');
    assert.ok(frames.find((f) => f.t === 'sys' && f.host === true).cloud === true, 'phone is told it is Colab');
    const ask = async (id, method, p, body) => {
      for (const d of pieces(keys.enc, k.r, JSON.stringify({ id, ts: Date.now(), method, path: p, body }))) ws.send(JSON.stringify({ t: 'msg', d }));
      await until(() => got.some((x) => x.re === id), 10000, `answer to ${p}`);
      return got.find((x) => x.re === id);
    };
    const st = await ask('c1', 'GET', '/api/state');
    assert.ok(st.body.cloud, 'state says cloud');
    assert.ok(st.body.agents.some((a) => a.id === 'a1') && st.body.agents.some((a) => a.id === 'a2'), 'same agent ids as the computer');
    assert.ok(!st.body.agents.some((a) => a.id === 'a3'), 'no Gemini key, so no Antigravity account');
    assert.ok(st.body.threads.some((t) => t.id === t0.id), 'the computer\'s chat is there');
    const sent = await ask('c2', 'POST', '/api/send', { text: 'from colab', threadId: t0.id, agentId: 'a1' });
    assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));
    await until(() => got.some((x) => x.ev === 'msg' && x.data.msg.status === 'done'), 15000, 'reply from Colab');
    const n = got.filter((x) => x.ev === 'msg' && x.data.msg.status === 'done').length;
    const sent2 = await ask('c3', 'POST', '/api/send', { text: 'second account', threadId: t0.id, agentId: 'a2' });
    assert.strictEqual(sent2.status, 200, JSON.stringify(sent2.body));
    await until(() => got.filter((x) => x.ev === 'msg' && x.data.msg.status === 'done').length > n, 15000, 'reply from the second account');
    const lines = fs.readFileSync(seen, 'utf8').trim().split('\n');
    assert.ok(lines.includes('Claude #1|tok-one|none'), `first account uses the first login: ${lines}`);
    assert.ok(lines.includes(`Claude #2|${sentTok}|none`), `second account uses the login sent from the computer: ${lines}`);
    assert.ok(/Got 1 login from your computer/.test(out.join('')), 'Colab said it got the sent login');
    assert.ok(!frames.some((f) => f.t === 'vault' || f.t === 'vault-at'), 'the phone never gets the logins');

    // The computer comes back: Colab steps aside and the computer gets the chat.
    await new Promise((r) => setTimeout(r, 3500)); // Colab leaves its copy on the relay within seconds
    rem.startRelay();
    await until(() => exited !== null, 20000, 'Colab copy stops');
    assert.strictEqual(exited, 0, out.join(''));
    assert.ok(/computer is back/.test(out.join('')), 'it said why');
    await until(() => hub.thread(t0.id).messages.some((m) => m.text === 'from colab'), 10000, 'computer merged the chat');
    assert.ok(hub.thread(t0.id).messages.some((m) => m.role === 'assistant' && /Done/.test(m.text || '')), 'with the reply');
    ws.close();
  } catch (e) {
    console.error(out.join(''));
    throw e;
  } finally {
    if (exited === null) child.kill();
    rem.stop(true);
    dev.close && dev.close();
  }
  console.log('cloud tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
