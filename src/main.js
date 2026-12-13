const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const { Brain } = require('./brain');
const { Usage } = require('./usage');
const { Hub, IS_WIN, quoteCmd } = require('./hub');
const { PROVIDERS, getProvider } = require('./providers');
const { readJson, writeJson, uid } = require('./store');
const { fetchPlan, agyModels, poolOf } = require('./planlimits');
const { WebApps } = require('./webapps');
const { scan, syncShared } = require('./abilities');
const { GitHub, Repo, gitInfo, gitCheckout, gitInit } = require('./github');
const efforts = require('./efforts');
const { Remote } = require('./remote');
const { Shells } = require('./shells');
const { findExpo } = require('./links');
const qrcode = require('qrcode-generator');

const COLORS = ['#d9875f', '#8ea3d4', '#8fb996', '#b79ad0', '#d48c8c', '#7fb5bf', '#cdb06e', '#a3ab8e'];

let win;
let config;
let brain;
let usage;
let hub;
let web;
let github;
let remote;
// Terminals: output goes to the window, and an Expo Go link in it is lifted into the chat.
const termTail = new Map(); // terminal id -> last bit of output, so a link split across chunks is found
const termExpo = new Map(); // terminal id -> the Expo link it printed
const shells = new Shells((ch, p) => {
  send(ch, p);
  if (!hub || !p || !p.id) return;
  const threadId = shells.threadOf(p.id);
  if (!threadId) return;
  if (ch === 'push:termOut') {
    const tail = ((termTail.get(p.id) || '') + p.data).slice(-600);
    termTail.set(p.id, tail);
    const url = findExpo(tail);
    if (url && termExpo.get(p.id) !== url) { termExpo.set(p.id, url); hub.setExpo(threadId, url, 'Terminal'); }
  } else if (ch === 'push:termExit') {
    termTail.delete(p.id);
    const url = termExpo.get(p.id);
    termExpo.delete(p.id);
    const t = hub.thread(threadId);
    if (url && t && t.expo && t.expo.url === url) hub.setExpo(threadId, '');
  }
});
// What agents get when GitHub is linked. The token lives in memory only.
let ghSnap = { login: '', token: '' };
const dataDir = () => app.getPath('userData');
const configFile = () => path.join(dataDir(), 'config.json');

function loadConfig() {
  config = readJson(configFile(), null) || {
    agents: [],
    brainDir: path.join(dataDir(), 'brain'),
    defaultWorkspace: path.join(os.homedir(), 'HivemindProjects'),
  };
  config.agents = config.agents || [];
  config.settings = { ...DEFAULT_SETTINGS, ...(config.settings || {}) };
  // The Prism look is the new default; switch existing installs to it once.
  if (!config.prismLook) { config.theme = 'prism'; config.prismLook = true; }
  // The plain black-and-white look replaced the old blue default; move installs that never picked a colour.
  if (!config.plainLook) { if (config.settings.accent === 'cobalt') config.settings.accent = 'mono'; config.plainLook = true; }
  fs.mkdirSync(config.defaultWorkspace, { recursive: true });
}

const DEFAULT_SETTINGS = {
  sendKey: 'enter', // or 'mod-enter'
  notifyDone: true,
  density: 'comfortable',
  fontSize: 13.5,
  reduceMotion: false,
  composerUsage: true,
  refreshMin: 5,
  warnPct: 80,
  teamMaxPct: 98,
  defaultApproval: 'auto_edit',
  shareSetup: true,
  autoUpdate: true,
  githubForAgents: true,
  githubPush: 'direct',
  caveman: 'full',
  sideOpen: true,
  userName: '',
  accent: 'mono',
  radius: 'balanced',
  glow: 100,
  horizon: 'balanced',
  glyphs: true,
  mascots: true,
  motion: 'standard',
  steps: 'default',
  contrast: 'default',
  font: 'google',
};
const SETTING_RULES = {
  sendKey: (v) => ['enter', 'mod-enter'].includes(v),
  notifyDone: (v) => typeof v === 'boolean',
  density: (v) => ['comfortable', 'compact'].includes(v),
  fontSize: (v) => [12.5, 13.5, 14.5, 15.5].includes(v),
  reduceMotion: (v) => typeof v === 'boolean',
  composerUsage: (v) => typeof v === 'boolean',
  refreshMin: (v) => [2, 5, 10, 30].includes(v),
  warnPct: (v) => Number.isFinite(v) && v >= 50 && v <= 99,
  teamMaxPct: (v) => Number.isFinite(v) && v >= 50 && v <= 100,
  defaultApproval: (v) => ['safe', 'auto_edit', 'full'].includes(v),
  shareSetup: (v) => typeof v === 'boolean',
  autoUpdate: (v) => typeof v === 'boolean',
  githubForAgents: (v) => typeof v === 'boolean',
  githubPush: (v) => ['direct', 'branch'].includes(v),
  caveman: (v) => ['off', 'lite', 'full', 'ultra'].includes(v),
  sideOpen: (v) => typeof v === 'boolean',
  userName: (v) => typeof v === 'string' && v.length <= 40,
  accent: (v) => ['model', 'cobalt', 'iris', 'amber', 'mono'].includes(v),
  radius: (v) => ['sharp', 'balanced', 'soft'].includes(v),
  glow: (v) => [0, 35, 70, 100].includes(v),
  horizon: (v) => ['subtle', 'balanced', 'vivid'].includes(v),
  glyphs: (v) => typeof v === 'boolean',
  mascots: (v) => typeof v === 'boolean',
  motion: (v) => ['off', 'subtle', 'standard', 'ultra'].includes(v),
  steps: (v) => ['default', 'verbose'].includes(v),
  contrast: (v) => ['default', 'strong'].includes(v),
  font: (v) => ['google', 'system', 'mono'].includes(v),
};

