// Runs the real Hub against fake CLIs. No Electron needed: node test/hub.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Hub } = require('../src/hub');
const { Brain } = require('../src/brain');
const { Usage } = require('../src/usage');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-'));
// Keep the real home folder out of it: abilities.js links skills from ~/.claude etc.
process.env.HOME = process.env.USERPROFILE = path.join(dir, 'home');
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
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
    { id: 'a6', name: 'Copilot #1', provider: 'copilot', cliPath: fake('copilot'), approval: 'auto_edit', useDefaultLogin: true, limits: {} },
  ],
};
const brain = new Brain(path.join(dir, 'brain'));
const usage = new Usage(path.join(dir, 'usage.json'));
let ghOn = false;
const githubEnv = () => (ghOn ? { env: { GH_TOKEN: 'tok123' }, note: '=== GITHUB ===\nThe user linked GitHub as @octo.' } : null);
const hub = new Hub({ dataDir: dir, brain, usage, getConfig: () => config, githubEnv });

function run(threadId, agentId, text, extra = {}) {
  return new Promise((resolve) => {
    let id = null;
    const done = [];
    const onMsg = ({ msg }) => {
      if (msg.status === 'running') return;
      if (id && msg.id === id) { hub.off('msg', onMsg); resolve(msg); } else done.push(msg);
    };
    hub.on('msg', onMsg);
    id = hub.send({ threadId, agentId, text, ...extra }).msgId;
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
  // ---- team mode ----
  const tt = hub.newThread({});
  const teamDone = new Promise((resolve) => {
    const on = ({ msg }) => { if (msg.role === 'team' && ['done', 'error', 'stopped'].includes(msg.status)) { hub.off('msg', on); resolve(msg); } };
    hub.on('msg', on);
  });
  const order = [];
  hub.on('msg', ({ msg }) => { if (msg.team && msg.status !== 'running' && !order.includes(msg.id)) order.push(msg.id); });
  hub.team.start({ threadId: tt.id, agentIds: ['a1', 'a2'], leadId: 'a1', text: 'make an api' });
  const tm = await teamDone;
  assert.strictEqual(tm.status, 'done', JSON.stringify(tm));
  assert.strictEqual(tm.tasks.length, 3);
  assert.deepStrictEqual(tm.tasks.map((x) => x.agentId), ['a2', 'a1', 'a1']);
  assert.ok(tm.tasks.every((x) => x.status === 'done'), JSON.stringify(tm.tasks));
  assert.ok(tm.summary.includes('sawResults=true'), tm.summary);
  const tmsgs = hub.thread(tt.id).messages;
  const plan = tmsgs.find((m) => m.team && m.team.phase === 'plan');
  assert.ok(plan.text.startsWith('Plan (mode=default)'), 'lead plans read-only: ' + plan.text);
  assert.ok(!plan.text.includes('hivemind-plan'), 'plan block stripped');
  const t3 = tmsgs.find((m) => m.team && m.team.taskId === '3');
  assert.ok(t3.text.includes('sawDeps=true'), 'task 3 got task 1 result');
  assert.ok(tmsgs.indexOf(t3) > tmsgs.indexOf(tmsgs.find((m) => m.team && m.team.taskId === '1')), 'task 3 waited for task 1');
  assert.ok(brain.read(tm.note).includes('(Codex #1)'), 'team note written');
  assert.ok(/- \[x\] T\d+ \[Team\] Build API/.test(brain.read('tasks.md')), 'team tasks in brain');
  const g = brain.graph(config.agents.map((a) => a.name));
  assert.ok(g.links.some((l) => l.source === tm.note && l.target === 'project.md'), 'team note linked');
  assert.ok(g.mentions.some((m) => m.agent === 'Codex #1' && m.note === tm.note));
  assert.throws(() => hub.team.start({ threadId: tt.id, agentIds: ['a1'], text: 'x' }), /two accounts/);

  // Plan parsing is lenient about what models write.
  const { parsePlan, stripPlan } = require('../src/team');
  assert.deepStrictEqual(parsePlan('x ```json\n{"tasks":[{"id":1,"member":"a","title":"t",},]}\n```').map((t) => [t.id, t.agent]), [['1', 'a']]);
  assert.strictEqual(parsePlan('[{"agent":"b","task":"do"}]'), null, 'bare array without fence is not a plan');
  assert.strictEqual(parsePlan('```\n[{"agent":"b","task":"do","dependsOn":["#1"]}]\n```')[0].after[0], '1');
  assert.strictEqual(parsePlan('ok {"tasks":[{"id":"1","agent":"x","title":"y {z}"}]} done')[0].title, 'y {z}');
  assert.strictEqual(stripPlan('Hi\n```hivemind-plan\n{"tasks":[{"agent":"x","title":"y"}]}\n```'), 'Hi');

  const teamRun = (ids, lead, style, text = 'build it') => new Promise((resolve) => {
    const th = hub.newThread({});
    process.env.FAKE_TEAM = style;
    const on = ({ msg }) => { if (msg.role === 'team' && ['done', 'error', 'stopped'].includes(msg.status)) { hub.off('msg', on); delete process.env.FAKE_TEAM; resolve({ tm: msg, th: hub.thread(th.id) }); } };
    hub.on('msg', on);
    hub.team.start({ threadId: th.id, agentIds: ids, leadId: lead, text });
  });
  // Lead keeps all work: tasks move so every member works.
  let r = await teamRun(['a1', 'a2', 'a3'], 'a1', 'selfish');
  assert.strictEqual(r.tm.status, 'done', JSON.stringify(r.tm));
  assert.deepStrictEqual([...new Set(r.tm.tasks.map((x) => x.agentId))].sort(), ['a1', 'a2', 'a3'], JSON.stringify(r.tm.tasks));
  assert.ok(r.tm.events.some((e) => /moved from Claude #1/.test(e.text)));
  // No plan at all: asks again, then splits the work over everyone.
  r = await teamRun(['a1', 'a2', 'a6'], 'a1', 'noplan');
  assert.strictEqual(r.tm.status, 'done', JSON.stringify(r.tm));
  assert.strictEqual(r.th.messages.filter((m) => m.team && m.team.phase === 'plan').length, 2, 'asked twice');
  assert.deepStrictEqual(r.tm.tasks.map((x) => x.agentId), ['a1', 'a2', 'a6']);
  assert.deepStrictEqual(r.tm.tasks[1].after, ['1']);
  // A simple question: the lead answers it and the team does not start.
  r = await teamRun(['a1', 'a2'], 'a1', 'direct', 'are u done?');
  assert.strictEqual(r.tm.status, 'done', JSON.stringify(r.tm));
  assert.ok(r.tm.direct && r.tm.tasks.length === 0, JSON.stringify(r.tm));
  let ans = r.th.messages.filter((m) => m.team && m.team.teamId === r.tm.id);
  assert.strictEqual(ans.length, 1, 'only the lead ran');
  assert.strictEqual(ans[0].team.phase, 'answer');
  assert.ok(/^Yes, all tasks are done\. sawRule=true$/.test(ans[0].text), ans[0].text);
  assert.ok(/sawRule=true/.test(r.tm.summary));
  // No tag, but the question is plainly simple: still no team run and no second ask.
  r = await teamRun(['a1', 'a2'], 'a1', 'untagged', 'are you done?');
  assert.ok(r.tm.direct && r.tm.status === 'done', JSON.stringify(r.tm));
  assert.strictEqual(r.th.messages.filter((m) => m.team && m.team.teamId === r.tm.id).length, 1);
  // A real job without a plan still gets split, even if the lead forgot the block.
  r = await teamRun(['a1', 'a2'], 'a1', 'untagged', 'fix the login bug?');
  assert.ok(!r.tm.direct && r.tm.tasks.length >= 2, JSON.stringify(r.tm));
  const { simpleAsk } = require('../src/team');
  assert.deepStrictEqual(['are u done?', 'thanks!', 'what changed?', 'build it', 'can you add tests?', 'are u done? '.repeat(20)].map(simpleAsk), [true, true, true, false, false, false]);
  // Loose JSON plan with "member" names; idle lead checks the work.
  r = await teamRun(['a1', 'a2', 'a3'], 'a1', 'loose');
  assert.strictEqual(r.tm.status, 'done', JSON.stringify(r.tm));
  assert.deepStrictEqual(r.tm.tasks.map((x) => x.agentId), ['a2', 'a3', 'a1']);
  assert.ok(r.tm.tasks[2].check && r.tm.tasks[2].after.length === 2);
  // Review hands a fix back to a member, then reviews again.
  r = await teamRun(['a1', 'a2'], 'a1', 'fix');
  assert.strictEqual(r.tm.status, 'done', JSON.stringify(r.tm));
  const fix = r.tm.tasks.find((x) => x.fix);
  assert.ok(fix && fix.agentId === 'a2' && fix.status === 'done' && fix.id === '4', JSON.stringify(r.tm.tasks));
  assert.ok(/round=1/.test(r.tm.summary), r.tm.summary);
  assert.strictEqual(r.th.messages.filter((m) => m.team && m.team.phase === 'review').length, 2);

  // ---- slash commands and shared skills ----
  const mainClaude = path.join(dir, 'home', '.claude');
  fs.mkdirSync(path.join(mainClaude, 'commands'), { recursive: true });
  fs.mkdirSync(path.join(mainClaude, 'skills', 'pdf'), { recursive: true });
  fs.writeFileSync(path.join(mainClaude, 'commands', 'shout.md'), '---\ndescription: Shout it\n---\nSay $ARGUMENTS loudly');
  fs.writeFileSync(path.join(mainClaude, 'skills', 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: Work with PDFs\n---\nbody');
  fs.writeFileSync(path.join(mainClaude, 'CLAUDE.md'), 'be nice');
  const ab = require('../src/abilities');
  const prof = path.join(dir, 'profiles', 'a1');
  const shared = ab.syncShared(config.agents[0], prof);
  assert.ok(shared.includes('skills') && shared.includes('commands') && shared.includes('CLAUDE.md'), shared.join());
  assert.ok(fs.existsSync(path.join(prof, 'skills', 'pdf', 'SKILL.md')), 'skills linked');
  const items = ab.scan(config.agents[0], prof, dir).items;
  assert.ok(items.some((i) => i.kind === 'skill' && i.name === 'pdf' && i.desc === 'Work with PDFs'));
  assert.ok(items.some((i) => i.kind === 'command' && i.name === 'shout'));
  const ms = await run(t.id, 'a1', '/shout hello');
  assert.strictEqual(ms.status, 'done', ms.error);
  const um = hub.thread(t.id).messages.find((m) => m.role === 'user' && m.command === '/shout');
  assert.ok(um, 'slash command recognised');
  assert.strictEqual(ab.expandSlash(config.agents[1], '/pdf x', items).text, 'Use $pdf for this.\n\nx');
  const toml1 = path.join(dir, 'm.toml');
  const toml2 = path.join(dir, 'o.toml');
  fs.writeFileSync(toml1, 'model = "x"\n[mcp_servers.docs]\ncommand = "npx"\n[mcp_servers.docs.env]\nA = "1"\n[other]\nb = 1\n');
  fs.writeFileSync(toml2, '[mcp_servers.mine]\ncommand = "y"\n');
  ab.mergeCodexToml(toml1, toml2);
  const merged = fs.readFileSync(toml2, 'utf8');
  assert.ok(merged.includes('[mcp_servers.docs]') && merged.includes('[mcp_servers.docs.env]') && !merged.includes('[other]'), merged);

  // ---- plan limit parsers ----
  const pl = require('../src/planlimits');
  const c = pl.parseClaude({ five_hour: { utilization: 42, resets_at: '2030-01-01T00:00:00Z' }, seven_day: { utilization: 7.5, resets_at: null }, seven_day_opus: null });
  assert.deepStrictEqual(c.windows.map((w) => [w.id, w.used]), [['5h', 42], ['week', 7.5]]);
  const x = pl.parseCodex({ plan_type: 'plus', rate_limit: { primary_window: { used_percent: 61, limit_window_seconds: 604800, reset_at: 1900000000 }, secondary_window: { used_percent: 12, limit_window_seconds: 18000, reset_after_seconds: 60 } } });
  assert.deepStrictEqual(x.windows.map((w) => [w.id, w.used]), [['5h', 12], ['week', 61]]);
  assert.strictEqual(x.plan, 'plus');
  const sess = path.join(dir, 'codexhome', 'sessions', '2026', '12', '12');
  fs.mkdirSync(sess, { recursive: true });
  fs.writeFileSync(path.join(sess, 'rollout-1.jsonl'), JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: 33, window_minutes: 300, resets_in_seconds: 100 }, secondary: { used_percent: 5, window_minutes: 10080 } } } }) + '\n');
  const lg = pl.codexFromLogs(path.join(dir, 'codexhome'));
  assert.deepStrictEqual(lg.windows.map((w) => [w.id, w.used]), [['5h', 33], ['week', 5]]);
  const ag1 = pl.parseAgy({ quotas: [{ modelGroup: 'Gemini Pro', limits: [{ window: '5-hour', remainingFraction: 0.25, resetTime: '2030-01-01T00:00:00Z' }] }, { name: 'Claude', usedPercent: 90 }] });
  assert.deepStrictEqual(ag1.windows.map((w) => [w.label, w.used]), [['Gemini Pro · 5-hour', 75], ['Claude', 90]]);
  const ag2 = pl.parseAgyText('Model         Limit    Left\nGemini Pro    weekly   40% left   resets Fri\n');
  assert.strictEqual(ag2.windows[0].used, 60);
  usage.setPlan('a1', { windows: [{ id: '5h', label: '5-hour limit', used: 100, resetsAt: Date.now() + 1e6 }], at: Date.now() });
  assert.strictEqual(hub.agentStatus().find((a) => a.id === 'a1').state, 'limited', 'real plan limit marks account');
  usage.setPlan('a1', { error: 'x', at: Date.now() });
  assert.strictEqual(usage.data.plans.a1.windows.length, 1, 'keeps last good numbers on error');
  assert.ok(usage.data.plans.a1.stale);

  // ---- Antigravity pools + model list ----
  const tagged = pl.tagPools({ windows: [{ label: 'Gemini models · 5-hour', used: 20 }, { label: 'Claude and GPT models · weekly', used: 100, resetsAt: Date.now() + 1e6 }] });
  assert.deepStrictEqual(tagged.windows.map((w) => w.pool), ['gemini', 'other']);
  usage.setPlan('a5', { ...tagged, at: Date.now() });
  assert.strictEqual(usage.planPeak('a5', '').used, 20, 'default model uses the Gemini pool');
  assert.strictEqual(usage.planPeak('a5', 'Claude Opus 5.5').used, 100, 'Claude model uses the other pool');
  assert.notStrictEqual(hub.agentStatus().find((a) => a.id === 'a5').state, 'limited', 'full Claude pool does not block Gemini');
  assert.deepStrictEqual(pl.parseModelList('Available models:\n  * Gemini 3 Pro (current)\n  * Claude Opus 5.5\n  * GPT-OSS 120B\n'), ['Gemini 3 Pro', 'Claude Opus 5.5', 'GPT-OSS 120B']);
  assert.deepStrictEqual(pl.parseModelList('{"models":[{"label":"Gemini 3 Flash"},{"label":"Claude Sonnet 5.5"}]}'), ['Gemini 3 Flash', 'Claude Sonnet 5.5']);

  // ---- web chat accounts (Gemini app / ChatGPT app) ----
  config.agents.push({ id: 'w1', name: 'Gemini app 1', provider: 'gemini-web', dailyPrompts: 4, limits: {} });
  const sent = [];
  hub.web = {
    stopped: false,
    async run(agent, { prompt, resumeUrl, onText }) {
      sent.push({ prompt, resumeUrl });
      onText('Thinking about it');
      await new Promise((r) => setTimeout(r, 30));
      if (/limit please/.test(prompt)) return { sent: true, text: '', limited: "Gemini: You've reached your limit for Gemini Pro until 5 PM" };
      return { sent: true, url: 'https://gemini.google.com/app/abc123def', text: 'Web answer.\nBRAIN:NOTE web chats work' };
    },
    stop() {},
  };
  const tw = hub.newThread({});
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello from a file');
  const wm = await new Promise((resolve) => {
    const on = ({ msg }) => { if (msg.agentId === 'w1' && msg.status !== 'running') { hub.off('msg', on); resolve(msg); } };
    hub.on('msg', on);
    hub.send({ threadId: tw.id, agentId: 'w1', text: 'summarise', attachments: [path.join(dir, 'notes.txt')] });
  });
  assert.strictEqual(wm.status, 'done', JSON.stringify(wm));
  assert.strictEqual(wm.text, 'Web answer.');
  assert.ok(sent[0].prompt.includes('hello from a file'), 'text files are pasted into web prompts');
  assert.ok(sent[0].prompt.includes('cannot open or change files'));
  assert.strictEqual(hub.thread(tw.id).sessions.w1, 'https://gemini.google.com/app/abc123def');
  const ws1 = hub.agentStatus().find((a) => a.id === 'w1');
  assert.strictEqual(ws1.usage.plan.today, 1);
  assert.strictEqual(Math.round(ws1.usage.plan.windows[0].used), 25);
  const wm2 = await run(tw.id, 'w1', 'again, limit please');
  assert.strictEqual(sent[1].resumeUrl, 'https://gemini.google.com/app/abc123def', 'continues the same web conversation');
  assert.strictEqual(wm2.status, 'error');
  assert.strictEqual(hub.agentStatus().find((a) => a.id === 'w1').state, 'limited');

  // ---- chat list: pin, duplicate ----
  hub.updateThread(tw.id, { pinned: true });
  assert.strictEqual(hub.threadList().find((x) => x.id === tw.id).pinned, true);
  const dup = hub.duplicateThread(tw.id);
  assert.ok(dup.title.endsWith('(copy)') && !dup.pinned && dup.messages.length === hub.thread(tw.id).messages.length && !Object.keys(dup.sessions).length);

  // GitHub: agents get the token and a note; Copilot reads its prompt from a file.
  ghOn = true;
  const t9 = hub.newThread({});
  const m9 = await run(t9.id, 'a6', 'open a PR');
  assert.strictEqual(m9.status, 'done', m9.error);
  assert.ok(m9.text.includes('sawBrain=true'), m9.text);
  assert.ok(m9.text.includes('sawGithub=true'), m9.text);
  assert.ok(m9.text.includes('token=true'), m9.text);
  assert.ok(m9.text.includes('tools=true'), m9.text);
  assert.ok(!fs.readdirSync(path.join(dir, 'profiles', 'a6')).some((f) => f.startsWith('prompt-')), 'prompt file removed');
  const { getProvider } = require('../src/providers');
  const ca = getProvider('claude').buildArgs({ approval: 'auto_edit' }, { github: true });
  assert.ok(ca.includes('--allowedTools'), 'claude gets git/gh permission');
  const xa = getProvider('codex').buildArgs({ approval: 'auto_edit' }, { github: true });
  assert.ok(xa.join(' ').includes('network_access=true'), 'codex sandbox gets network for git push');
  const m10 = await run(t9.id, 'a1', 'hello');
  assert.strictEqual(m10.status, 'done', m10.error);
  ghOn = false;

  // Reply style and reasoning effort reach the CLI.
  config.settings = { caveman: 'full' };
  const m11 = await run(t9.id, 'a1', 'hello again', { effort: 'max' });
  assert.ok(m11.text.includes('caveman=true'), m11.text);
  assert.ok(m11.text.includes('effort=max'), m11.text);
  config.settings = { caveman: 'off' };
  const m12 = await run(t9.id, 'a1', 'and again');
  assert.ok(m12.text.includes('caveman=false') && m12.text.includes('effort=none'), m12.text);
  const xe = getProvider('codex').buildArgs({ approval: 'auto_edit' }, { effort: 'ultra' }).join(' ');
  assert.ok(xe.includes('model_reasoning_effort="ultra"'), xe);
  const { catalog } = require('../src/efforts');
  fs.mkdirSync(path.join(dir, 'cx'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'cx', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-x', display_name: 'GPT X', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] }, { slug: 'hidden', visibility: 'hide' }] }));
  const cat = catalog({ provider: 'codex' }, path.join(dir, 'cx'));
  assert.deepStrictEqual(cat.models.map((m) => [m.id, m.efforts.join()]), [['gpt-x', 'low,high']]);
  assert.strictEqual(catalog({ provider: 'codex' }, path.join(dir, 'none')).models[0].id, 'gpt-6.3-astra');


  // ---- one account, several chats at once ----
  {
    const c1 = hub.newThread({});
    const c2 = hub.newThread({});
    const slow = run(c1.id, 'a1', 'SLOW-SOLO please');
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(hub.busy('a1', c1.id) && !hub.busy('a1', c2.id), 'busy only in its own chat');
    assert.throws(() => hub.send({ threadId: c1.id, agentId: 'a1', text: 'again' }), /still working in this chat/);
    const t0 = Date.now();
    const quick = await run(c2.id, 'a1', 'quick one');
    assert.strictEqual(quick.status, 'done', JSON.stringify(quick));
    assert.ok(Date.now() - t0 < 1200, 'second chat did not wait for the first');
    assert.strictEqual(hub.agentStatus().find((a) => a.id === 'a1').state, 'working', 'still shows the slow run');
    // A team in a third chat starts while Claude works elsewhere.
    const c3 = hub.newThread({});
    hub.team.start({ threadId: c3.id, agentIds: ['a1', 'a2'], leadId: 'a1', text: 'team while busy' });
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(hub.thread(c3.id).messages.some((m) => m.team && m.team.phase === 'plan'), 'lead planned while busy in another chat');
    assert.ok(hub.busy('a1', c1.id), 'slow chat still running');
    hub.team.stop(c3.id);
    const done = await slow;
    assert.strictEqual(done.status, 'done', 'stopping the team did not stop the other chat: ' + done.error);
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(hub.runs.size, 0);
  }

  // ---- remote control ----
  {
  const { Remote } = require('../src/remote');
  const http = require('http');
  config.remote = { port: 47000 + Math.floor(Math.random() * 2000) };
  const rem = new Remote({ hub, getConfig: () => config, saveConfig: () => {}, builtInRelay: '' });
  const rs = await rem.start();
  assert.ok(rs.on, rs.error);
  const key = config.remote.key;
  assert.ok(key.length >= 30);
  const req = (method, p, { body, cookie, headers = {} } = {}) => new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port: config.remote.port, method, path: p, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: d }));
    });
    rq.on('error', reject);
    rq.end(body ? JSON.stringify(body) : undefined);
  });
  assert.strictEqual((await req('GET', '/api/state')).code, 401, 'no key, no data');
  assert.strictEqual((await req('GET', '/')).code, 401, 'page asks to pair');
  assert.strictEqual((await req('GET', '/?k=wrong')).code, 401);
  const pair = await req('GET', `/?k=${encodeURIComponent(key)}`);
  assert.strictEqual(pair.code, 302);
  const cookie = pair.headers['set-cookie'][0].split(';')[0];
  assert.ok(/HttpOnly/.test(pair.headers['set-cookie'][0]) && /SameSite=Strict/.test(pair.headers['set-cookie'][0]));
  const rst = JSON.parse((await req('GET', '/api/state', { cookie })).body);
  assert.ok(rst.agents.some((a) => a.name === 'Claude #1'));
  assert.strictEqual((await req('POST', '/api/send', { cookie, headers: { 'Content-Type': 'text/plain' } })).code, 415, 'json only');
  assert.strictEqual((await req('POST', '/api/send', { cookie, body: { text: 'x' }, headers: { Origin: 'http://evil.test' } })).code, 403, 'other sites blocked');
  // SSE gets live messages for a chat sent from the phone.
  const got = new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: config.remote.port, path: '/api/events', headers: { Cookie: cookie } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (/event: msg[\s\S]*"status":"done"/.test(buf)) { res.destroy(); resolve(buf); } });
    });
  });
  await new Promise((r) => setTimeout(r, 100));
  const sent = JSON.parse((await req('POST', '/api/send', { cookie, body: { text: 'from phone', mode: 'solo', agentId: 'a1' } })).body);
  assert.ok(sent.threadId, JSON.stringify(sent));
  const sse = await got;
  assert.ok(sse.includes('event: hello') && sse.includes('Done. resumed'), 'live reply streamed');
  const rth = JSON.parse((await req('GET', `/api/thread/${sent.threadId}`, { cookie })).body);
  assert.strictEqual(rth.messages[0].text, 'from phone');
  assert.strictEqual(rth.messages[1].status, 'done');
  // Team from the phone.
  const tsent = JSON.parse((await req('POST', '/api/send', { cookie, body: { text: 'team from phone', mode: 'team', agentIds: ['a1', 'a2'], leadId: 'a1' } })).body);
  assert.ok(tsent.threadId && hub.team.runs.has(tsent.threadId), JSON.stringify(tsent));
  await req('POST', '/api/stop', { cookie, body: { threadId: tsent.threadId } });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!hub.team.runs.has(tsent.threadId), 'phone stopped the team');
  rem.rotate();
  assert.strictEqual((await req('GET', '/api/state', { cookie })).code, 401, 'new key unpairs old phones');
  for (let i = 0; i < 10; i++) await req('GET', '/api/state', { cookie: 'hv_key=bad' });
  assert.strictEqual((await req('GET', `/api/state`, { headers: { 'X-Hive-Key': config.remote.key } })).code, 429, 'locked after many wrong keys');
  rem.stop();
  }

  // ---- relay: the phone reaches the computer from any network ----
  {
  const { Remote } = require('../src/remote');
  const { derive, pieces, open: unseal } = require('../src/relay-client');
  const WebSocket = require('ws');
  const { startDevRelay } = await import('../relay/lib/dev.mjs');
  const dev = await startDevRelay(0);
  const relayUrl = `http://127.0.0.1:${dev.port}`;
  config.remote = { port: 49000 + Math.floor(Math.random() * 900), relayOn: true, relayUrl };
  const rem = new Remote({ hub, getConfig: () => config, saveConfig: () => {}, builtInRelay: '' });
  await rem.start();
  const until = async (fn, ms = 15000, what = 'condition') => {
    const t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 20)); }
  };
  await until(() => rem.status().relay.state === 'on', 45000, 'computer joins the relay'); // Windows CI can be slow to make its first local connection
  const st = rem.status();
  assert.strictEqual(st.urls[0].kind, 'relay');
  const pairUrl = new URL(st.urls[0].pair);
  assert.strictEqual(pairUrl.search, '', 'nothing secret in the part the server sees');
  const h = new URLSearchParams(pairUrl.hash.slice(1));
  const room = h.get('r');
  const keys = derive(h.get('k'), room);
  assert.strictEqual(room, config.remote.relayRoom);

  // A phone: same crypto as the page (Web Crypto there, Node crypto here).
  const phone = (token = keys.phone, r = room) => {
    const ws = new WebSocket(`${relayUrl.replace('http', 'ws')}/api/ws?room=${r}&role=phone&token=${token}`);
    const p = { ws, frames: [], got: [], closed: null };
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      p.frames.push(m);
      if (m.t === 'msg') { const part = JSON.parse(unseal(keys.enc, room, m.d)); if (part.n === 1) p.got.push(JSON.parse(part.s)); }
    });
    ws.on('close', (code) => { p.closed = code; });
    p.send = (obj) => { for (const d of pieces(keys.enc, room, JSON.stringify(obj))) ws.send(JSON.stringify({ t: 'msg', d })); };
    p.ask = async (id, method, path, body) => {
      p.send({ id, ts: Date.now(), method, path, body });
      await until(() => p.got.some((x) => x.re === id), 5000, `answer to ${path}`);
      return p.got.find((x) => x.re === id);
    };
    return p;
  };
  const ph = phone();
  await until(() => ph.frames.some((f) => f.t === 'sys' && f.host === true), 3000, 'phone sees the computer online');
  await until(() => rem.status().relay.phones === 1, 3000, 'computer counts the phone');
  const stt = await ph.ask('s1', 'GET', '/api/state');
  assert.strictEqual(stt.status, 200);
  assert.ok(stt.body.agents.some((a) => a.name === 'Claude #1'));
  const snd = await ph.ask('s2', 'POST', '/api/send', { text: 'via relay', mode: 'solo', agentId: 'a1' });
  assert.ok(snd.body.threadId, JSON.stringify(snd));
  await until(() => ph.got.some((x) => x.ev === 'msg' && x.data.threadId === snd.body.threadId && x.data.msg.status === 'done'), 8000, 'live reply over the relay');
  const done = ph.got.filter((x) => x.ev === 'msg' && x.data.msg.status === 'done').pop();
  assert.ok(/Done/.test(done.data.msg.text), 'final text arrives');
  const th = await ph.ask('s3', 'GET', `/api/thread/${snd.body.threadId}`);
  assert.strictEqual(th.body.messages[0].text, 'via relay');
  // A copied message is refused.
  ph.got.length = 0;
  ph.send({ id: 's2', ts: Date.now(), method: 'POST', path: '/api/send', body: { text: 'again' } });
  await until(() => ph.got.some((x) => x.re === 's2'), 3000, 'replay answer');
  assert.strictEqual(ph.got.find((x) => x.re === 's2').status, 400, 'replayed message refused');
  ph.send({ id: 'old1', ts: Date.now() - 10 * 60 * 1000, method: 'GET', path: '/api/state' });
  await until(() => ph.got.some((x) => x.re === 'old1'), 3000, 'old message answer');
  assert.strictEqual(ph.got.find((x) => x.re === 'old1').status, 400, 'old message refused');
  // Junk the relay passes on is dropped by the computer.
  ph.ws.send(JSON.stringify({ t: 'msg', d: { iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }));
  // Strangers are kept out.
  const bad = phone('x'.repeat(43));
  await until(() => bad.closed != null, 3000, 'wrong token closed');
  assert.strictEqual(bad.closed, 4403);
  const nobody = phone(keys.phone, 'r'.repeat(22));
  await until(() => nobody.closed != null, 3000, 'unknown room closed');
  assert.strictEqual(nobody.closed, 4404);
  const fakeHost = new WebSocket(`${relayUrl.replace('http', 'ws')}/api/ws?room=${room}&role=host&token=${'y'.repeat(43)}&phone=${'0'.repeat(64)}`);
  const fhClosed = await new Promise((r) => fakeHost.on('close', (c) => r(c)));
  assert.strictEqual(fhClosed, 4403, 'another computer cannot take the room');
  assert.strictEqual(rem.status().relay.state, 'on', 'real computer still connected');
  // Pairing code: the computer leaves a sealed room key on the relay; the right code opens it once.
  {
    const { pairKeys, pairOpen } = require('../src/relay-client');
    const pc = await rem.pairCode();
    assert.ok(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(pc.code), pc.code);
    assert.ok(pc.expires > Date.now());
    const { id } = await pairKeys(pc.code);
    const wrong = await fetch(`${relayUrl}/api/pair?id=${'0'.repeat(64)}`);
    assert.strictEqual(wrong.status, 404, 'wrong code finds nothing');
    const got = await fetch(`${relayUrl}/api/pair?id=${id}`);
    assert.strictEqual(got.status, 200);
    const opened = await pairOpen(pc.code, (await got.json()).blob);
    assert.strictEqual(opened.r, room, 'code opens to this room');
    assert.strictEqual(opened.k, config.remote.relayKey, 'code opens to this key');
    const again = await fetch(`${relayUrl}/api/pair?id=${id}`);
    assert.strictEqual(again.status, 404, 'a code works once');
    const probe = await (await fetch(`${relayUrl}/api/pair`)).json();
    assert.strictEqual(probe.relay, true);
  }
  // The computer goes away and comes back; the phone hears both.
  ph.frames.length = 0;
  rem.stopRelay();
  await until(() => ph.frames.some((f) => f.t === 'sys' && f.host === false), 3000, 'phone sees the computer leave');
  // While it is off: a phone opening now still gets the chats (sealed), and can leave a message.
  const ph2 = phone();
  await until(() => ph2.frames.some((f) => f.t === 'cache'), 3000, 'saved copy handed to the phone');
  assert.strictEqual(ph2.frames[0].host, false);
  const snap = JSON.parse(unseal(keys.enc, room, ph2.frames.find((f) => f.t === 'cache').d));
  assert.ok(snap.state.agents.some((a) => a.name === 'Claude #1'), 'accounts in the copy');
  assert.strictEqual(snap.threads[snd.body.threadId].messages[0].text, 'via relay', 'chat in the copy');
  const later = { id: 'qq01', ts: Date.now(), method: 'POST', path: '/api/send', body: { threadId: snd.body.threadId, text: 'while you were away', mode: 'solo', agentId: 'a1' }, q: true };
  for (const d of pieces(keys.enc, room, JSON.stringify(later))) ph2.ws.send(JSON.stringify({ t: 'msg', d, q: true, qid: 'qq01' }));
  await until(() => ph2.frames.some((f) => f.t === 'queued' && f.qid === 'qq01'), 3000, 'relay keeps the message');
  assert.strictEqual(ph2.frames.find((f) => f.qid === 'qq01').n, 1);
  rem.startRelay();
  await until(() => ph.frames.some((f) => f.t === 'sys' && f.host === true), 3000, 'phone sees it return');
  await until(() => ph2.got.some((x) => x.re === 'qq01'), 5000, 'held message runs when the computer is back');
  assert.strictEqual(ph2.got.find((x) => x.re === 'qq01').status, 200);
  assert.ok(ph2.frames.some((f) => f.t === 'queued' && f.n === 0), 'phone told nothing is waiting');
  await until(() => hub.thread(snd.body.threadId).messages.some((m) => m.text === 'while you were away'), 3000, 'message in the chat');
  assert.ok(config.remote.queuedIds.qq01, 'held message remembered so it never runs twice');
  ph2.ws.close();
  // A new key moves to a new room; the old phone can no longer reach the computer.
  ph.frames.length = 0;
  rem.rotate();
  await until(() => rem.status().relay.state === 'on', 3000, 'relay back after new key');
  assert.notStrictEqual(config.remote.relayRoom, room);
  await until(() => ph.frames.some((f) => f.t === 'sys' && f.host === false), 3000, 'old phone sees the computer gone');
  // Relay settings.
  assert.throws(() => rem.setRelay({ url: 'http://example.com' }), /relay address/);
  rem.setRelay({ on: false });
  assert.strictEqual(rem.status().relay.state, 'off');
  // An address that is a plain web page (like a new "Hello World" Worker) says so quickly.
  {
    const http = require('http');
    const hello = http.createServer((q, res) => res.end('Hello World!'));
    await new Promise((r) => hello.listen(0, '127.0.0.1', r));
    const { RelayLink } = require('../src/relay-client');
    const lk = new RelayLink({ url: `http://127.0.0.1:${hello.address().port}`, room: 'r'.repeat(22), key: 'k'.repeat(43), route: () => ({ status: 200, body: {} }) });
    const t0 = Date.now();
    lk.start();
    await until(() => /not the Hivemind relay/.test(lk.error), 5000, 'hello-world address explained');
    assert.ok(Date.now() - t0 < 5000);
    lk.stop();
    hello.close();
  }
  ph.ws.close();
  rem.stop();
  // Built-in relay: a new install connects with no address pasted and no switch flipped.
  {
    // A port the system hands out, so Windows' reserved port ranges never get in the way.
    const freePort = () => new Promise((res) => { const s = require('net').createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
    const cfg2 = { ...config, remote: { port: await freePort() } };
    const r2 = new Remote({ hub, getConfig: () => cfg2, saveConfig: () => {}, builtInRelay: relayUrl + '/' });
    const st2 = await r2.start();
    assert.ok(st2.on, st2.error);
    await until(() => r2.status().relay.state === 'on', 5000, 'built-in relay joins by itself');
    const s2 = r2.status();
    assert.strictEqual(s2.relay.on, true);
    assert.strictEqual(s2.relay.url, '', 'no address stored');
    assert.strictEqual(s2.relay.builtIn, relayUrl);
    assert.ok(s2.urls[0].kind === 'relay' && s2.urls[0].pair.startsWith(`${relayUrl}/#r=${cfg2.remote.relayRoom}&k=`), JSON.stringify(s2.urls[0]));
    r2.setRelay({ on: false });
    assert.strictEqual(r2.status().relay.on, false);
    assert.strictEqual(r2.status().relay.state, 'off');
    r2.setRelay({ on: true, url: '' });
    await until(() => r2.status().relay.state === 'on', 5000, 'built-in relay back on');
    r2.stop();
    assert.strictEqual(new Remote({ hub, getConfig: () => cfg2, saveConfig: () => {} }).builtInRelay, 'https://hivemind-relay.amirs3486j.workers.dev', 'package.json relay is the default');
    // No built-in relay and no address: stays off, and turning it on asks for an address.
    const cfg3 = { ...config, remote: { port: await freePort() } };
    const r3 = new Remote({ hub, getConfig: () => cfg3, saveConfig: () => {}, builtInRelay: '' });
    await r3.start();
    assert.strictEqual(r3.status().relay.on, false);
    assert.throws(() => r3.setRelay({ on: true }), /relay address/);
    r3.stop();
  }
  await dev.close();
  }

  console.log('hub tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
