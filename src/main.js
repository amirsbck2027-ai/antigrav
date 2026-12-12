const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { Brain } = require('./brain');
const { Usage } = require('./usage');
const { Hub, IS_WIN, quoteCmd } = require('./hub');
const { PROVIDERS, getProvider } = require('./providers');
const { readJson, writeJson, uid } = require('./store');
const { fetchPlan, agyModels, poolOf } = require('./planlimits');
const { WebApps } = require('./webapps');
const { scan, syncShared } = require('./abilities');

const COLORS = ['#d9875f', '#8ea3d4', '#8fb996', '#b79ad0', '#d48c8c', '#7fb5bf', '#cdb06e', '#a3ab8e'];

let win;
let config;
let brain;
let usage;
let hub;
let web;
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
};

function saveConfig() {
  writeJson(configFile(), config);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Window chrome colors per theme (must match renderer/styles.css).
const THEMES = {
  space: { bg: '#0d0e11', side: '#0d0e11', symbol: '#9aa0a8' },
  warm: { bg: '#1f1e1c', side: '#1f1e1c', symbol: '#a6a39a' },
};
const themeOf = () => THEMES[config.theme] || THEMES.space;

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
  const env = { ...process.env, ...extraEnv };
  const cli = resolveCli(provider, agent);
  const cmd = command.replace(/^\S+/, IS_WIN ? quoteCmd(cli) : cli);
  const safe = (s) => String(s).replace(/[^\w .,:/()-]/g, '');
  if (IS_WIN) {
    const line = `start "Hivemind - ${safe(agent.name)}" cmd /k "echo ${safe(hint)} & echo. & ${cmd}"`;
    spawn(line, { shell: true, env, detached: true, windowsHide: false }).unref();
    return { ok: true };
  }
  const envStr = Object.entries(extraEnv).map(([k, v]) => `${k}="${v}"`).join(' ');
  return { ok: false, manual: `${envStr} ${cmd}`.trim() };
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
  }));
  h('update:check', () => checkForUpdates(true));
  h('update:install', () => {
    if (updateState.state !== 'ready') return { error: 'No update is ready yet.' };
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return { ok: true };
  });

  // ---- threads / chat ----
  h('thread:get', (id) => hub.thread(id));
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
  h('agent:stop', (id) => (hub.stop(id), { ok: true }));

  // ---- web chats (Gemini app, ChatGPT app) ----
  const webAgent = (id) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a || !getProvider(a.provider).web) throw new Error('That is not a web chat account.');
    return a;
  };
  h('web:show', ({ id, bounds }) => web.show(webAgent(id), bounds));
  h('web:hide', () => (web.hide(), { ok: true }));
  h('web:nav', ({ id, action, url }) => web.nav(webAgent(id), action, url));
  h('web:paste', ({ id, text }) => web.paste(webAgent(id), String(text || '')));
  h('web:pasteBrain', (id) => {
    const a = webAgent(id);
    return web.paste(a, brain.context({ agent: a, others: hub.othersWorking(a.id) }) + '\n\n=== MY QUESTION ===\n');
  });
  h('web:saveReply', async (id) => {
    const a = webAgent(id);
    const r = await web.lastReply(a);
    if (!r.text) return { error: 'No reply on the page yet.' };
    const title = `${a.name} ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')}`;
    brain.write(`pages/${title}.md`, `# ${title}\n\nFrom [[${a.name}]] · ${r.url}\n\n${r.text}\n`);
    brain.log(a.name, `saved a web reply to [[${title}]]`);
    send('push:brain');
    return { name: `pages/${title}.md` };
  });
  h('web:signOut', (id) => web.signOut(webAgent(id)));

  // ---- models ----
  const modelCache = {};
  h('models:list', async (id) => {
    const a = config.agents.find((x) => x.id === id);
    if (!a) return { models: [] };
    const p = getProvider(a.provider);
    if (a.provider !== 'antigravity') return { models: p.models || [] };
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
    if (p.web) return { web: true };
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
    if (p.web) return resolve({ ok: true, text: `${p.label}: nothing to install. Sign in on the Web apps screen.` });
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
  hub = new Hub({ dataDir: dataDir(), brain, usage, getConfig: () => config });
  hub.on('agents', (s) => send('push:agents', s));
  hub.on('msg', (m) => send('push:msg', m));
  hub.on('thread', () => send('push:threads', hub.threadList()));
  hub.on('terminal', (e) => send('push:terminal', e));
  hub.on('brain', () => send('push:brain'));
  // Each run uses quota, so read the real numbers again shortly after it ends.
  const after = {};
  hub.on('finished', (id) => { clearTimeout(after[id]); after[id] = setTimeout(() => refreshPlans([id]), 4000); });
  registerIpc();
  createWindow();
  web = new WebApps({
    getWin: () => win,
    onPrompt: (id) => { const a = config.agents.find((x) => x.id === id); if (a) { usage.notePrompt(a); hub.pushStatus(); } },
  });
  web.onNav = (s) => send('push:web', s);
  hub.web = web;
  win.webContents.once('did-finish-load', setupUpdates);
  // Usage windows roll over time, so refresh the numbers now and then.
  setInterval(() => hub.pushStatus(), 30000);
  setTimeout(() => refreshPlans(), 1500);
  planTimer();
});

let planIv = null;
function planTimer() {
  clearInterval(planIv);
  planIv = setInterval(() => refreshPlans(), (config.settings.refreshMin || 5) * 60 * 1000);
}

app.on('before-quit', () => hub && hub.stopAll());
app.on('window-all-closed', () => app.quit());