function saveConfig() {
  writeJson(configFile(), config);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Window chrome colors per theme (must match renderer/styles.css).
const THEMES = {
  prism: { bg: '#070708', side: '#070708', symbol: '#9aa0a8' },
  space: { bg: '#0d0e11', side: '#0d0e11', symbol: '#9aa0a8' },
  warm: { bg: '#1f1e1c', side: '#1f1e1c', symbol: '#a6a39a' },
};
const themeOf = () => THEMES[config.theme] || THEMES.prism;

function createWindow() {
  const th = themeOf();
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: th.bg,
    title: 'Hivemind',
    titleBarStyle: 'hidden',
    titleBarOverlay: IS_WIN ? { color: th.bg, symbolColor: th.symbol, height: 47 } : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// Open a real console window with this account's env, so the user signs in with the official CLI.
function resolveCli(provider, agent) {
  const cli = agent.cliPath || provider.defaultCli;
  return provider.resolveCli ? provider.resolveCli(cli) : cli;
}

function openConsole(agent, command, hint) {
  const provider = getProvider(agent.provider);
  const profileDir = path.join(dataDir(), 'profiles', agent.id);
  fs.mkdirSync(profileDir, { recursive: true });
  const extraEnv = provider.profileEnv(agent, profileDir);
  const cli = resolveCli(provider, agent);
  const cmd = command.replace(/^\S+/, IS_WIN ? quoteCmd(cli) : cli);
  return openTerminal(agent.name, cmd, hint, extraEnv);
}

function openTerminal(title, cmd, hint, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  const safe = (s) => String(s).replace(/[^\w .,:/()@-]/g, '');
  if (IS_WIN) {
    const line = `start "Hivemind - ${safe(title)}" cmd /k "echo ${safe(hint)} & echo. & ${cmd}"`;
    spawn(line, { shell: true, env, detached: true, windowsHide: false }).unref();
    return { ok: true };
  }
  const envStr = Object.entries(extraEnv).map(([k, v]) => `${k}="${v}"`).join(' ');
  return { ok: false, manual: `${envStr} ${cmd}`.trim() };
}

// ---- logins sent to Hivemind in Colab ----
// So the user does not paste each AI login into Colab. Only after they press the button:
//   Claude: a long-lived token from `claude setup-token`, picked up when they copy it.
//   Gemini and Antigravity: the account's Google sign-in file, when it signs in with Google
//     (Google keeps that sign-in valid on both machines).
//   GitHub: this app's GitHub sign-in, so Colab can clone and save the work.
// Codex is left out: its sign-in renews itself, and two machines sharing it log each other out.
// Tokens are kept here encrypted by the system (safeStorage) and go to the relay sealed with a key
// only Colab has, so neither the relay nor the phone can read them.
const colab = { watch: null, sessionTokens: {}, lastAuto: 0 };
const CLAUDE_TOKEN_RE = /sk-ant-oat01-[A-Za-z0-9_-]{20,}(?:\r?\n[A-Za-z0-9_-]+(?=\r?\n|$))*/;
function colabStore() { return config.colabTokens || (config.colabTokens = {}); }
function claudeToken(id) {
  if (colab.sessionTokens[id]) return colab.sessionTokens[id];
  const b = colabStore()[id];
  if (!b) return '';
  try { return safeStorage.decryptString(Buffer.from(b, 'base64')); } catch { return ''; }
}
function keepClaudeToken(id, token) {
  colab.sessionTokens[id] = token;
  if (safeStorage.isEncryptionAvailable()) { colabStore()[id] = safeStorage.encryptString(token).toString('base64'); saveConfig(); }
}
function googleSignIn(a) {
  if (!['gemini', 'antigravity'].includes(a.provider)) return null;
  const home = a.useDefaultLogin ? os.homedir() : path.join(dataDir(), 'profiles', a.id);
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'oauth_creds.json'), 'utf8'));
    if (!j || typeof j.refresh_token !== 'string' || !j.refresh_token) return null;
    const keep = {};
    for (const k of ['access_token', 'refresh_token', 'scope', 'token_type', 'expiry_date']) if (j[k] != null) keep[k] = j[k];
    return keep;
  } catch { return null; }
}
async function colabPayload() {
  const accounts = {};
  for (const a of config.agents) {
    if (a.provider === 'claude') { const t = claudeToken(a.id); if (t) accounts[a.id] = { provider: 'claude', token: t }; }
    const g = googleSignIn(a);
    if (g) accounts[a.id] = { provider: 'gemini', google: g };
  }
  let gh = '';
  try { if (github.state && github.state.signedIn) gh = (await github.token()) || ''; } catch {}
  return { accounts, github: gh };
}
function colabStatus() {
  const list = config.agents.filter((a) => ['claude', 'codex', 'gemini', 'antigravity'].includes(a.provider)).map((a) => ({
    id: a.id, name: a.name, label: a.accountLabel || '', provider: a.provider,
    ready: a.provider === 'claude' ? !!claudeToken(a.id) : a.provider === 'codex' ? false : !!googleSignIn(a),
  }));
  return { accounts: list, github: !!(github.state && github.state.signedIn), auto: !!config.colabAuto, watching: colab.watch ? colab.watch.id : '', vaultAt: remote && remote.link ? remote.link.vaultAt : null };
}
// Sends what is found now. With nothing to send, the relay's copy is removed.
async function colabSend() {
  colab.lastAuto = Date.now();
  const p = await colabPayload();
  const empty = !Object.keys(p.accounts).length && !p.github;
  const at = await remote.sendVault(empty ? null : p);
  config.colabAuto = !empty;
  config.colabSig = empty ? '' : crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex');
  saveConfig();
  send('push:colab', colabStatus());
  return { ...colabStatus(), sent: !empty, at, count: Object.keys(p.accounts).length };
}
// After the first send, keep Colab's copy current: when the relay has none, or a login changed.
async function colabKeepFresh(at) {
  if (!config.colabAuto || Date.now() - colab.lastAuto < 5 * 60 * 1000) return;
  const p = await colabPayload();
  const sig = crypto.createHash('sha256').update(JSON.stringify(p)).digest('hex');
  if (at && sig === config.colabSig) return;
  colab.lastAuto = Date.now();
  await colabSend().catch(() => {});
}
function stopColabWatch() {
  if (!colab.watch) return;
  clearInterval(colab.watch.timer);
  colab.watch = null;
}
// Opens `claude setup-token` for one account and watches the clipboard for the token it prints,
// for up to 10 minutes. The token is taken off the clipboard once it is saved.
function colabClaude(id) {
  const a = config.agents.find((x) => x.id === id && x.provider === 'claude');
  if (!a) throw new Error('That Claude account is gone.');
  stopColabWatch();
  const before = clipboard.readText() || '';
  const started = Date.now();
  const timer = setInterval(async () => {
    if (Date.now() - started > 10 * 60 * 1000) { stopColabWatch(); send('push:colab', { ...colabStatus(), timeout: id }); return; }
    const text = clipboard.readText() || '';
    if (text === before) return;
    const m = CLAUDE_TOKEN_RE.exec(text);
    if (!m) return;
    const token = m[0].replace(/\s+/g, '');
    if (token.length < 60) return;
    stopColabWatch();
    keepClaudeToken(id, token);
    if (clipboard.readText() === text) clipboard.clear();
    let r = null;
    try { r = await colabSend(); } catch (e) { r = { error: e.message || String(e) }; }
    send('push:colab', { ...colabStatus(), got: id, name: a.name, error: r && r.error ? r.error : '' });
  }, 700);
  colab.watch = { id, timer };
  const opened = openConsole(a, 'claude setup-token', 'Sign in, then copy the token it prints. Hivemind picks it up by itself.');
  send('push:colab', colabStatus());
  return { ...opened, watching: id };
}
function colabForget() {
  stopColabWatch();
  config.colabTokens = {};
  colab.sessionTokens = {};
  config.colabAuto = false;
  config.colabSig = '';
  saveConfig();
  return remote.sendVault(null).then(() => colabStatus(), () => colabStatus());
}

