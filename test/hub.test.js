// Runs the real Hub against fake CLIs. No Electron needed: node test/hub.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Hub } = require('../src/hub');
const { Brain } = require('../src/brain');
const { Usage } = require('../src/usage');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-'));
// On Windows, npm CLIs are .cmd shims (claude.cmd, codex.cmd). Make the fakes look the same.
const fake = (n) => {
  const js = path.join(__dirname, 'fakes', `fake-${n}.js`);
  if (process.platform !== 'win32') return js;
  const cmd = path.join(dir, `fake-${n}.cmd`);
  fs.writeFileSync(cmd, `@echo off\r\nnode "${js}" %*\r\n`);
  return cmd;
};
const config = {
  defaultWorkspace: dir,
  agents: [
    { id: 'a1', name: 'Claude #1', provider: 'claude', cliPath: fake('claude'), approval: 'auto_edit', limits: { tokens5h: 1000 } },
    { id: 'a2', name: 'Codex #1', provider: 'codex', cliPath: fake('codex'), approval: 'auto_edit', limits: {} },
    { id: 'a3', name: 'Gemini #1', provider: 'gemini', cliPath: fake('gemini'), approval: 'full', limits: {} },
    { id: 'a5', name: 'Antigravity #1', provider: 'antigravity', cliPath: fake('agy'), approval: 'auto_edit', limits: {} },
    { id: 'a4', name: 'Missing', provider: 'claude', cliPath: '/nope/claude', limits: {} },
  ],
};
const brain = new Brain(path.join(dir, 'brain'));
const usage = new Usage(path.join(dir, 'usage.json'));
const hub = new Hub({ dataDir: dir, brain, usage, getConfig: () => config });

function run(threadId, agentId, text) {
  return new Promise((resolve) => {
    let id = null;
    const done = [];
    const onMsg = ({ msg }) => {
      if (msg.status === 'running') return;
      if (id && msg.id === id) { hub.off('msg', onMsg); resolve(msg); } else done.push(msg);
    };
    hub.on('msg', onMsg);
    id = hub.send({ threadId, agentId, text }).msgId;
    const early = done.find((m) => m.id === id);
    if (early) { hub.off('msg', onMsg); resolve(early); }
  });
}

(async () => {
  brain.addTask('first task', 'You');
  const t = hub.newThread({});

  const m2 = await run(t.id, 'a2', 'list files');
  assert.strictEqual(m2.status, 'done', JSON.stringify(m2));
  assert.ok(m2.text.startsWith('Codex here.'), JSON.stringify(m2));
  assert.strictEqual(m2.steps[0].command, 'ls');
  assert.strictEqual(m2.steps[0].output, 'a b');
  assert.strictEqual(m2.steps.length, 1, 'command upsert should not duplicate');
  assert.ok(brain.read('tasks.md').includes('- [x] T1'), 'T1 marked done');

  const m1 = await run(t.id, 'a1', 'build it');
  assert.strictEqual(m1.status, 'done', m1.error);
  assert.ok(m1.handover === 'Codex #1', 'handover noted');
  assert.ok(m1.text.includes('sawBrain=true'), 'brain injected');
  assert.ok(m1.text.includes('sawHistory=true'), 'history handed over');
  assert.ok(!m1.text.includes('BRAIN:'), 'markers stripped');
  assert.strictEqual(m1.brain.length, 2);
  assert.ok(brain.read('decisions.md').includes('Use SQLite for storage'));
  assert.ok(brain.read('tasks.md').includes('T2 write tests'));
  assert.strictEqual(m1.steps.length, 2);
  assert.strictEqual(hub.thread(t.id).sessions.a1, 'sess-123');

  const m1b = await run(t.id, 'a1', 'again');
  assert.ok(m1b.text.includes('resumed=true'), 'claude resumes its session');

  const m3 = await run(t.id, 'a3', 'hi');
  assert.strictEqual(m3.status, 'done', m3.error);
  assert.ok(m3.text.startsWith('Gemini ok'), m3.text);
  assert.strictEqual(m3.steps[0].command, 'dir');

  const ag = await run(t.id, 'a5', 'hi');
  assert.strictEqual(ag.status, 'done', ag.error);
  assert.ok(ag.text.startsWith('Antigravity ok sawBrain=true resumed=false mode=accept-edits'), ag.text);
  assert.strictEqual(ag.steps.length, 2, JSON.stringify(ag.steps));
  assert.strictEqual(ag.steps[0].command, 'git status');
  assert.strictEqual(ag.steps[0].output, 'clean');
  assert.strictEqual(ag.steps[1].name, 'write_to_file');
  assert.strictEqual(ag.usage.input, 40);
  assert.strictEqual(hub.thread(t.id).sessions.a5, 'conv-9');
  const agb = await run(t.id, 'a5', 'again');
  assert.ok(agb.text.includes('resumed=true'), 'agy resumes its conversation');

  process.env.FAKE_DEAD = '1';
  const m3d = await run(t.id, 'a3', 'hi');
  delete process.env.FAKE_DEAD;
  assert.strictEqual(m3d.status, 'error');
  assert.ok(/Antigravity CLI account/.test(m3d.error), m3d.error);
  assert.ok(!/256-color|YOLO/.test(m3d.errorDetail), 'noise removed');
  assert.ok(m3d.errorDetail.includes('x'.repeat(900)), 'full detail kept');

  const m4 = await run(t.id, 'a4', 'hi');
  assert.strictEqual(m4.status, 'error');
  assert.ok(/not found/.test(m4.error), m4.error);

  process.env.FAKE_FAIL = '1';
  const m5 = await run(t.id, 'a2', 'again');
  delete process.env.FAKE_FAIL;
  assert.strictEqual(m5.status, 'error');
  const st = hub.agentStatus();
  assert.strictEqual(st.find((a) => a.id === 'a2').state, 'limited', 'usage limit detected');

  const a1 = st.find((a) => a.id === 'a1');
  assert.strictEqual(a1.usage.h5.tokens, 320);
  assert.strictEqual(a1.usage.h5.pct, 32);
  assert.strictEqual(a1.usage.limit.status, 'allowed_warning');
  assert.ok(brain.recentActivity(50).length >= 8);
  assert.ok(hub.terminal.some((e) => e.type === 'command' && e.text === 'echo hi'));
  console.log('hub tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
