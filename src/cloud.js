#!/usr/bin/env node
// Hivemind in Google Colab: stands in for the computer while it is off.
//
// It joins the same relay room as the computer (with the key from Settings -> Phone remote ->
// Run in Colab), picks up the chats and the messages the phone left, runs them with the AI CLIs
// that were signed in inside Colab, saves the work to GitHub, and stops by itself:
//   - after HIVE_IDLE_MIN minutes with nothing running and no phone activity (default 10),
//   - after HIVE_MAX_HOURS hours in total (default 6),
//   - or at once when the computer comes back online.
// The notebook then releases the Colab machine, so no credits are used while nothing happens.
//
// Environment:
//   HIVE_CLOUD_KEY  required, from the desktop app
//   HIVE_WORK       where projects are cloned (default ~/hivemind-projects)
//   HIVE_DATA       where chats are kept (default ~/.hivemind-cloud)
//   GH_TOKEN        optional, lets it clone private repos and push the work
// Logins, one per account. Add _2, _3 ... _9 for more accounts of the same AI, numbered in the same
// order as the accounts in Hivemind on the computer:
//   CLAUDE_CODE_OAUTH_TOKEN  from `claude setup-token` (or ANTHROPIC_API_KEY, billed per use)
//   CODEX_AUTH_JSON          the text of that account's Codex auth.json (or OPENAI_API_KEY, billed per use)
//   GEMINI_API_KEY           a Google AI Studio key, used for Gemini and Antigravity accounts
// Or none of these: with a Colab key that has its own secret (c), the computer's Send logins button
// leaves the logins on the relay, sealed for Colab, and they arrive when this copy joins.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Hub } = require('./hub');
const { Brain } = require('./brain');
const { Usage } = require('./usage');
const { Remote } = require('./remote');

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

function readKey(raw) {
  try {
    const j = JSON.parse(Buffer.from(String(raw || '').trim(), 'base64url').toString('utf8'));
    if (j && j.v === 1 && /^https?:\/\//.test(j.u) && j.r && j.k) return { v: 1, u: j.u, r: j.r, k: j.k, c: typeof j.c === 'string' ? j.c : '' };
  } catch {}
  return null;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 180000, maxBuffer: 8 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
  });
}

function which(bin) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(dir, bin);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {}
  }
  return '';
}

// The logins the notebook passed in, one entry per account, in order: NAME, NAME_2 ... NAME_9.
// They are taken out of this process's environment, so no AI can read another account's login.
const LOGIN_VARS = {
  claude: [['CLAUDE_CODE_OAUTH_TOKEN', 'env'], ['ANTHROPIC_API_KEY', 'env']],
  codex: [['CODEX_AUTH_JSON', 'file'], ['OPENAI_API_KEY', 'env']],
  gemini: [['GEMINI_API_KEY', 'env']],
};
function takeLogins(env = process.env) {
  const out = { claude: [], codex: [], gemini: [] };
  for (const [p, vars] of Object.entries(LOGIN_VARS)) {
    for (const [name, how] of vars) {
      for (let i = 1; i <= 9; i++) {
        const k = i === 1 ? name : `${name}_${i}`;
        const v = String(env[k] || '').trim();
        delete env[k];
        if (!v) continue;
        out[p].push(how === 'file' ? { authJson: v, label: k } : { env: { [name]: v }, label: k });
      }
    }
  }
  return out;
}

// The logins the computer sent, by account id: { id: login }. Only well-formed ones are kept.
function sentLogins(v) {
  const out = {};
  for (const [id, x] of Object.entries((v && v.accounts) || {})) {
    if (typeof id !== 'string' || id.length > 80 || !x || typeof x !== 'object') continue;
    if (x.provider === 'claude' && typeof x.token === 'string' && /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(x.token)) {
      out[id] = { provider: 'claude', env: { CLAUDE_CODE_OAUTH_TOKEN: x.token }, label: 'the login sent from your computer' };
    } else if (x.provider === 'gemini' && x.google && typeof x.google.refresh_token === 'string' && x.google.refresh_token) {
      out[id] = { provider: 'gemini', google: x.google, label: 'its Google sign-in from your computer' };
    }
  }
  return out;
}