// ---- GitHub ----
async function refreshGithub(force) {
  const st = await github.status(force);
  const token = st.signedIn && config.settings.githubForAgents ? await github.token() : '';
  ghSnap = { login: st.signedIn ? st.login : '', token };
  send('push:github', githubState());
  return githubState();
}
function githubState() {
  return { ...github.state, forAgents: !!config.settings.githubForAgents, agentsReady: !!ghSnap.token };
}
function githubEnv() {
  if (!config.settings.githubForAgents || !ghSnap.token) return null;
  return {
    env: { GH_TOKEN: ghSnap.token, GITHUB_TOKEN: ghSnap.token },
    note: `=== GITHUB ===\nThe user linked GitHub as @${ghSnap.login}. git and the gh CLI are signed in for you (GH_TOKEN is set). ` +
      'Use them whenever the request needs GitHub: clone, branch, commit, push, pull requests, issues, releases (gh release create <tag> --generate-notes, attach build files), ' +
      'and Actions (gh workflow list, gh workflow run <file> --ref <branch>, gh run watch <id>, gh run view <id> --log-failed, gh run rerun <id> --failed). ' +
      (config.settings.githubPush === 'branch'
        ? 'Push changes to a new branch and open a pull request unless the user names a branch. '
        : 'When the work is done, commit and push straight to the branch the folder is on, unless the user asks for a pull request. ') +
      'Never force-push, never rewrite pushed history, and never print the token.',
  };
}

