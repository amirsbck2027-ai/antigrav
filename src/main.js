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

const COLORS = ['#7aa2ff', '#ff9e64', '#9ece6a', '#bb9af7', '#f7768e', '#2ac3de', '#e0af68', '#73daca'];

let win;
let config;
let brain;
let usage;
let hub;
const dataDir = () => app.getPath('userData');
const configFile = () => path.join(dataDir(), 'config.json');

function loadConfig() {
  config = readJson(configFile(), null) || {
    agents: [],
    brainDir: path.join(dataDir(), 'brain'),
    defaultWorkspace: path.join(os.homedir(), 'HivemindProjects'),
  };
  config.agents = config.agents || [];
  fs.mkdirSync(config.defaultWorkspace, { recursive: true });
}

function saveConfig() {
  writeJson(configFile(), config);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#0b0d12',
    title: 'Hivemind',
    titleBarStyle: 'hidden',
    titleBarOverlay: IS_WIN ? { color: '#0b0d12', symbolColor: '#c9cfdb', height: 38 } : undefined,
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
function openConsole(agent, command, hint) {
  const provider = getProvider(agent.provider);
  const profileDir = path.join(dataDir(), 'profiles', agent.id);
  fs.mkdirSync(profileDir, { recursive: true });
  const extraEnv = provider.profileEnv(agent, profileDir);
  const env = { ...process.env, ...extraEnv };
  const cli = agent.cliPath || provider.defaultCli;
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
    providers: Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label, defaultCli: p.defaultCli, loginHint: p.loginHint, usageHint: p.usageHint })),
    agents: hub.agentStatus(),
    threads: hub.threadList(),
    terminal: hub.terminal,
    platform: process.platform,
  }));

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
  h('thread:delete', (id) => {
    hub.deleteThread(id);
    send('push:threads', hub.threadList());
    return { ok: true };
  });
  h('chat:send', (arg) => hub.send(arg));
  h('agent:stop', (id) => (hub.stop(id), { ok: true }));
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
      plainOutput: !!a.plainOutput,
      extraArgs: (a.extraArgs || '').trim(),
      limits: { tokens5h: +((a.limits || {}).tokens5h) || 0, tokensWeek: +((a.limits || {}).tokensWeek) || 0 },
      color: a.color || COLORS[config.agents.length % COLORS.length],
    };
    const i = config.agents.findIndex((x) => x.id === clean.id);
    if (i >= 0) config.agents[i] = clean;
    else config.agents.push(clean);
    saveConfig();
    hub.pushStatus();
    return clean;
  });
  h('agent:delete', (id) => {
    hub.stop(id);
    config.agents = config.agents.filter((a) => a.id !== id);
    saveConfig();
    hub.pushStatus();
    return { ok: true };
  });
  h('agent:login', (id) => {
    const a = config.agents.find((x) => x.id === id);
    const p = getProvider(a.provider);
    if (!p.loginCommand) return { error: 'This provider has no sign-in step.' };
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
    const cli = a.cliPath || p.defaultCli;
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
  h('brain:read', (name) => ({ name, text: brain.read(name) }));
  h('brain:write', ({ name, text }) => (brain.write(name, text), send('push:brain'), { ok: true }));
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
    saveConfig();
    return config;
  });
  h('dialog:pickFolder', async (title) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: title || 'Pick folder' });
    return r.canceled ? null : r.filePaths[0];
  });
  h('shell:openPath', (p) => shell.openPath(p));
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
  registerIpc();
  createWindow();
  // Usage windows roll over time, so refresh the numbers now and then.
  setInterval(() => hub.pushStatus(), 30000);
});

app.on('before-quit', () => hub && hub.stopAll());
app.on('window-all-closed', () => app.quit());
