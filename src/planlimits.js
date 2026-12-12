// Reads the real plan limits for each subscription, the same numbers the official apps show.
//  - Claude Code: the account's 5-hour and weekly usage from Anthropic (what /usage shows).
//  - Codex: the account's 5-hour and weekly usage from ChatGPT (what /status shows),
//    or the last numbers Codex wrote to its own session logs.
//  - Antigravity: the output of `agy usage --json`.
// Tokens are read from the account's own sign-in folder and only sent to that provider.
// These endpoints are not public APIs, so every parser is defensive.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const CLAUDE_URL = process.env.HIVEMIND_CLAUDE_USAGE_URL || 'https://api.anthropic.com/api/oauth/usage';
const CODEX_URL = process.env.HIVEMIND_CODEX_USAGE_URL || 'https://chatgpt.com/backend-api/wham/usage';

function readJsonFile(f) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

// Accepts ISO strings, epoch seconds or epoch milliseconds.
function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  if (/^\d+(\.\d+)?$/.test(String(v))) return toMs(+v);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

const pct = (n) => Math.max(0, Math.min(100, Math.round(n * 10) / 10));

async function getJson(url, headers, timeout = 10000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    const text = await r.text();
    if (!r.ok) {
      const e = new Error(`HTTP ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------- Claude Code ----------------
function claudeDir(agent, profileDir) {
  if (agent.useDefaultLogin) return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return profileDir;
}

function parseClaude(j) {
  const names = { five_hour: ['5h', '5-hour limit'], seven_day: ['week', 'Weekly limit'], seven_day_opus: ['week-opus', 'Weekly · Opus'], seven_day_sonnet: ['week-sonnet', 'Weekly · Sonnet'] };
  const windows = [];
  for (const [k, [id, label]] of Object.entries(names)) {
    const w = j && j[k];
    if (!w || w.utilization == null) continue;
    const u = +w.utilization;
    windows.push({ id, label, used: pct(u <= 1 && !Number.isInteger(u) ? u * 100 : u), resetsAt: toMs(w.resets_at) });
  }
  const ex = j && j.extra_usage;
  const extra = ex && ex.is_enabled && ex.monthly_limit
    ? `Extra usage: ${Math.round(ex.used_credits || 0)} of ${Math.round(ex.monthly_limit)} credits`
    : '';
  return { windows, note: extra };
}

async function claudeUsage(agent, profileDir) {
  const dir = claudeDir(agent, profileDir);
  const cred = readJsonFile(path.join(dir, '.credentials.json')) || readJsonFile(path.join(dir, 'credentials.json'));
  const oauth = cred && cred.claudeAiOauth;
  if (!oauth || !oauth.accessToken) {
    return { error: process.platform === 'darwin' ? 'Claude keeps the sign-in in the macOS keychain, so the plan limit cannot be read here.' : 'Not signed in yet.' };
  }
  if (oauth.expiresAt && toMs(oauth.expiresAt) < Date.now()) {
    return { error: 'Sign-in token expired. It refreshes the next time this account runs.', plan: oauth.subscriptionType };
  }
  const j = await getJson(CLAUDE_URL, {
    Authorization: `Bearer ${oauth.accessToken}`,
    'anthropic-beta': 'oauth-2025-04-20',
    Accept: 'application/json',
    'User-Agent': 'claude-code/2.0.0',
  });
  return { plan: oauth.subscriptionType || '', ...parseClaude(j) };
}

// ---------------- Codex ----------------
function codexDir(agent, profileDir) {
  if (agent.useDefaultLogin) return process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return profileDir;
}

function codexWindow(w, fallbackId) {
  if (!w) return null;
  const used = w.used_percent ?? w.usedPercent;
  if (used == null) return null;
  const secs = w.limit_window_seconds ?? w.limitWindowSeconds ?? (w.window_minutes != null ? w.window_minutes * 60 : w.window_duration_mins != null ? w.window_duration_mins * 60 : null);
  let resetsAt = toMs(w.reset_at ?? w.resetAt ?? w.resets_at ?? w.resetsAt);
  const after = w.reset_after_seconds ?? w.resets_in_seconds;
  if (!resetsAt && after != null) resetsAt = Date.now() + after * 1000;
  let id = fallbackId;
  let label = fallbackId === '5h' ? '5-hour limit' : 'Weekly limit';
  if (secs) {
    const mins = Math.ceil(secs / 60);
    if (mins <= 360) { id = '5h'; label = '5-hour limit'; } else if (mins >= 7 * 1440 - 60) { id = 'week'; label = 'Weekly limit'; } else { id = `${mins}m`; label = `${Math.round(mins / 60)}-hour limit`; }
  }
  return { id, label, used: pct(+used), resetsAt };
}

function parseCodex(j) {
  const rl = (j && (j.rate_limit || j.rateLimit || j.rate_limits || j.rateLimits)) || {};
  const windows = [
    codexWindow(rl.primary_window || rl.primaryWindow || rl.primary, '5h'),
    codexWindow(rl.secondary_window || rl.secondaryWindow || rl.secondary, 'week'),
  ].filter(Boolean);
  windows.sort((a, b) => (a.id === '5h' ? -1 : b.id === '5h' ? 1 : 0));
  const credits = j && j.credits;
  const note = credits && credits.has_credits && credits.balance != null ? `Credits: ${credits.balance}` : '';
  return { windows, note, plan: (j && (j.plan_type || j.planType)) || '' };
}

// Newest rollout logs first; Codex writes the plan limits it was given after each turn.
function codexFromLogs(dir) {
  const root = path.join(dir, 'sessions');
  const files = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? 1 : -1));
    for (const e of ents) {
      if (files.length >= 4) return;
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) files.push(p);
    }
  };
  walk(root, 0);
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const f of files) {
    const st = fs.statSync(f);
    const fd = fs.openSync(f, 'r');
    const len = Math.min(st.size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n').filter((l) => l.includes('rate_limits'));
    for (let i = lines.length - 1; i >= 0; i--) {
      let o;
      try { o = JSON.parse(lines[i]); } catch { continue; }
      const p = o.payload || o.msg || o;
      const rl = p.rate_limits || (p.info && p.info.rate_limits);
      if (!rl) continue;
      const r = parseCodex({ rate_limits: rl });
      if (r.windows.length) return { ...r, note: 'From the last Codex run', at: st.mtimeMs };
    }
  }
  return null;
}

async function codexUsage(agent, profileDir) {
  const dir = codexDir(agent, profileDir);
  const auth = readJsonFile(path.join(dir, 'auth.json'));
  const tok = auth && auth.tokens;
  let apiErr = null;
  if (tok && tok.access_token) {
    const headers = { Authorization: `Bearer ${tok.access_token}`, 'User-Agent': 'codex-cli', 'OAI-Product-Sku': 'codex', Accept: 'application/json' };
    if (tok.account_id) headers['ChatGPT-Account-Id'] = tok.account_id;
    try {
      const r = parseCodex(await getJson(CODEX_URL, headers));
      if (r.windows.length) return r;
    } catch (e) {
      apiErr = e;
    }
  }
  const logs = codexFromLogs(dir);
  if (logs) return logs;
  if (!auth) return { error: 'Not signed in yet.' };
  if (!tok) return { error: 'Signed in with an API key. Plan limits only exist for ChatGPT sign-in.' };
  if (apiErr && (apiErr.status === 401 || apiErr.status === 403)) return { error: 'Sign-in expired. It refreshes the next time this account runs.' };
  return { error: 'No limit data yet. It shows after the first run.' };
}

// ---------------- Antigravity ----------------
// Antigravity has two quota pools: Gemini models, and Claude + GPT models. Each has a 5-hour and a weekly limit.
function poolOf(label) {
  const l = String(label || '').toLowerCase();
  if (/claude|sonnet|opus|haiku|gpt|oss|openai|anthropic/.test(l)) return 'other';
  if (/gemini|flash|\bpro\b|google/.test(l)) return 'gemini';
  return '';
}
const POOL_NAME = { gemini: 'Gemini models', other: 'Claude & GPT models' };
function tagPools(r) {
  for (const w of r.windows || []) w.pool = poolOf(w.label);
  return r;
}
// The model a run uses decides which pool it spends.
function poolForModel(model) {
  return poolOf(model) || 'gemini';
}

const LABEL_KEYS = ['displayName', 'display_name', 'name', 'label', 'title', 'model', 'modelGroup', 'model_group', 'group', 'limit', 'limitName', 'limit_name', 'window', 'quota', 'id'];

// Walks any JSON and keeps objects that hold a percentage, naming them after their labels.
function parseAgy(j) {
  const windows = [];
  const seen = new Set();
  const walk = (o, trail) => {
    if (!o || typeof o !== 'object' || windows.length > 24) return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, trail)); return; }
    const label = LABEL_KEYS.map((k) => o[k]).find((v) => typeof v === 'string' && v.trim());
    let used = null;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v !== 'number' && !(typeof v === 'string' && /^\d+(\.\d+)?%?$/.test(v))) continue;
      const n = parseFloat(v);
      const frac = /fraction|ratio/i.test(k) || (n > 0 && n < 1 && !Number.isInteger(n) && !/percent/i.test(k));
      const val = frac ? n * 100 : n;
      if (/used|utili[sz]ation|consumed/i.test(k)) { used = val; break; }
      if (/remaining|left|available|percentage|percent/i.test(k)) { used = 100 - val; break; }
    }
    const reset = Object.entries(o).find(([k]) => /reset/i.test(k));
    const name = [...trail, label].filter(Boolean).join(' · ');
    if (used != null && name && !seen.has(name)) {
      seen.add(name);
      let resetsAt = reset ? toMs(reset[1]) : null;
      if (reset && /in_?seconds|after/i.test(reset[0]) && typeof reset[1] === 'number') resetsAt = Date.now() + reset[1] * 1000;
      windows.push({ id: name.toLowerCase().replace(/\W+/g, '-'), label: name, used: pct(used), resetsAt });
    }
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === 'object') walk(v, label ? [...trail, label] : /^(quotas?|limits?|models?|groups?|usage|data|items|buckets)$/i.test(k) ? trail : [...trail, k]);
    }
  };
  walk(j, []);
  return { windows };
}

// Fallback for text output: "Gemini Pro   5-hour   62% left   resets in 2h".
function parseAgyText(text) {
  const windows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^(.*?)(\d+(?:\.\d+)?)\s*%\s*(left|remaining|used)?(.*)$/i.exec(line.trim());
    if (!m || !m[1].trim()) continue;
    const used = /left|remaining/i.test(m[3] || '') ? 100 - +m[2] : +m[2];
    const label = m[1].replace(/[│|:]+/g, ' ').replace(/\s+/g, ' ').trim();
    windows.push({ id: label.toLowerCase().replace(/\W+/g, '-'), label, used: pct(used), resetsAt: null, resetText: (m[4] || '').replace(/[│|]/g, ' ').trim() });
  }
  return { windows };
}

function runCli(cli, args, env, timeout = 25000) {
  return new Promise((resolve) => {
    const q = IS_WIN && /\s/.test(cli) && !/^".*"$/.test(cli) ? `"${cli}"` : cli;
    execFile(q, args, { env, shell: IS_WIN, timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, out, errOut) => {
      resolve({ err, out: String(out || ''), errOut: String(errOut || '') });
    });
  });
}

async function agyUsage(agent, { cli, env }) {
  const r = await runCli(cli, ['usage', '--json'], env);
  const out = r.out.trim();
  if (out) {
    try {
      const parsed = parseAgy(JSON.parse(out.slice(out.indexOf(out.trimStart()[0]))));
      if (parsed.windows.length) return tagPools(parsed);
    } catch {}
    const t = parseAgyText(out);
    if (t.windows.length) return tagPools(t);
  }
  const txt = await runCli(cli, ['usage'], env);
  const t = parseAgyText(txt.out);
  if (t.windows.length) return tagPools(t);
  const msg = (r.errOut || txt.errOut || r.out || (r.err && r.err.message) || '').trim().split('\n').slice(-1)[0];
  if (r.err && r.err.code === 'ENOENT') return { error: 'Antigravity CLI not found.' };
  if (/api key/i.test(msg)) return { error: 'Signed in with an API key. Check usage in Google AI Studio.' };
  return { error: msg ? msg.slice(0, 200) : 'No quota data from agy usage.' };
}

// `agy models` lists the models this account can use. Output shape is not documented,
// so read JSON if it comes, else one model per line.
function parseModelList(out) {
  const txt = String(out || '').trim();
  const names = [];
  const add = (v) => { v = String(v || '').trim(); if (v && v.length < 80 && !names.includes(v)) names.push(v); };
  try {
    const j = JSON.parse(txt);
    const walk = (o) => {
      if (typeof o === 'string') return add(o);
      if (Array.isArray(o)) return o.forEach(walk);
      if (o && typeof o === 'object') {
        const n = o.label || o.displayName || o.display_name || o.name || o.id || o.model;
        if (typeof n === 'string') add(n);
        else Object.values(o).forEach((v) => typeof v === 'object' && walk(v));
      }
    };
    walk(j);
    return names;
  } catch {}
  for (let l of txt.split(/\r?\n/)) {
    l = l.replace(/^[\s*•>\-–|│]+/, '').replace(/[│|]+\s*$/, '').replace(/\s+\((current|default|selected)\)\s*$/i, '').trim();
    if (!l || /^(available|models?|usage|name\b|-{3,}|={3,})/i.test(l) || /[:=]\s*$/.test(l)) continue;
    add(l.split(/\s{2,}|\t/)[0]);
  }
  return names.slice(0, 40);
}

async function agyModels({ cli, env }) {
  let r = await runCli(cli, ['models', '--json'], env, 20000);
  let list = r.err ? [] : parseModelList(r.out);
  if (!list.length) { r = await runCli(cli, ['models'], env, 20000); list = r.err ? [] : parseModelList(r.out); }
  return list;
}

// ---------------- entry ----------------
async function fetchPlan(agent, ctx) {
  try {
    let r;
    if (agent.provider === 'claude') r = await claudeUsage(agent, ctx.profileDir);
    else if (agent.provider === 'codex') r = await codexUsage(agent, ctx.profileDir);
    else if (agent.provider === 'antigravity') r = await agyUsage(agent, ctx);
    else return null;
    return { windows: [], note: '', plan: '', ...r, at: (r && r.at) || Date.now() };
  } catch (e) {
    const status = e.status;
    const error = status === 401 || status === 403
      ? 'Sign-in expired. It refreshes the next time this account runs.'
      : status === 429 ? 'The provider asked us to slow down. Trying again later.'
        : e.name === 'AbortError' ? 'The provider did not answer in time.' : `Could not read limits (${e.message}).`;
    return { windows: [], error, at: Date.now() };
  }
}

module.exports = { agyModels, parseModelList, poolOf, poolForModel, POOL_NAME, tagPools, runCli, fetchPlan, parseClaude, parseCodex, parseAgy, parseAgyText, codexFromLogs, toMs };