// ---- usage stats for the welcome card ----
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function stats({ range = '30d', project = '' } = {}) {
  const now = Date.now();
  const span = range === '7d' ? 7 : range === '30d' ? 30 : 0;
  const from = span ? now - span * 864e5 : 0;
  const all = hub.threads;
  const projects = [...new Set(all.map((t) => t.workspace).filter(Boolean))];
  const threads = all.filter((t) => !project || t.workspace === project);
  let sessions = 0, messages = 0, input = 0, output = 0, cached = 0;
  const days = new Set();
  const byModel = {};
  const byDay = {};
  const heat = {};
  let first = now;
  for (const t of threads) {
    let hit = false;
    for (const m of t.messages) {
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      const day = dayKey(m.t);
      const u = m.usage || {};
      const tok = (u.input || 0) + (u.output || 0);
      if (m.role === 'assistant' && tok) heat[day] = (heat[day] || 0) + tok;
      if (m.t < from) continue;
      hit = true;
      messages++;
      days.add(day);
      first = Math.min(first, m.t);
      if (m.role !== 'assistant' || !tok) continue;
      const name = m.model || (getProvider(m.provider) || {}).label || 'Unknown';
      const x = (byModel[name] = byModel[name] || { name, input: 0, output: 0, cached: 0, provider: m.provider });
      x.input += u.input || 0;
      x.output += u.output || 0;
      x.cached += u.cached || 0;
      input += u.input || 0;
      output += u.output || 0;
      cached += u.cached || 0;
      (byDay[day] = byDay[day] || {})[name] = (byDay[day][name] || 0) + tok;
    }
    if (hit) sessions++;
  }
  const tokens = input + output;
  const models = Object.values(byModel).sort((a, b) => (b.input + b.output) - (a.input + a.output))
    .map((x) => ({ ...x, share: tokens ? (x.input + x.output) / tokens : 0, cacheRate: x.input ? x.cached / x.input : 0 }));
  const nDays = span || Math.min(90, Math.max(7, Math.ceil((now - first) / 864e5) + 1));
  const series = [];
  for (let i = nDays - 1; i >= 0; i--) { const d = dayKey(now - i * 864e5); series.push({ day: d, by: byDay[d] || {} }); }
  const heatDays = [];
  const start = new Date(now); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - start.getDay() - 7 * 23);
  for (let t = start.getTime(); t <= now; t += 864e5) heatDays.push({ day: dayKey(t), tok: heat[dayKey(t)] || 0 });
  return {
    sessions, messages, tokens, input, output, cached,
    cacheRate: input ? cached / input : null,
    activeDays: days.size,
    favorite: models[0] ? models[0].name : '',
    models, series, heat: heatDays, projects,
    accounts: config.agents.length,
  };
}