// Which AI CLIs can run here: installed, and given at least one login (from a secret or the computer).
function availableProviders(logins, sent = {}) {
  const out = new Set();
  for (const p of Object.keys(logins)) if ((logins[p].length || Object.values(sent).some((x) => x.provider === p)) && which(p)) out.add(p);
  return out;
}

// Gemini and Antigravity accounts on the computer both run with the Gemini CLI here.
const cloudProvider = (p) => (p === 'antigravity' ? 'gemini' : p);

const COLORS = { claude: '#e08a5f', codex: '#5fd39a', gemini: '#7aa2ff' };
const NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };

async function main() {
  const key = readKey(process.env.HIVE_CLOUD_KEY);
  if (!key) { console.error('HIVE_CLOUD_KEY is missing or not valid. Copy it again from Hivemind: Settings, Phone remote, Run in Colab.'); process.exit(2); }
  const work = process.env.HIVE_WORK || path.join(os.homedir(), 'hivemind-projects');
  const data = process.env.HIVE_DATA || path.join(os.homedir(), '.hivemind-cloud');
  const idleMs = Math.max(2, +process.env.HIVE_IDLE_MIN || 10) * 60000;
  const maxMs = Math.max(0.5, +process.env.HIVE_MAX_HOURS || 6) * 3600000;
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(data, { recursive: true });

  const logins = takeLogins();
  let sent = {};
  const providers = availableProviders(logins);
  if (!providers.size && !key.c) { console.error('No AI is signed in. Add at least one secret in the notebook (CLAUDE_CODE_OAUTH_TOKEN, CODEX_AUTH_JSON or GEMINI_API_KEY), or copy the Colab key again and press Send logins in Hivemind.'); process.exit(3); }
  if (providers.size) log('AIs ready here:', [...providers].map((p) => `${NAMES[p]} (${logins[p].length} account${logins[p].length > 1 ? 's' : ''})`).join(', '));
  else log('Waiting for the logins sent from your computer…');

  const config = {
    agents: [],
    userName: process.env.HIVE_USER || 'you',
    defaultWorkspace: work,
    brainDir: path.join(data, 'brain'),
    settings: { defaultApproval: 'auto_edit', githubForAgents: !!process.env.GH_TOKEN },
    remote: { port: 47000 + crypto.randomInt(2000), key: crypto.randomBytes(24).toString('base64url'), relayUrl: key.u.replace(/\/+$/, ''), relayOn: true, relayRoom: key.r, relayKey: key.k, colabSecret: key.c },
  };
  const saveConfig = () => {};
  const session = `hivemind-colab-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;

  // Gives an account its login: its own token or key, or its own Codex auth.json in its own folder.
  // A Codex file is written once per session, so the tokens Codex refreshes are kept.
  const withLogin = (agent, login) => {
    // A Google sign-in for the Gemini CLI: its own home with the sign-in file and the setting that picks it.
    if (login.google) {
      const dir = path.join(data, 'profiles', agent.id, '.gemini');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const f = path.join(dir, 'oauth_creds.json');
      if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(login.google), { mode: 0o600 });
      const sf = path.join(dir, 'settings.json');
      if (!fs.existsSync(sf)) fs.writeFileSync(sf, JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }, null, 2));
    }
    if (login.authJson) {
      const dir = path.join(data, 'profiles', agent.id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const f = path.join(dir, 'auth.json');
      if (!fs.existsSync(f)) fs.writeFileSync(f, login.authJson, { mode: 0o600 });
    }
    return { ...agent, approval: 'auto_edit', limits: {}, useDefaultLogin: false, cloudEnv: login.env || {} };
  };
  const said = new Set();
  let lastAgents = [];
  // Each agent keeps the id the computer gave it, so queued messages reach the right one. The
  // computer's accounts of one AI get the Colab logins in order (secret, secret_2, ...); with fewer
  // logins than accounts they take turns, and extra logins become accounts of their own.
  const setAgents = (list) => {
    lastAgents = list || [];
    const next = [];
    const used = { claude: 0, codex: 0, gemini: 0 };
    for (const a of list || []) {
      const p = a && cloudProvider(a.provider);
      if (!a || typeof a.id !== 'string' || !providers.has(p)) continue;
      // Its own login from the computer first; otherwise the secrets (or the sent logins) take turns.
      const pool = logins[p].length ? logins[p] : Object.values(sent).filter((x) => x.provider === p);
      const own = sent[a.id] && sent[a.id].provider === p ? sent[a.id] : null;
      if (!own && !pool.length) continue;
      const login = own || pool[used[p]++ % pool.length];
      const name = a.name || NAMES[p];
      if (!said.has(`${a.id}|${login.label}`)) { said.add(`${a.id}|${login.label}`); log(`${name} uses ${login.label}`); }
      next.push(withLogin({ id: a.id, name, accountLabel: a.accountLabel || '', provider: p, color: a.color || COLORS[p] }, login));
    }
    for (const p of providers) {
      for (let i = used[p]; i < logins[p].length; i++) {
        const n = i + 1;
        next.push(withLogin({ id: `cloud-${p}-${n}`, name: `${NAMES[p]} ${n > 1 ? `#${n} ` : ''}(Colab)`, provider: p, color: COLORS[p] }, logins[p][i]));
      }
    }
    config.agents = next;
    hub.emit('agents');
  };

  const githubEnv = () => (process.env.GH_TOKEN ? {
    env: { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GH_TOKEN, GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' },
    note: '=== GITHUB ===\nYou are running in Google Colab while the user\'s computer is off. git is signed in to GitHub (GH_TOKEN is set). ' +
      `Commit your work and push it to the branch "${session}" (git push origin HEAD:${session}), unless the user names a branch. ` +
      'Never force-push, never rewrite pushed history, and never print the token. This machine is temporary, so anything not pushed is lost.',
  } : null);

  // git asks this small script for the password, so the token is never written into a URL or a config file.
  const askpass = path.join(data, 'askpass.sh');
  fs.writeFileSync(askpass, '#!/bin/sh\ncase "$1" in *sername*) echo x-access-token ;; *) echo "$GH_TOKEN" ;; esac\n', { mode: 0o700 });
  const gitEnv = { ...process.env, GIT_ASKPASS: askpass, GIT_TERMINAL_PROMPT: '0' };

  // Logins the computer sent through the relay. They arrive before anything this copy has to run.
  const gotLogins = (v) => {
    sent = sentLogins(v);
    if (!process.env.GH_TOKEN && typeof v.github === 'string' && /^[A-Za-z0-9_]{20,255}$/.test(v.github)) {
      process.env.GH_TOKEN = v.github;
      gitEnv.GH_TOKEN = v.github;
      config.settings.githubForAgents = true;
      log('GitHub uses the sign-in sent from your computer');
    }
    for (const p of availableProviders(logins, sent)) providers.add(p);
    const n = Object.keys(sent).length;
    log(n ? `Got ${n} login${n > 1 ? 's' : ''} from your computer. AIs ready here: ${[...providers].map((p) => NAMES[p]).join(', ') || 'none (their tools are not installed)'}` : 'Your computer sent no AI logins.');
    setAgents(lastAgents);
  };

  const hub = new Hub({ dataDir: data, brain: new Brain(config.brainDir), usage: new Usage(path.join(data, 'usage.json')), getConfig: () => config, githubEnv });
  setAgents([]);

  // The computer's folders, mapped to clones here.
  const local = new Map();
  hub.wsPath = (p) => local.get(p) || p;
  let remote = null;
  const preparing = new Map();
  const ensureRepo = (ws) => {
    if (!ws || local.has(ws) || fs.existsSync(ws)) return Promise.resolve();
    if (preparing.has(ws)) return preparing.get(ws);
    const job = (async () => {
      const url = remote.repos()[ws];
      const base = String(ws).split(/[\\/]/).filter(Boolean).pop() || 'project';
      const name = (url ? url.replace(/\.git$/, '').split('/').pop() : base).replace(/[^\w.-]/g, '_');
      const dest = path.join(work, name);
      if (!fs.existsSync(dest)) {
        if (url) {
          log(`Cloning ${url} for ${base}`);
          const r = await run('git', ['clone', '--depth', '50', '--no-single-branch', url, dest], { env: gitEnv });
          if (!r.ok) { log(`Could not clone ${url}: ${r.err.split('\n')[0]}`); fs.mkdirSync(dest, { recursive: true }); }
        } else {
          log(`No GitHub repo known for ${base}; starting an empty folder.`);
          fs.mkdirSync(dest, { recursive: true });
        }
      }
      local.set(ws, dest);
    })().finally(() => preparing.delete(ws));
    preparing.set(ws, job);
    return job;
  };

  // Work left uncommitted or unpushed goes to its own branch, never to the main one.
  const saveWork = async (dir) => {
    if (!process.env.GH_TOKEN || !fs.existsSync(path.join(dir, '.git'))) return;
    const st = await run('git', ['status', '--porcelain'], { cwd: dir });
    if (st.ok && st.out.trim()) {
      await run('git', ['add', '-A'], { cwd: dir });
      await run('git', ['-c', 'user.name=Hivemind in Colab', '-c', 'user.email=hivemind-colab@users.noreply.github.com', 'commit', '-m', 'Work from Hivemind in Colab'], { cwd: dir });
    }
    const ahead = await run('git', ['log', '--oneline', '--branches', '--not', '--remotes', '-n', '1'], { cwd: dir });
    if (!ahead.ok || !ahead.out.trim()) return;
    const r = await run('git', ['push', 'origin', `HEAD:refs/heads/${session}`], { cwd: dir, env: gitEnv });
    log(r.ok ? `Saved work in ${path.basename(dir)} to branch ${session}` : `Could not push ${path.basename(dir)}: ${r.err.split('\n')[0]}`);
  };
  const saveAll = async () => { for (const dir of new Set(local.values())) await saveWork(dir); };

  let last = Date.now();
  const touch = () => { last = Date.now(); };
  hub.on('msg', (m) => {
    touch();
    if (m.msg && m.msg.status && m.msg.status !== 'running') {
      const t = hub.thread(m.threadId);
      const dir = t && local.get(t.workspace);
      if (dir) saveWork(dir).catch(() => {});
    }
  });

  let stopping = false;
  const shutdown = async (why, code = 0) => {
    if (stopping) return;
    stopping = true;
    log(`Stopping: ${why}`);
    try { hub.team.stopAll(); hub.stopAll(); } catch {}
    await saveAll().catch(() => {});
    try { remote.pushCache(); } catch {}
    await new Promise((r) => setTimeout(r, 1500));
    try { remote.stop(true); } catch {}
    process.exit(code);
  };

  remote = new Remote({
    hub, getConfig: () => config, saveConfig, builtInRelay: '', kind: 'cloud', onLogins: gotLogins,
    onSnapshot: (snap) => { if (snap.state && Array.isArray(snap.state.agents) && snap.by !== 'cloud') setAgents(snap.state.agents); },
    onYield: () => shutdown('your computer is back online'),
    onChange: () => { if (remote && remote.link && remote.link.phoneCount) touch(); },
  });
  const route = remote.route.bind(remote);
  remote.route = async (method, p, body) => {
    touch();
    if (method === 'POST' && p === '/api/send' && body && body.threadId) {
      const t = hub.thread(String(body.threadId));
      if (t) await ensureRepo(t.workspace);
    }
    return route(method, p, body);
  };
  await remote.start();
  log('Joining your relay…');

  process.on('SIGTERM', () => shutdown('stopped'));
  process.on('SIGINT', () => shutdown('stopped'));
  const started = Date.now();
  let saidOn = false;
  let onlineAt = 0;
  setInterval(() => {
    const l = remote.link;
    if (l && l.state === 'on' && !saidOn) { saidOn = true; log('Online. Your phone can use Hivemind now.'); onlineAt = Date.now(); }
    // Nothing to run the AIs with: no secrets, and the computer sent none.
    if (onlineAt && !providers.size && Date.now() - onlineAt > 20000) return shutdown('no AI logins. In Hivemind on your computer: Settings, Phone remote, Send logins', 3);
    if (l && l.state === 'error') return shutdown(l.error || 'the relay refused this copy', 4);
    const busy = hub.runs.size > 0 || hub.team.runs.size > 0;
    if (busy) touch();
    if (!busy && Date.now() - last > idleMs) return shutdown(`nothing to do for ${Math.round(idleMs / 60000)} minutes`);
    if (Date.now() - started > maxMs) return shutdown(`reached the ${Math.round(maxMs / 3600000)} hour limit`);
  }, 15000);
}

if (require.main === module) main().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
module.exports = { readKey, takeLogins, sentLogins };