function registerIpc() {
  const h = (name, fn) => ipcMain.handle(name, async (_e, arg) => {
    try {
      return await fn(arg);
    } catch (e) {
      return { error: e.message || String(e) };
    }
  });

  h('state:get', () => ({
    config,
    providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, web: !!p.web, defaultCli: p.defaultCli, loginHint: p.loginHint, usageHint: p.usageHint, models: p.models || [], efforts: p.efforts || [], strengths: p.strengths || '' })),
    dataDir: dataDir(),
    agents: hub.agentStatus(),
    threads: hub.threadList(),
    terminal: hub.terminal,
    platform: process.platform,
    version: app.getVersion(),
    update: updateState,
    github: github.state.checkedAt ? githubState() : null,
  }));
  h('update:check', () => checkForUpdates(true));
  h('update:install', () => {
    if (updateState.state !== 'ready') return { error: 'No update is ready yet.' };
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return { ok: true };
  });

  // ---- threads / chat ----
  h('thread:get', (id) => hub.thread(id));
  h('thread:expo', ({ id } = {}) => { hub.setExpo(id, ''); return true; }); // Hide: links only come from terminals
  h('thread:new', (opts) => {
    const t = hub.newThread(opts || {});
    send('push:threads', hub.threadList());
    return t;
  });
  h('thread:update', ({ id, patch }) => {
    const t = hub.updateThread(id, patch);
    send('push:threads', hub.threadList());
    return t;
  });
  h('thread:duplicate', (id) => {
    const t = hub.duplicateThread(id);
    send('push:threads', hub.threadList());
    return t;
  });
  h('thread:delete', (id) => {
    hub.deleteThread(id);
    send('push:threads', hub.threadList());
    return { ok: true };
  });
  h('chat:send', (arg) => hub.send(arg));
  h('team:send', (arg) => hub.team.start(arg));
  h('team:stop', (threadId) => ({ ok: hub.team.stop(threadId) }));
  h('team:running', () => [...hub.team.runs.keys()]);
  // ---- remote control from a phone ----
  h('remote:status', () => remote.status());
  h('remote:start', () => remote.start());
  h('remote:stop', () => remote.stop());
  h('remote:rotate', () => remote.rotate());
  h('remote:relay', (arg) => remote.setRelay(arg || {}));
  h('remote:paircode', () => remote.pairCode());
  h('remote:cloudkey', () => ({ key: remote.cloudKey() }));
  h('colab:status', () => colabStatus());
  h('colab:send', () => colabSend());
  h('colab:claude', (id) => colabClaude(id));
  h('colab:stopWatch', () => { stopColabWatch(); return colabStatus(); });
  h('colab:forget', () => colabForget());
  // One account's login for a Colab secret. Codex: the account's auth.json goes to the clipboard.
  // Claude: a console opens with that account signed in and runs claude setup-token.
  h('colab:login', (id) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a) throw new Error('That account is gone.');
    if (a.provider === 'codex') {
      const home = a.useDefaultLogin ? (process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) : path.join(dataDir(), 'profiles', a.id);
      let text = '';
      try { text = fs.readFileSync(path.join(home, 'auth.json'), 'utf8'); } catch {}
      if (!/"(tokens|OPENAI_API_KEY)"/.test(text)) return { error: `${a.name} has no Codex sign-in saved in a file. Sign it in from Accounts first.` };
      clipboard.writeText(text);
      return { copied: true };
    }
    if (a.provider === 'claude') return openConsole(a, 'claude setup-token', 'Copy the token it prints, then paste it into the Colab secret.');
    return { error: 'This account uses GEMINI_API_KEY in Colab.' };
  });
  h('remote:port', (port) => remote.setPort(port));
  h('remote:tunnel', (on) => (on ? remote.startTunnel() : (remote.stopTunnel(), remote.onChange(), remote.status())));
  // QR code as an SVG path, drawn by the window.
  h('remote:qr', (text) => {
    const q = qrcode(0, 'M');
    q.addData(String(text).slice(0, 600));
    q.make();
    const n = q.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { n, d };
  });
  h('attach:pick', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: 'Attach files' });
    return r.canceled ? [] : r.filePaths;
  });
  h('attach:saveImage', ({ data, ext }) => {
    const dir = path.join(dataDir(), 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `pasted-${Date.now()}.${/^(png|jpe?g|gif|webp)$/.test(ext) ? ext : 'png'}`);
    fs.writeFileSync(f, Buffer.from(String(data).replace(/^data:[^,]+,/, ''), 'base64'));
    return { path: f };
  });
  h('usage:refresh', (id) => refreshPlans(id ? [id] : null, true));
  h('abilities:scan', ({ id, workspace }) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a) return { items: [] };
    const profileDir = path.join(dataDir(), 'profiles', a.id);
    fs.mkdirSync(profileDir, { recursive: true });
    syncShared(a, profileDir);
    return scan(a, profileDir, workspace || config.defaultWorkspace);
  });
  // { id, threadId } stops that account in one chat; a plain id stops it everywhere.
  h('agent:stop', (arg) => (arg && typeof arg === 'object' ? hub.stop(arg.id, arg.threadId) : hub.stop(arg), { ok: true }));

  // ---- web chats (Gemini app, ChatGPT app) ----
  const webAgent = (id) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a || !getProvider(a.provider).web) throw new Error('That is not a web chat account.');
    return a;
  };
  h('web:signIn', async (id) => {
    const r = await web.signIn(webAgent(id));
    hub.pushStatus();
    return r;
  });
  h('web:openExternal', ({ id, url }) => web.openExternal(webAgent(id), url));
  h('web:signOut', (id) => web.signOut(webAgent(id)));

  // ---- models ----
  const modelCache = {};
  h('models:list', async (id) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a) return { models: [] };
    const p = getProvider(a.provider);
    if (a.provider !== 'antigravity') {
      const cat = efforts.catalog(a, path.join(dataDir(), 'profiles', a.id));
      return cat.models.length ? { models: cat.models.map((m) => m.id), info: Object.fromEntries(cat.models.map((m) => [m.id, m])), efforts: cat.efforts, live: cat.live } : { models: p.models || [], efforts: p.efforts || [] };
    }
    const c = modelCache[id];
    if (c && Date.now() - c.t < 10 * 60e3) return c.r;
    const profileDir = path.join(dataDir(), 'profiles', a.id);
    fs.mkdirSync(profileDir, { recursive: true });
    let list = [];
    try { list = await agyModels({ cli: resolveCli(p, a), env: { ...process.env, ...p.profileEnv(a, profileDir) } }); } catch {}
    const models = list.length ? list : p.models;
    const r = { models, live: !!list.length, pools: Object.fromEntries(models.map((m) => [m, poolOf(m) || 'gemini'])) };
    modelCache[id] = { t: Date.now(), r };
    return r;
  });
  h('agent:stopAll', () => (hub.stopAll(), { ok: true }));

  // ---- accounts ----
  h('agent:save', (a) => {
    const clean = {
      id: a.id || uid('a_'),
      name: (a.name || '').trim() || 'Agent',
      provider: PROVIDERS[a.provider] ? a.provider : 'custom',
      accountLabel: (a.accountLabel || '').trim(),
      cliPath: (a.cliPath || '').trim(),
      model: (a.model || '').trim(),
      approval: ['safe', 'auto_edit', 'full'].includes(a.approval) ? a.approval : 'auto_edit',
      useDefaultLogin: !!a.useDefaultLogin,
      shareSetup: a.shareSetup !== false,
      plainOutput: !!a.plainOutput,
      extraArgs: (a.extraArgs || '').trim(),
      limits: { tokens5h: +((a.limits || {}).tokens5h) || 0, tokensWeek: +((a.limits || {}).tokensWeek) || 0 },
      dailyPrompts: Math.max(0, Math.round(+a.dailyPrompts || 0)),
      color: a.color || COLORS[config.agents.length % COLORS.length],
    };
    const i = config.agents.findIndex((x) => x.id === clean.id);
    if (i >= 0) config.agents[i] = clean;
    else config.agents.push(clean);
    saveConfig();
    hub.pushStatus();
    setTimeout(() => refreshPlans([clean.id]), 500);
    return clean;
  });
  h('agent:delete', (id) => {
    hub.stop(id);
    web.forget(id);
    config.agents = config.agents.filter((a) => a.id !== id);
    saveConfig();
    hub.pushStatus();
    return { ok: true };
  });
  h('agent:login', (id) => {
    const a = config.agents.find((x) => x.id === id);
    const p = getProvider(a.provider);
    if (p.web) { web.signIn(a).then(() => hub.pushStatus()); return { web: true }; }
    if (!p.loginCommand) return { error: 'This provider has no sign-in step.' };
    const profileDir = path.join(dataDir(), 'profiles', a.id);
    fs.mkdirSync(profileDir, { recursive: true });
    syncShared(a, profileDir);
    // Pick up the new sign-in's plan limits a little later.
    for (const ms of [45000, 120000]) setTimeout(() => refreshPlans([a.id]), ms);
    return openConsole(a, p.loginCommand, p.loginHint);
  });
  h('agent:usageConsole', (id) => {
    const a = config.agents.find((x) => x.id === id);
    const p = getProvider(a.provider);
    if (!p.usageCommand) return { error: 'No usage command for this provider.' };
    return openConsole(a, p.usageCommand, p.usageHint);
  });
  h('agent:check', (id) => new Promise((resolve) => {
    const a = config.agents.find((x) => x.id === id);
    const p = getProvider(a.provider);
    if (p.web) return web.check(a).then(resolve, (e) => resolve({ ok: false, text: e.message }));
    const cli = resolveCli(p, a);
    const profileDir = path.join(dataDir(), 'profiles', a.id);
    fs.mkdirSync(profileDir, { recursive: true });
    const env = { ...process.env, ...p.profileEnv(a, profileDir) };
    execFile(IS_WIN ? quoteCmd(cli) : cli, ['--version'], { env, shell: IS_WIN, timeout: 20000, windowsHide: true }, (err, out, errOut) => {
      if (err) resolve({ ok: false, text: err.code === 'ENOENT' || /not recognized|cannot find the (path|file)/i.test(errOut) ? `"${cli}" not found on PATH.` : (errOut || err.message).slice(0, 400) });
      else resolve({ ok: true, text: (out || errOut).trim().slice(0, 200) });
    });
  }));
  h('agent:clearLimit', (id) => (usage.clearLimit(id), hub.pushStatus(), { ok: true }));

  // ---- brain ----
  h('brain:read', (name) => ({ name, text: brain.read(brain.safeName(name)) }));
  h('brain:write', ({ name, text }) => (brain.write(name, text), send('push:brain'), { ok: true }));
  h('brain:list', () => brain.list());
  h('brain:graph', () => brain.graph(config.agents.map((a) => a.name)));
  h('brain:newNote', (title) => {
    const clean = String(title || '').replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return { error: 'Give the note a name.' };
    const name = `pages/${clean}.md`;
    if (!fs.existsSync(path.join(brain.dir, name))) brain.write(name, `# ${clean}\n\nRelated: [[project]]\n\n`);
    send('push:brain');
    return { name };
  });
  h('brain:addTask', (text) => {
    const id = brain.addTask(String(text || '').trim(), 'You');
    send('push:brain');
    return { id };
  });
  h('brain:summary', () => ({
    dir: brain.dir,
    tasks: brain.read('tasks.md').split('\n').filter((l) => /^- \[[ x]\]/.test(l)),
    decisions: brain.lastLines('decisions.md', 60),
    notes: brain.lastLines('notes.md', 60),
    activity: brain.recentActivity(120),
  }));
  h('brain:toggleTask', (ref) => (brain.completeTask(ref, 'You'), send('push:brain'), { ok: true }));
  h('brain:openFolder', () => shell.openPath(brain.dir));
  h('brain:chooseFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Pick brain folder (an Obsidian vault works)' });
    if (r.canceled || !r.filePaths[0]) return { canceled: true };
    config.brainDir = r.filePaths[0];
    brain.setDir(config.brainDir);
    saveConfig();
    send('push:brain');
    return { dir: config.brainDir };
  });

  // ---- misc ----
  h('config:set', (patch) => {
    if (patch.defaultWorkspace) config.defaultWorkspace = patch.defaultWorkspace;
    if (patch.settings && typeof patch.settings === 'object') {
      for (const [k, v] of Object.entries(patch.settings)) if (SETTING_RULES[k] && SETTING_RULES[k](v)) config.settings[k] = v;
      planTimer();
      if ('githubForAgents' in patch.settings) refreshGithub().catch(() => {});
      if (patch.settings.autoUpdate === true) checkForUpdates();
    }
    if (patch.theme && THEMES[patch.theme]) {
      config.theme = patch.theme;
      const th = themeOf();
      if (win && !win.isDestroyed()) {
        win.setBackgroundColor(th.bg);
        if (IS_WIN && win.setTitleBarOverlay) win.setTitleBarOverlay({ color: th.bg, symbolColor: th.symbol });
      }
    }
    saveConfig();
    return config;
  });
  h('dialog:pickFolder', async (title) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: title || 'Pick folder' });
    return r.canceled ? null : r.filePaths[0];
  });
  h('shell:openPath', (p) => shell.openPath(p));
  h('shell:showItem', (p) => { if (typeof p === 'string' && fs.existsSync(p)) shell.showItemInFolder(p); return true; });
  // Terminals the user opens inside a chat.
  h('term:run', (o) => shells.run(o || {}));
  h('term:kill', (id) => shells.kill(id));
  h('term:close', (id) => shells.close(id));
  // A file an agent made, for showing in the chat: pictures come back as data URLs (the page
  // cannot load file:// pictures), anything else as its size so it can show as a file card.
  h('file:preview', ({ path: p, cwd } = {}) => {
    if (typeof p !== 'string' || !p) return { error: 'No file.' };
    const full = path.resolve(typeof cwd === 'string' && cwd ? cwd : os.homedir(), p);
    let st;
    try { st = fs.statSync(full); } catch { return { missing: true, path: full }; }
    if (!st.isFile()) return { missing: true, path: full };
    const ext = path.extname(full).slice(1).toLowerCase();
    const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' };
    const out = { path: full, size: st.size, ext };
    if (MIME[ext] && st.size <= 6 * 1024 * 1024) out.url = `data:${MIME[ext]};base64,${fs.readFileSync(full).toString('base64')}`;
    return out;
  });
  h('clip:write', (text) => { clipboard.writeText(String(text || '').slice(0, 2e6)); return true; });
  h('shell:openExternal', (url) => (/^https:\/\/(github\.com|cli\.github\.com|developers\.cloudflare\.com|colab\.research\.google\.com)\//.test(url) ? shell.openExternal(url) : { error: 'Only GitHub links open from here.' }));
  h('stats:get', (opts) => stats(opts || {}));
  h('sys:info', () => ({ host: os.hostname(), user: (() => { try { return os.userInfo().username; } catch { return ''; } })(), platform: process.platform }));

  // ---- GitHub ----
  h('github:status', (force) => refreshGithub(!!force));
  h('github:login', () => {
    for (const ms of [20000, 45000, 90000, 150000]) setTimeout(() => refreshGithub(true).catch(() => {}), ms);
    return openTerminal('GitHub', `${quoteCmd(github.gh)} auth login --web --hostname github.com --git-protocol https`, 'Press Enter, then finish GitHub sign-in in the browser. Close this window when it says Logged in.');
  });
  h('github:logout', async () => { await github.logout(); return refreshGithub(true); });
  h('github:setupGit', () => github.setupGit());
  h('github:repos', () => github.repos(100));
  h('github:clone', async ({ name }) => {
    const r = await github.clone(String(name || '').trim(), config.defaultWorkspace);
    return r;
  });
  // Straight-to-GitHub actions for a working folder.
  const repo = (a) => new Repo(github.gh, String((a && a.cwd) || ''));
  h('gh:changes', (a) => repo(a).changes());
  h('gh:commitPush', (a) => repo(a).commitPush(a));
  h('gh:pull', (a) => repo(a).pull());
  h('gh:publish', (a) => repo(a).publish({ name: String(a.name || ''), isPrivate: a.isPrivate !== false }));
  h('gh:prs', (a) => repo(a).prs());
  h('gh:prCreate', (a) => repo(a).prCreate(a));
  h('gh:prMerge', (a) => repo(a).prMerge(a));
  h('gh:issues', (a) => repo(a).issues());
  h('gh:issueCreate', (a) => repo(a).issueCreate(a));
  h('gh:releases', (a) => repo(a).releases());
  h('gh:releaseCreate', (a) => repo(a).releaseCreate(a));
  h('gh:workflows', (a) => repo(a).workflows());
  h('gh:workflowRun', (a) => repo(a).workflowRun(a));
  h('gh:runAct', (a) => repo(a).runAct(a));
  h('gh:runLog', (a) => repo(a).runLog(a));
  h('gh:folders', () => [...new Set([config.defaultWorkspace, ...hub.threads.map((t) => t.workspace)].filter((w) => w && fs.existsSync(w)))].slice(0, 30));
  h('git:info', (cwd) => gitInfo(cwd));
  h('git:checkout', ({ cwd, branch, create }) => gitCheckout(cwd, String(branch || '').trim(), !!create));
  h('git:init', (cwd) => gitInit(cwd));
}

// ---- auto update from GitHub Releases ----
// A new release is made when a version tag (v1.2.3) is pushed. The installed app finds it,
// downloads it in the background, and installs it on restart.
let autoUpdater = null;
let updateState = { state: 'idle' };
function setUpdate(s) {
  updateState = s;
  send('push:update', s);
}
function setupUpdates() {
  if (!app.isPackaged) return;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return;
  }
  autoUpdater.autoDownload = true;
  if (!config.settings.autoUpdate) autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => updateState.state !== 'ready' && setUpdate({ state: 'checking' }));
  autoUpdater.on('update-available', (i) => setUpdate({ state: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => setUpdate({ ...updateState, state: 'downloading', percent: p.percent }));
  autoUpdater.on('update-downloaded', (i) => setUpdate({ state: 'ready', version: i.version }));
  autoUpdater.on('update-not-available', () => setUpdate({ state: 'current' }));
  autoUpdater.on('error', (e) => updateState.state !== 'ready' && setUpdate({ state: 'error', message: updateError(e) }));
  if (config.settings.autoUpdate) checkForUpdates();
  setInterval(() => config.settings.autoUpdate && checkForUpdates(), 30 * 60 * 1000);
}
function updateError(e) {
  const m = String((e && e.message) || e);
  if (/\b(404|401|403)\b|not found|authentication token/i.test(m))
    return 'GitHub did not let the app see the releases. The repository is private: make it public so updates can download.';
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|net::/i.test(m)) return 'No connection to GitHub. Check your internet and try again.';
  return m.split('\n')[0].slice(0, 200);
}
async function checkForUpdates(manual) {
  if (!autoUpdater) return { dev: true };
  autoUpdater.autoDownload = !!(manual || config.settings.autoUpdate);
  if (updateState.state === 'ready' || updateState.state === 'downloading') return { ok: true };
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (e) {
    return manual ? { error: 'Could not check for updates. ' + updateError(e) } : { ok: false };
  }
}

// ---- real plan limits ----
const planBusy = new Set();
async function refreshPlans(ids, wait) {
  const list = config.agents.filter((a) => !ids || ids.includes(a.id));
  const jobs = list.map(async (a) => {
    if (planBusy.has(a.id)) return;
    planBusy.add(a.id);
    try {
      const p = getProvider(a.provider);
      const profileDir = path.join(dataDir(), 'profiles', a.id);
      fs.mkdirSync(profileDir, { recursive: true });
      const env = { ...process.env, ...p.profileEnv(a, profileDir) };
      const r = await fetchPlan(a, { profileDir, cli: resolveCli(p, a), env });
      if (r) usage.setPlan(a.id, r);
    } finally {
      planBusy.delete(a.id);
    }
  });
  const all = Promise.all(jobs).then(() => hub.pushStatus());
  if (wait) await all;
  return { ok: true };
}

app.whenReady().then(() => {
  loadConfig();
  brain = new Brain(config.brainDir);
  usage = new Usage(path.join(dataDir(), 'usage.json'));
  github = new GitHub();
  hub = new Hub({ dataDir: dataDir(), brain, usage, getConfig: () => config, githubEnv });
  hub.on('agents', (s) => send('push:agents', s));
  hub.on('msg', (m) => send('push:msg', m));
  hub.on('thread', () => send('push:threads', hub.threadList()));
  hub.on('terminal', (e) => send('push:terminal', e));
  hub.on('expo', (e) => send('push:expo', e));
  hub.on('brain', () => send('push:brain'));
  // Each run uses quota, so read the real numbers again shortly after it ends.
  const after = {};
  hub.on('finished', (id) => { clearTimeout(after[id]); after[id] = setTimeout(() => refreshPlans([id]), 4000); });
  remote = new Remote({
    hub, getConfig: () => config, saveConfig, onChange: () => send('push:remote', remote.status()),
    photoDir: path.join(dataDir(), 'attachments'),
    onVaultAt: (at) => { colabKeepFresh(at).catch(() => {}); send('push:colab', colabStatus()); },
    // The phone's Start button: runs a command an AI suggested in a new terminal of that chat.
    runCommand: (thread, command) => {
      const id = `${thread.id}-p${Date.now().toString(36)}`;
      const cwd = hub.wsPath(thread.workspace);
      const r = shells.run({ id, cwd, command, threadId: thread.id });
      if (r && !r.error) send('push:termNew', { id, threadId: thread.id, cwd: r.cwd || cwd, command });
      return r;
    },
  });
  registerIpc();
  createWindow();
  if (config.remote && config.remote.on) remote.start().catch(() => {});
  web = new WebApps({
    getWin: () => win,
    onPrompt: (id) => { const a = config.agents.find((x) => x.id === id); if (a) { usage.notePrompt(a); hub.pushStatus(); } },
    onSignedIn: (id) => { send('push:web', { id, signedIn: true }); hub.pushStatus(); },
    onRejected: (id) => send('push:web', { id, rejected: true }),
  });
  hub.web = web;
  // Open the web chats in the background, so the first message is quick and sign-in state shows.
  setTimeout(() => {
    for (const a of config.agents.filter((x) => getProvider(x.provider).web)) web.look(a, 20000).then(() => hub.pushStatus(), () => {});
  }, 4000);
  win.webContents.once('did-finish-load', setupUpdates);
  // Usage windows roll over time, so refresh the numbers now and then.
  setInterval(() => hub.pushStatus(), 30000);
  setTimeout(() => refreshPlans(), 1500);
  planTimer();
  // GitHub sign-in can change outside the app, and gh tokens can rotate.
  setTimeout(() => refreshGithub(true).catch(() => {}), 2500);
  setInterval(() => refreshGithub(true).catch(() => {}), 10 * 60 * 1000);
});

let planIv = null;
function planTimer() {
  clearInterval(planIv);
  planIv = setInterval(() => refreshPlans(), (config.settings.refreshMin || 5) * 60 * 1000);
}

app.on('before-quit', () => { shells.stopAll(); if (hub) hub.stopAll(); if (remote) remote.stop(true); });
app.on('window-all-closed', () => app.quit());
