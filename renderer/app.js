/* global hive, md, esc, icon */
const S = {
  config: null, providers: [], agents: [], threads: [], terminal: [], platform: '', version: '', update: { state: 'idle' },
  view: 'overview', threadId: null, thread: null, pick: null, termFilter: '', brainTab: 'graph', note: null, noteEdit: false, gq: '',
  gopt: { agents: true, activity: false, ghosts: true }, brainGraph: null,
  shown: '', tabX: null,
  teamMode: {}, teamSel: {}, attach: [], modelSel: {}, modeSel: {}, caps: {}, modalClose: null, sys: {}, github: null,
};
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const main = () => $('#main');
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.documentElement.dataset.theme = localStorage.getItem('theme') || 'prism';

// ---------- helpers ----------
const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));
const ago = (t) => {
  if (!t) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};
const clock = (t) => new Date(t).toTimeString().slice(0, 5);
const agentById = (id) => S.agents.find((a) => a.id === id);
const cfgAgent = (id) => S.config.agents.find((a) => a.id === id);
const provLabel = (id) => (S.providers.find((p) => p.id === id) || {}).label || id;
const colorOf = (id) => (agentById(id) || {}).color || 'var(--faint)';
const isWeb = (a) => !!a && /-web$/.test(a.provider || '');
const setting = (k) => ((S.config && S.config.settings) || {})[k];
// Antigravity spends one of two pools depending on the model.
const poolOf = (label) => { const l = String(label || '').toLowerCase(); return /claude|sonnet|opus|haiku|gpt|oss|openai|anthropic/.test(l) ? 'other' : /gemini|flash|\bpro\b|google/.test(l) ? 'gemini' : ''; };
const POOL_NAME = { gemini: 'Gemini', other: 'Claude & GPT' };
const STATE_LABEL = { idle: 'Ready', working: 'Working', error: 'Error', limited: 'At limit' };
const IS_MAC = /mac/i.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl';

function initials(name) {
  const w = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/)[0] || '?';
  return w.charAt(0).toUpperCase();
}
function provOf(a) {
  if (!a) return '';
  if (a.provider) return a.provider;
  const x = agentById(a.agentId) || agentById(a.id) || S.agents.find((y) => y.name === (a.name || a.agentName));
  return x ? x.provider : '';
}
// Account picture: the provider's mark. Falls back to a letter when the type is unknown.
function avatar(a, size) {
  const p = provOf(a);
  if (p && window.Logos) return Logos.tile(p, size || '');
  const c = (a && a.color) || '#9aa0a8';
  return `<span class="avatar ${size || ''}" style="color:${c};background:color-mix(in srgb, ${c} 16%, transparent)">${esc(initials(a ? a.name || a.agentName : '?'))}</span>`;
}
function statusHtml(state, extra = '') {
  return `<span class="status"><span class="sdot ${state}"></span>${STATE_LABEL[state] || state}${extra}</span>`;
}

function toast(text, bad) {
  const el = $('#toast');
  el.innerHTML = `${icon(bad ? 'alert' : 'check', 15)}<span>${esc(text)}</span>`;
  el.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.className = 'toast' + (bad ? ' bad' : '')), 3600);
}

async function call(name, arg) {
  const r = await hive.call(name, arg);
  if (r && r.error) { toast(r.error, true); throw new Error(r.error); }
  return r;
}

function modal(html, onMount) {
  S.modalClose = null;
  $('#modal').innerHTML = html;
  $('#modalBack').classList.add('show');
  if (onMount) onMount($('#modal'));
}
function closeModal() {
  $('#modalBack').classList.remove('show');
  const f = S.modalClose;
  S.modalClose = null;
  if (f) f();
}
$('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') closeModal(); });

// Popover menu. items: [{ html, sub, lead, checked, disabled, run }] or 'sep' or { label }
function openMenu(anchor, items, { above, at } = {}) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => {
    if (it === 'sep') return '<div class="menu-sep"></div>';
    if (it.label) return `<div class="menu-label">${esc(it.label)}</div>`;
    return `<button class="menu-item ${it.info ? 'info' : ''}" data-i="${i}" ${it.disabled || it.info ? 'disabled' : ''}>${it.lead || ''}
      <span class="txt"><div>${it.html}</div>${it.sub ? `<div class="s">${it.sub}</div>` : ''}</span>
      ${it.checked ? `<span class="ck">${icon('check')}</span>` : ''}</button>`;
  }).join('');
  m.className = 'menu';
  void m.offsetWidth;
  m.classList.add('show');
  const r = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : anchor.getBoundingClientRect();
  const mh = m.offsetHeight;
  const mw = m.offsetWidth;
  const up = above || r.bottom + mh > window.innerHeight - 8;
  m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.left)) + 'px';
  m.style.top = (up ? r.top - mh - 6 : r.bottom + 6) + 'px';
  m.style.transformOrigin = up ? 'bottom left' : 'top left';
  m.onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (!b || b.disabled) return;
    closeMenu();
    items[+b.dataset.i].run();
  };
}
function closeMenu() { $('#menu').classList.remove('show'); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#menu')) closeMenu(); });

// ---------- theme ----------
const THEMES = [
  { id: 'prism', name: 'Obsidian Prism', desc: 'Deep black, aurora glow', bg: '#070708', side: '#0b0b0d', accent: '#2f71e3' },
  { id: 'space', name: 'Antigravity', desc: 'Near black, cool blue', bg: '#0d0e11', side: '#090a0c', accent: '#8ab4f8' },
  { id: 'warm', name: 'Claude', desc: 'Warm grey, clay orange', bg: '#1f1e1c', side: '#181816', accent: '#d97757' },
];
function setTheme(id) {
  document.documentElement.dataset.theme = id;
  localStorage.setItem('theme', id);
  hive.call('config:set', { theme: id });
  if (S.config) S.config.theme = id;
  if (S.view === 'accounts') renderAccounts();
  restartSky();
  if (graphCtl) setTimeout(() => graphCtl && graphCtl.recolor(), 30);
}
function toggleTheme() { const ids = THEMES.map((t) => t.id); setTheme(ids[(ids.indexOf(document.documentElement.dataset.theme) + 1) % ids.length]); }

// ---------- sidebar ----------
$('#mark').innerHTML = icon('logo', 18);
$('#newChat').innerHTML = `<span class="plus">${icon('plus', 14)}</span>New chat<span class="kbd">${MOD} N</span>`;
$('#newChat').onclick = () => newChat();
$('#sideTog').innerHTML = icon('sidebar', 16);
$('#sideOpen').innerHTML = icon('sidebar', 16);
$('#sideTog').title = `Hide side bar (${MOD} B)`;
$('#sideOpen').title = `Show side bar (${MOD} B)`;
let sideTimer = null;
function sideClass(open) {
  clearTimeout(sideTimer);
  if (open && document.body.classList.contains('side-gone')) { document.body.classList.remove('side-gone'); void document.body.offsetWidth; }
  document.body.classList.toggle('side-off', !open);
  if (!open) sideTimer = setTimeout(() => document.body.classList.add('side-gone'), 380);
}
function setSide(open) {
  sideClass(open);
  saveSetting('sideOpen', open);
  setTimeout(() => { if (S.view === 'chat') autoGrow($('#draft') || document.createElement('textarea')); }, 320);
}
$('#sideTog').onclick = () => setSide(false);
$('#sideOpen').onclick = () => setSide(true);

function renderSide() {
  const working = S.agents.filter((a) => a.state === 'working').length;
  const nav = [
    ['overview', 'overview', 'Overview', working ? `${working} working` : '', !!working],
    ['brain', 'brain', 'Brain', '', false],
    ['accounts', 'accounts', 'Accounts', S.agents.length ? String(S.agents.length) : '', false],
  ];
  $('#nav').innerHTML = nav.map(([v, ic, label, count, live]) =>
    `<button class="nav-item ${S.view === v ? 'on' : ''}" data-view="${v}"><span class="nv-ic">${icon(ic)}</span><span class="nv-l">${label}</span>${count ? `<span class="count ${live ? 'live' : ''}">${count}</span>` : ''}</button>`).join('');
  $('#threads').innerHTML = threadsHtml();
  moveNavInd();
  renderFoot();
}

// Chats in the sidebar: pinned first, then by day.
function threadGroups() {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const t0 = day.getTime();
  const groups = [['Pinned', []], ['Today', []], ['Yesterday', []], ['Previous 7 days', []], ['Older', []]];
  for (const t of S.threads) {
    if (t.empty && !t.pinned && t.id !== S.threadId) continue; // unused new chats stay out of the list
    const g = t.pinned ? 0 : t.updated >= t0 ? 1 : t.updated >= t0 - 864e5 ? 2 : t.updated >= t0 - 7 * 864e5 ? 3 : 4;
    groups[g][1].push(t);
  }
  groups[0][1].sort((a, b) => b.updated - a.updated);
  return groups.filter((g) => g[1].length);
}
function threadRow(t, i = 0) {
  const who = t.team ? `<span class="t-ic" title="Team chat">${icon('team', 13)}</span>` : '';
  return `<div class="thread ${S.view === 'chat' && S.threadId === t.id ? 'on' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${t.id}" role="button" tabindex="0" style="--i:${i}">
      ${who}<span class="t">${esc(t.title)}</span>${t.running ? '<span class="busy"></span>' : t.pinned ? `<span class="pin-ic">${icon('pin', 12)}</span>` : ''}
      <button class="t-more" data-tmore="${t.id}" title="Chat options">${icon('more', 14)}</button></div>`;
}
function threadsHtml() {
  const groups = threadGroups();
  if (!groups.length) return '<div class="side-empty">Your chats will show up here.</div>';
  return groups.map(([label, list]) => `<div class="side-label">${label}</div>${list.map(threadRow).join('')}`).join('');
}
function threadMenu(anchor, id, at) {
  const t = S.threads.find((x) => x.id === id);
  if (!t) return;
  openMenu(anchor, [
    { lead: icon('pin'), html: t.pinned ? 'Unpin' : 'Pin to top', run: () => call('thread:update', { id, patch: { pinned: !t.pinned } }) },
    { lead: icon('edit'), html: 'Rename', run: () => renameThreadId(id) },
    { lead: icon('copy'), html: 'Duplicate', sub: 'New chat with the same messages', run: async () => { const n = await call('thread:duplicate', id); openThread(n.id); } },
    { lead: icon('folder'), html: 'Open working folder', sub: esc(t.workspace || ''), run: () => call('shell:openPath', t.workspace) },
    'sep',
    { lead: icon('trash'), html: '<span class="bad-t">Delete</span>', run: () => deleteThread(id) },
  ], { at });
}
async function deleteThread(id) {
  if (!(await confirmBox('Delete this chat?', 'Anything saved to the brain stays.'))) return;
  await call('thread:delete', id);
  if (S.threadId === id) go('overview');
}
async function renameThreadId(id) {
  const t = S.threads.find((x) => x.id === id) || S.thread;
  const title = await askBox('Rename chat', t ? t.title : '');
  if (!title || !title.trim()) return;
  await call('thread:update', { id, patch: { title: title.trim() } });
  if (S.thread && S.thread.id === id) { S.thread.title = title.trim(); if (S.view === 'chat') renderChat(); }
}

function moveNavInd() {
  const ind = $('#navInd');
  const on = $('#nav .nav-item.on');
  if (!on) { ind.style.opacity = '0'; return; }
  ind.style.transform = `translateY(${on.offsetTop}px)`;
  ind.style.opacity = '1';
}

function renderFoot() {
  const u = S.update || {};
  let right = '';
  if (u.state === 'ready') right = `<button class="btn sm primary" id="doUpdate">Restart to update</button>`;
  else if (u.state === 'downloading') right = `<span class="update-pill" title="Downloading update">${icon('download', 14)}<span class="bar"><span style="width:${Math.round(u.percent || 2)}%"></span></span></span>`;
  else if (u.state === 'checking') right = '<span class="update-pill"><span class="mini-spin"></span></span>';
  else right = `<button class="icon-btn" id="checkUpdate" title="Check for updates">${icon('refresh', 14)}</button>`;
  const accs = S.agents.map((a) => `<button class="sa" data-sa="${a.id}" title="${esc(a.name)} · ${esc(STATE_LABEL[a.state] || a.state)}">${avatar(a, 'sm')}<i class="sdot ${a.state}"></i></button>`).join('');
  $('#sideAccs').innerHTML = S.agents.length ? `<div class="sa-row">${accs}<button class="sa add" data-sa="+" title="Add account">${icon('plus', 13)}</button></div>` : '';
  $('#sideFoot').innerHTML = `<span class="me-av">${esc(initials(userName()))}</span><span class="ver"><b>${esc(userName())}</b><span>Hivemind ${esc(S.version || '')}</span></span><span class="grow"></span>

    <button class="icon-btn" id="palBtn" title="Search and commands (${MOD} K)">${icon('search', 14)}</button>${right}
    <button class="icon-btn gear-btn ${S.view === 'settings' ? 'on' : ''}" id="setBtn" title="Settings (${MOD} ,)">${icon('gear', 15)}</button>`;
  const d = $('#doUpdate');
  if (d) d.onclick = () => call('update:install');
  const c = $('#checkUpdate');
  if (c) c.onclick = checkUpdates;
  $('#palBtn').onclick = openPalette;
  $('#setBtn').onclick = () => go('settings');
  $('#sideAccs').onclick = (e) => {
    const b = e.target.closest('[data-sa]');
    if (!b) return;
    if (b.dataset.sa === '+') { go('accounts'); editAgent(); } else newChat(b.dataset.sa);
  };
}

async function checkUpdates() {
  const r = await hive.call('update:check');
  if (r && r.error) toast(r.error, true);
  else if (r && r.dev) toast('Updates work in the installed app only.');
}

$('#nav').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) go(b.dataset.view); });
$('#threads').addEventListener('click', (e) => {
  const m = e.target.closest('[data-tmore]');
  if (m) { e.stopPropagation(); threadMenu(m, m.dataset.tmore); return; }
  const b = e.target.closest('.thread');
  if (b) openThread(b.dataset.id);
});
$('#threads').addEventListener('contextmenu', (e) => {
  const b = e.target.closest('.thread');
  if (!b) return;
  e.preventDefault();
  threadMenu(b, b.dataset.id, { x: e.clientX, y: e.clientY });
});
$('#threads').addEventListener('keydown', (e) => {
  const b = e.target.closest('.thread');
  if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openThread(b.dataset.id); }
  if (b && e.key === 'Delete') deleteThread(b.dataset.id);
});

async function newChat(agentId, team) {
  if (!S.agents.length) { go('accounts'); return toast('Add an account first.'); }
  if (team && S.agents.length < 2) { go('accounts'); return toast('Team mode needs at least two accounts.'); }
  // Reuse an untouched new chat instead of piling up empty ones.
  const spare = !agentId && S.threads.find((x) => x.empty && !x.pinned);
  const t = spare || (await call('thread:new', { agentId }));
  if (team) S.teamMode[t.id] = true;
  await openThread(t.id);
}

function go(view) {
  S.view = view;
  if (view !== 'chat') { S.threadId = null; S.thread = null; }
  render();
}

function render() {
  main().onclick = null;
  main().onchange = null;
  closeMenu();
  document.body.dataset.view = S.view;
  document.body.dataset.scene = '';
  applyAccent();
  renderSide();
  if (S.view !== 'github') clearTimeout((S.gh || {}).timer);
  ({ overview: renderOverview, chat: renderChat, terminal: renderTerminal, brain: renderBrain, accounts: renderAccounts, github: () => renderGithub(), settings: renderSettings }[S.view] || renderOverview)();
}

// Plays the page-enter animation only when the page itself changes, not on live refresh.
function enterIfNew(key) {
  const k = key || S.view;
  if (S.shown === k) return false;
  S.shown = k;
  const el = main().firstElementChild;
  if (el && !REDUCED) { el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); }
  return true;
}

function setTop(html, lined) {
  const t = $('#topbar');
  t.innerHTML = html || '';
  t.classList.toggle('lined', !!lined);
}
const searchBtn = () => `<button class="search-btn" id="topSearch">${icon('search', 13)}Search<span class="kbd">${MOD} K</span></button>`;
function wireTop() { const b = $('#topSearch'); if (b) b.onclick = openPalette; }

// Counts a number up from 0 (only on page enter).
function countUp(root) {
  if (REDUCED) return;
  for (const el of $$('[data-count]', root)) {
    const end = +el.dataset.count;
    const fmt = el.dataset.fmt === 'tok' ? fmtTok : el.dataset.fmt === 'pct' ? (n) => Math.round(n) + '%' : (n) => String(Math.round(n));
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / 700);
      el.textContent = fmt(end * (1 - Math.pow(1 - p, 3)));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

// ---------- overview ----------
function meter(label, w) {
  const has = w.max > 0;
  const pct = has ? Math.min(100, w.pct) : 0;
  return `<div class="meter"><div class="row"><span class="l">${label}</span><span>${fmtTok(w.tokens)}${has ? ` / ${fmtTok(w.max)}` : ''}</span></div>
    <div class="track"><div class="fill ${pct >= 100 ? 'full' : pct >= 80 ? 'hot' : ''}" style="width:${has ? pct : 0}%"></div></div></div>`;
}

function limitNote(lim) {
  if (!lim || !lim.status) return '';
  const ts = lim.resetsAt ? new Date(lim.resetsAt > 1e12 ? lim.resetsAt : lim.resetsAt * 1000) : null;
  const resets = ts ? ` · resets ${ts.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
  const kind = lim.rateLimitType ? String(lim.rateLimitType).replace(/_/g, ' ') : 'plan';
  if (lim.status === 'rejected') return `<div class="limit-note" title="${esc(kind)} limit">Limit reached${resets}</div>`;
  if (lim.status === 'allowed_warning') {
    const used = lim.utilization != null ? `${Math.round(lim.utilization <= 1 ? lim.utilization * 100 : lim.utilization)}% used` : 'Near limit';
    return `<div class="limit-note" title="${esc(kind)} limit">${used}${resets}</div>`;
  }
  return '';
}

function feedText(e) {
  if (e.type === 'command') return `Ran <code>${esc(e.text.slice(0, 140))}</code>`;
  if (e.type === 'tool') {
    const [name, ...rest] = e.text.split(' ');
    return `${esc(VERBS[name] || name)} <code>${esc(rest.join(' ').slice(0, 140))}</code>`;
  }
  return esc(e.text.split('\n')[0].slice(0, 200));
}

// "in 2h 10m", "in 3d"
function untilText(t) {
  if (!t) return '';
  const s = Math.round((t - Date.now()) / 1000);
  if (s <= 0) return 'resets now';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return 'resets in ' + (d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`);
}

const PROV_SHORT = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Google', gemini: 'Google', copilot: 'GitHub', 'gemini-web': 'Gemini', 'chatgpt-web': 'ChatGPT' };

// "5h", "Week", "Opus wk" from a window label.
function winShort(w) {
  const l = String(w.label || '').toLowerCase();
  let base = /5.?h|five/.test(l) ? '5h' : /week|7.?d|seven/.test(l) ? 'Week' : /today|day/.test(l) ? 'Today' : String(w.label || '').replace(/^(gemini models|claude & gpt models)\s*·\s*/i, '');
  const m = /opus|sonnet/.exec(l);
  if (m && base === 'Week') base = m[0][0].toUpperCase() + m[0].slice(1) + ' wk';
  return base.length > 18 ? base.slice(0, 17) + '…' : base;
}
const liveUsed = (w) => (w.resetsAt && w.resetsAt < Date.now() ? 0 : Math.round(w.used));
function poolsOf(p) {
  const ws = (p && p.windows) || [];
  if (!ws.some((w) => w.pool)) return null;
  const out = {};
  for (const w of ws) (out[w.pool || 'gemini'] = out[w.pool || 'gemini'] || []).push(w);
  return out;
}

// The real numbers from the provider, like /usage shows them.
function planHtml(a) {
  const p = a.usage.plan;
  if (isWeb(a)) return webPlanHtml(a);
  if (!p || !p.windows || !p.windows.length) return '';
  const now = Date.now();
  const pools = poolsOf(p);
  const rowOf = (w) => {
    const reset = w.resetsAt && w.resetsAt < now;
    const used = reset ? 0 : Math.round(w.used);
    const left = 100 - used;
    return `<div class="meter plan"><div class="row"><span class="l">${esc(w.label)}</span><span class="${used >= 90 ? 'hot-t' : ''}">${used}% used</span></div>
      <div class="track"><div class="fill ${used >= 100 ? 'full' : used >= 80 ? 'hot' : ''}" style="width:${used}%"></div></div>
      <div class="sub-row"><span>${left}% left</span><span>${esc(reset ? 'reset' : w.resetText || untilText(w.resetsAt))}</span></div></div>`;
  };
  const rows = pools
    ? Object.entries(pools).map(([k, ws]) => `<div class="pool"><div class="pool-h"><span class="pool-dot ${k}"></span>${esc(POOL_NAME[k] || k)}${poolOf(a.model) === k || (!a.model && k === 'gemini') ? '<span class="pool-tag">in use</span>' : ''}</div>
      <div class="pool-rows">${ws.slice(0, 2).map((w) => rowOf({ ...w, label: winShort(w) === '5h' ? '5-hour' : winShort(w) === 'Week' ? 'Weekly' : w.label })).join('')}</div></div>`).join('')
    : p.windows.slice(0, 3).map(rowOf).join('');
  const plan = p.plan ? ' · ' + esc(String(p.plan).replace(/^\w/, (c) => c.toUpperCase())) : '';
  const src = `<span class="live-src ${p.stale ? 'stale' : ''}" title="${esc(p.stale ? p.error || '' : 'Read from your ' + (PROV_SHORT[a.provider] || '') + ' account')}"><i></i>${p.stale ? 'Last known' : 'Live'}${plan} · ${ago(p.checkedAt || p.at)} ago</span>`;
  return `<div class="plan-box">${rows}<div class="plan-foot">${src}${p.note ? `<span class="faint">${esc(p.note)}</span>` : ''}</div></div>`;
}

function webPlanHtml(a) {
  const p = a.usage.plan || {};
  const w = (p.windows || [])[0];
  const lim = a.usage.limit && a.usage.limit.status === 'rejected';
  const used = w ? Math.round(w.used) : 0;
  return `<div class="plan-box web-plan">
    <div class="meter plan"><div class="row"><span class="l">Prompts today</span><span class="${used >= 90 ? 'hot-t' : ''}">${p.today || 0}${w ? ` / ${w.max}` : ''}</span></div>
      <div class="track"><div class="fill ${used >= 100 ? 'full' : used >= 80 ? 'hot' : ''}" style="width:${w ? used : 0}%"></div></div>
      <div class="sub-row"><span>${w ? `${Math.max(0, w.max - (p.today || 0))} left` : 'Set a daily limit in Edit account'}</span><span>${w ? 'resets at midnight' : ''}</span></div></div>
    ${lim ? `<div class="plan-err">${icon('alert', 13)}<span>${esc(a.usage.limit.message || 'Limit reached')}</span></div>` : ''}
    <div class="plan-foot"><span class="live-src local"><i></i>Counted on this PC</span></div></div>`;
}

function cardInner(a) {
  const now = a.state === 'working'
    ? `<div class="a1">${esc(a.task)}</div><div class="a2 typing">${esc(a.lastLine || '')}</div>`
    : a.state === 'error'
      ? `<div class="a1" style="color:var(--bad)">${esc((a.lastError || 'Last run failed').split('\n')[0])}</div>`
      : `<div class="a1 faint">${a.lastLine ? esc(a.lastLine) : 'Idle. Ready for a task.'}</div>`;
  return `<div class="card-head">${avatar(a, 'lg')}<div class="who-t"><div class="n">${esc(a.name)}</div><div class="s">${esc(provLabel(a.provider))}${a.accountLabel ? ' · ' + esc(a.accountLabel) : ''}</div></div>
      <span class="pill ${a.state}"><span class="sdot ${a.state}"></span>${STATE_LABEL[a.state] || a.state}${a.state === 'working' && a.startedAt ? ` · <span data-since="${a.startedAt}">${ago(a.startedAt)}</span>` : ''}</span></div>
    <div class="card-now">${now}</div>
    ${planHtml(a) || `<div class="card-meters"><div>${meter('Last 5 hours', a.usage.h5)}${limitNote(a.usage.limit)}</div>
      <div>${meter('Last 7 days', a.usage.d7)}${a.usage.d7.cost ? `<div class="limit-note ok">$${a.usage.d7.cost.toFixed(2)} est.</div>` : ''}</div></div>
      ${a.usage.plan && a.usage.plan.error ? `<div class="plan-err">${icon('alert', 13)}<span>Plan limits: ${esc(a.usage.plan.error)}</span></div>` : ''}`}
    <div class="card-foot">
      <span class="t">${isWeb(a) ? `${provLabel(a.provider)} · ${a.signedIn === false ? 'not signed in' : 'chat here'}` : `${a.usage.h5.runs} ${a.usage.h5.runs === 1 ? 'run' : 'runs'} · ${fmtTok(a.usage.h5.tokens)} tokens in 5h`}</span><span class="grow"></span>
      ${isWeb(a) && a.signedIn === false ? `<button class="btn sm" data-websign="${a.id}">${icon('login', 14)}Sign in</button>` : ''}
      ${a.state === 'working' ? `<button class="icon-btn" data-stop="${a.id}" title="Stop">${icon('stop', 14)}</button>` : ''}
      ${a.threadId ? `<button class="btn sm ghost" data-open="${a.threadId}">${icon('chat', 14)}Open chat</button>` : `<button class="btn sm ghost" data-chat="${a.id}">${icon('chat', 14)}New chat</button>`}
      <button class="icon-btn" data-more="${a.id}" title="More">${icon('more', 15)}</button></div>`;
}

function peakUse() {
  let m = 0;
  for (const a of S.agents) for (const w of ((a.usage.plan || {}).windows || [])) if (!(w.resetsAt && w.resetsAt < Date.now())) m = Math.max(m, w.used);
  return Math.round(m);
}

function statsData() {
  const working = S.agents.filter((a) => a.state === 'working').length;
  const limited = S.agents.filter((a) => a.state === 'limited').length;
  const tok5 = S.agents.reduce((n, a) => n + a.usage.h5.tokens, 0);
  const runs5 = S.agents.reduce((n, a) => n + a.usage.h5.runs, 0);
  return [
    { v: S.agents.length, k: 'Accounts' },
    { v: working, k: 'Working now', live: working > 0 },
    { v: limited, k: 'At plan limit' },
    { v: peakUse(), k: 'Highest plan use', pct: true },
    { v: tok5, k: `Tokens · 5 hours · ${runs5} ${runs5 === 1 ? 'run' : 'runs'}`, tok: true },
  ];
}

function feedHtml() {
  const feed = S.terminal.filter((e) => ['command', 'tool', 'info', 'error'].includes(e.type) && !/^Started in /.test(e.text)).slice(-40).reverse();
  return feed.map((e) => `<div class="feed-row ${e.type}"><time>${clock(e.t)}</time><span class="by">${avatar(agentById(e.agentId) || { name: e.agentName }, 'xs')}${esc(e.agentName)}</span><span class="what">${feedText(e)}</span></div>`).join('') ||
    '<div class="explain">Nothing yet. Activity from every account shows here as it happens.</div>';
}

function renderOverview() {
  if (!S.agents.length) {
    setTop('');
    main().innerHTML = `<div class="page"><div class="page-in"><div class="empty-state">
      <div class="mark">${icon('logo', 40)}</div>
      <h2>Connect your first account</h2>
      <p>Add the Claude Code, Codex and Antigravity plans you already pay for. You can add more than one of each.</p>
      <button class="btn primary" id="firstAcc">${icon('plus', 14)}Add account</button></div></div></div>`;
    $('#firstAcc').onclick = () => { go('accounts'); editAgent(); };
    enterIfNew('overview-empty');
    return;
  }
  const root = $('#ovRoot');
  const ids = S.agents.map((a) => a.id).join(',');
  if (root && root.dataset.ids === ids && S.shown === 'overview') return patchOverview();

  setTop(`<span class="grow"></span>${searchBtn()}`);
  wireTop();
  main().innerHTML = `<div class="page" id="ovRoot" data-ids="${ids}"><div class="page-in">
    <div class="page-head"><div><h1>Overview</h1><p>What every account is doing, and how much of each plan is used.</p></div><span class="grow"></span>
      <button class="btn ghost" id="ovRefresh" title="Read plan limits from every provider now">${icon('refresh', 14)}Refresh limits</button>
      <button class="btn" id="ovTeam">${icon('team', 14)}Team chat</button>
      <button class="btn primary" id="ovNew">${icon('plus', 14)}New chat</button></div>
    <div class="stats stagger">${statsData().map((s, i) => `<div class="stat ${s.live ? 'live' : ''}" style="--i:${i}"><span class="st-ic">${icon(['accounts', 'bolt', 'alert', 'gauge', 'cpu'][i] || 'gauge', 15)}</span><div class="v" data-count="${s.v}" ${s.tok ? 'data-fmt="tok"' : s.pct ? 'data-fmt="pct"' : ''}>${s.tok ? fmtTok(s.v) : s.pct ? s.v + '%' : s.v}</div><div class="k">${esc(s.k)}</div></div>`).join('')}</div>
    <div class="section-title">Agents <span class="c">${S.agents.length}</span></div>
    <div class="cards stagger" id="cards">${S.agents.map((a, i) => `<div class="card ${a.state}" data-card="${a.id}" style="--i:${i + 5};--ac:${a.color};--lc:${Logos.tint(a.provider)}">${cardInner(a)}</div>`).join('')}
      <div class="card add" id="addCard" style="--i:${S.agents.length + 5}"><span class="plus">${icon('plus', 16)}</span>Add account</div></div>
    <div class="section-title">Recent activity</div>
    <div class="panel" id="feed">${feedHtml()}</div>
  </div></div>`;
  $('#ovNew').onclick = () => newChat();
  $('#ovTeam').onclick = () => newChat(null, true);
  $('#ovRefresh').onclick = async (e) => {
    const b = e.currentTarget;
    b.classList.add('spinning');
    try { await call('usage:refresh'); toast('Plan limits updated.'); } finally { b.classList.remove('spinning'); }
  };
  $('#addCard').onclick = () => { go('accounts'); editAgent(); };
  main().onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.open) openThread(t.dataset.open);
    if (t.dataset.chat) newChat(t.dataset.chat);
    if (t.dataset.stop) call('agent:stop', t.dataset.stop);
    if (t.dataset.more) agentMenu(t, t.dataset.more);
    if (t.dataset.websign) webSignIn(t.dataset.websign);
  };
  if (enterIfNew('overview')) countUp(main());
}

function patchOverview() {
  const stats = statsData();
  $$('#ovRoot .stat').forEach((el, i) => {
    const s = stats[i];
    el.classList.toggle('live', !!s.live);
    $('.v', el).textContent = s.tok ? fmtTok(s.v) : s.pct ? s.v + '%' : s.v;
    $('.k', el).textContent = s.k;
  });
  for (const a of S.agents) {
    const el = $(`[data-card="${a.id}"]`);
    if (!el) continue;
    const html = cardInner(a);
    if (el._h !== html) { el.innerHTML = html; el._h = html; }
    el.className = `card ${a.state}`;
  }
  const f = $('#feed');
  const fh = feedHtml();
  if (f && f._h !== fh) { f.innerHTML = fh; f._h = fh; }
}

function agentMenu(anchor, id) {
  const a = agentById(id);
  if (isWeb(a)) {
    return openMenu(anchor, [
      { lead: icon('chat'), html: 'New chat', run: () => newChat(id) },
      { lead: icon('login'), html: a.signedIn ? 'Switch account' : 'Sign in', sub: 'Opens a small sign-in window', run: () => webSignIn(id) },
      { lead: icon('check'), html: 'Check connection', run: async () => { const r = await call('agent:check', id); toast(r.text); } },
      { lead: icon('external'), html: `Open ${esc(provLabel(a.provider))} in browser`, run: () => call('web:openExternal', { id }) },
      ...(a.state === 'limited' ? [{ lead: icon('refresh'), html: 'Clear limit flag', run: () => call('agent:clearLimit', id) }] : []),
      'sep',
      { lead: icon('edit'), html: 'Edit account', run: () => editAgent(cfgAgent(id)) },
      { lead: icon('x'), html: '<span class="bad-t">Sign out</span>', sub: 'Clears this account\'s cookies', run: () => webSignOut(id) },
    ]);
  }
  openMenu(anchor, [
    { lead: icon('refresh'), html: 'Refresh plan limits', sub: 'Reads them from the provider now', run: async () => { await call('usage:refresh', id); toast('Plan limits updated.'); } },
    { lead: icon('gauge'), html: 'Open official usage', sub: 'Opens the CLI for this account', run: async () => consoleResult(await call('agent:usageConsole', id)) },
    { lead: icon('sparkle'), html: 'Skills and tools', sub: 'What this account can use', run: () => showAbilities(id) },
    { lead: icon('login'), html: 'Sign in again', run: async () => consoleResult(await call('agent:login', id)) },
    ...(a.state === 'limited' ? [{ lead: icon('refresh'), html: 'Clear limit flag', run: () => call('agent:clearLimit', id) }] : []),
    'sep',
    { lead: icon('edit'), html: 'Edit account', run: () => editAgent(cfgAgent(id)) },
  ]);
}

function consoleResult(r) {
  if (r && r.manual) {
    modal(`<h2>Run this in a terminal</h2><p class="sub">It opens the CLI with this account's own sign-in folder.</p>
      <pre class="editor" style="min-height:0;white-space:pre-wrap;user-select:all">${esc(r.manual)}</pre>
      <div class="modal-actions"><button class="btn" id="mOk">Done</button></div>`, (m) => { $('#mOk', m).onclick = closeModal; });
  }
}

// ---------- chat ----------
async function openThread(id) {
  S.view = 'chat';
  S.threadId = id;
  S.thread = await call('thread:get', id);
  if (!S.thread) return go('overview');
  S.attach = [];
  if (S.teamMode[id] == null) {
    const lastUser = S.thread.messages.filter((m) => m.role === 'user').pop();
    S.teamMode[id] = !!(lastUser && lastUser.team);
  }
  S.pick = S.thread.agentId && agentById(S.thread.agentId) ? S.thread.agentId : (S.agents.find((a) => a.state !== 'working') || S.agents[0] || {}).id;
  render();
}

const VERBS = { Write: 'Created', Edit: 'Edited', MultiEdit: 'Edited', Read: 'Read', Grep: 'Searched', Glob: 'Listed', WebSearch: 'Searched the web', WebFetch: 'Fetched', Task: 'Delegated', Agent: 'Delegated', TodoWrite: 'Updated plan', Plan: 'Updated plan', NotebookEdit: 'Edited notebook', LS: 'Listed',
  read_file: 'Read', view_file: 'Read', write_file: 'Created', write_to_file: 'Created', replace: 'Edited', replace_file_content: 'Edited', edit_file: 'Edited', list_directory: 'Listed', list_dir: 'Listed', glob: 'Listed', search_file_content: 'Searched', grep_search: 'Searched', codebase_search: 'Searched', find_by_name: 'Searched', web_fetch: 'Fetched', read_url_content: 'Fetched', google_web_search: 'Searched the web', search_web: 'Searched the web' };

const VERB_ICON = { Ran: 'terminal', Created: 'note', Edited: 'edit', 'Edited notebook': 'edit', Read: 'book', Searched: 'search', 'Searched the web': 'globe', Fetched: 'globe', Listed: 'folder', Delegated: 'team', 'Updated plan': 'check', Thought: 'sparkle' };
function stepHtml(s, live) {
  const running = live && s.output == null;
  const verb = s.type === 'command' ? 'Ran' : VERBS[s.name] || s.name;
  const obj = s.type === 'command' ? s.command : s.detail || '';
  const st = running ? '<span class="st"><span class="mini-spin"></span></span>' : s.isError ? '<span class="st bad-t">failed</span>' : `<span class="st ok-t">${icon('check', 12)}</span>`;
  return `<details class="step ${s.isError ? 'err' : ''} ${running ? 'live' : ''}" ${setting('steps') === 'verbose' && !running ? 'open' : ''}><summary><span class="s-ic">${icon(VERB_ICON[verb] || 'code', 13)}</span><span class="verb">${esc(verb)}</span><span class="obj">${esc(obj)}</span>${st}<span class="chev">${icon('right', 12)}</span></summary>
    ${running ? '' : `<pre>${esc(s.output || 'No output')}</pre>`}</details>`;
}

const KIND = { DECISION: 'Decision', TASK: 'Task', DONE: 'Completed', NOTE: 'Note', FACT: 'Fact', PAGE: 'Page' };

function errHtml(m) {
  const stopped = m.error === 'Stopped by you.';
  return `<div class="err" ${stopped ? 'style="background:var(--raised);border-color:var(--line)"' : ''}>${icon(stopped ? 'stop' : 'alert', 16)}<div class="eb">
    <div class="et">${stopped ? 'Stopped' : 'Run failed'}</div>${stopped ? '' : `<div class="em">${esc(m.error)}</div>`}
    ${m.errorDetail ? `<details><summary><span class="chev">${icon('right', 12)}</span>Show full output</summary><pre>${esc(m.errorDetail)}</pre></details>` : ''}</div></div>`;
}

const baseName = (f) => String(f).split(/[\\/]/).pop();

function teamTag(m) {
  if (!m.team) return '';
  if (m.team.phase === 'plan') return `<div class="team-tag lead">${icon('crown', 12)}Lead · Planning</div>`;
  if (m.team.phase === 'answer') return `<div class="team-tag lead">${icon('crown', 12)}Lead · Answer</div>`;
  if (m.team.phase === 'review') return `<div class="team-tag lead">${icon('crown', 12)}Lead · Final review</div>`;
  return `<div class="team-tag">${icon('team', 12)}Task #${esc(m.team.taskId)} · ${esc(m.team.taskTitle || '')}</div>`;
}

const TASK_ICON = { pending: 'clock', done: 'check', error: 'alert', stopped: 'stop' };
const TEAM_TEXT = { planning: 'The lead is planning', running: 'Members are working', reviewing: 'The lead is checking the work', done: 'Finished', stopped: 'Stopped', error: 'Failed' };
const teamLive = (m) => ['planning', 'running', 'reviewing'].includes(m.status);
const dur = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

// Time left for a team run, from how long its finished tasks took. Only ever a rough guess.
function etaText(at) {
  if (!at) return '';
  const min = Math.round((at - Date.now()) / 60000);
  return min <= 0 ? 'almost done' : min < 60 ? `about ${min} min left` : `about ${Math.round(min / 6) / 10} h left`;
}

function teamHtml(m) {
  // The lead answered a simple question itself, so no team work ran.
  if (m.direct) {
    return `<div class="team-card done direct" data-mid="${m.id}">
    <div class="tc-head"><span class="tc-orb">${icon('team', 16)}</span><div class="tc-tt"><div class="t">Team run</div>
      <div class="s"><span>${esc(m.leadName)} answered, so the team did not start</span>${m.ended ? ` · ${dur(m.ended - m.t)}` : ''}</div></div></div></div>`;
  }
  const tasks = m.tasks || [];
  const fin = tasks.filter((t) => ['done', 'error', 'stopped'].includes(t.status)).length;
  const pct = m.status === 'done' ? 100 : m.status === 'planning' ? 6 : m.status === 'reviewing' ? 92 : tasks.length ? 10 + (fin / tasks.length) * 78 : 10;
  const live = teamLive(m);
  const eta = m.status === 'running' ? etaText(m.etaAt) : '';
  const sub = m.status === 'running' ? `${fin} of ${tasks.length} tasks done${eta ? ` · ${eta} (estimate)` : ''}` : TEAM_TEXT[m.status] || m.status;
  const rows = m.status === 'planning' && !tasks.length
    ? [0, 1, 2].map((i) => `<div class="tc-task ghost" style="--i:${i}"><span class="ts"></span><span class="sk" style="width:${[62, 48, 55][i]}%"></span></div>`).join('')
    : tasks.map((t, i) => {
      const a = { name: t.agentName, color: t.color };
      const el = t.startedAt ? (t.endedAt ? dur(t.endedAt - t.startedAt) : `<span data-since="${t.startedAt}">${ago(t.startedAt)}</span>`) : '';
      return `<div class="tc-task ${t.status}" data-tid="${esc(t.id)}" data-st="${t.status}" style="--i:${i}" ${t.msgId ? `data-goto="${t.msgId}"` : ''}>
        <span class="ts">${t.status === 'running' ? '<span class="mini-spin"></span>' : icon(TASK_ICON[t.status] || 'clock', 13)}</span>
        <span class="tid">#${esc(t.id)}</span>
        <span class="tt">${t.fix ? '<span class="tk-b fix">Fix</span>' : t.check ? '<span class="tk-b chk">Check</span>' : ''}${esc(t.title)}${t.after && t.after.length ? `<span class="after">after #${t.after.map(esc).join(', #')}</span>` : ''}${t.rerouted ? `<span class="after">taken over from ${esc(t.rerouted)}</span>` : ''}</span>
        <span class="tw">${avatar(a, 'xs')}${esc(t.agentName)}</span><span class="te">${el}</span></div>`;
    }).join('');
  // Orchestration lanes: the lead on the left hands work to each member on the right.
  const leadBusy = m.status === 'planning' || m.status === 'reviewing';
  const lanes = (m.members || []).filter((x) => x.id !== m.leadId || tasks.some((t) => t.agentId === x.id)).map((x, i) => {
    const mine = tasks.filter((t) => t.agentId === x.id);
    const now = mine.find((t) => t.status === 'running');
    const done = mine.filter((t) => t.status === 'done').length;
    const failed = mine.some((t) => t.status === 'error');
    const st = now ? 'working' : !mine.length ? (m.status === 'planning' ? 'waiting' : 'idle') : done === mine.length ? 'done' : failed ? 'error' : live ? 'queued' : 'idle';
    const next = mine.find((t) => t.status === 'pending');
    const line = now ? now.title : !mine.length ? (m.status === 'planning' ? 'Waiting for the plan' : 'No task') : next && live ? `Up next: ${next.title}` : `${done} of ${mine.length} done`;
    return `<div class="lane ${st}" style="--i:${i};--ac:${x.color || colorOf(x.id)}"><span class="ln-wire"><i></i></span>
      <span class="ln-av">${avatar(x, 'sm')}<i class="ln-ring"></i></span><span class="ln-t"><b>${esc(x.name)}</b><small class="${now ? 'shimmer' : ''}">${esc(line)}</small></span>
      ${mine.length ? `<span class="ln-n">${mine.map((t) => `<i class="${t.status}"></i>`).join('')}</span>` : ''}</div>`;
  }).join('');
  const lead = (m.members || []).find((x) => x.id === m.leadId) || { name: m.leadName };
  const flow = `<div class="tc-flow ${live ? 'live' : ''}">
      <div class="tf-lead ${leadBusy ? 'busy' : ''}" style="--ac:${lead.color || colorOf(m.leadId)}"><span class="ln-av">${avatar(lead, 'md')}<i class="ln-ring"></i><span class="crown">${icon('crown', 11)}</span></span>
        <span class="ln-t"><b>${esc(m.leadName)}</b><small class="${leadBusy ? 'shimmer' : ''}">${m.status === 'planning' ? 'Planning' : m.status === 'reviewing' ? (m.round ? `Checking fix round ${m.round}` : 'Checking the work') : live ? 'Orchestrating' : 'Lead'}</small></span></div>
      <div class="tf-bus"><i></i></div>
      <div class="tf-lanes">${lanes}</div></div>`;
  const evs = (m.events || []).slice(-3);
  return `<div class="team-card ${m.status}" data-mid="${m.id}">
    <div class="tc-head"><span class="tc-orb">${icon('team', 16)}</span><div class="tc-tt"><div class="t">Team run${m.round ? ` <span class="tk-b fix">${m.round} fix round${m.round > 1 ? 's' : ''}</span>` : ''}</div>
      <div class="s">${live ? '<span class="shimmer">' : '<span>'}${esc(sub)}</span>${live ? ` · <span data-since="${m.t}">${ago(m.t)}</span>` : m.ended ? ` · ${dur(m.ended - m.t)}` : ''}</div></div></div>
    <div class="tc-bar ${live ? 'live' : ''}"><span style="width:${pct}%"></span></div>
    ${flow}
    <div class="tc-tasks">${rows}</div>
    ${evs.length ? `<div class="tc-evs">${evs.map((e) => `<div class="ev">${icon('sparkle', 11)}<span>${esc(e.text)}</span></div>`).join('')}</div>` : ''}
    ${m.error ? `<div class="tc-err">${icon('alert', 14)}${esc(m.error)}</div>` : ''}
    ${m.note && !live ? `<div class="tc-foot"><button class="btn sm ghost" data-note="${esc(m.note)}">${icon('note', 14)}Open team note</button></div>` : ''}
  </div>`;
}

function msgHtml(m) {
  if (m.role === 'team') return teamHtml(m);
  if (m.role === 'user') {
    return `<div class="u-wrap" data-mid="${m.id}"><div class="u-to">${m.team ? icon('team', 12) : ''}To ${esc(m.toName || '')}<span class="u-time">${clock(m.t)}</span></div>
      <div class="u-msg">${m.command ? `<span class="cmd-badge">${icon('slash', 11)}${esc(m.command.slice(1))}</span>${esc(m.text.replace(/^\/\S+\s*/, ''))}` : esc(m.text)}</div>
      ${m.attachments && m.attachments.length ? `<div class="u-files">${m.attachments.map((f) => `<span class="file-chip" title="${esc(f)}">${icon('clip', 12)}${esc(baseName(f))}</span>`).join('')}</div>` : ''}
      <div class="m-acts"><button class="m-act" data-copy="${m.id}" title="Copy">${icon('copy', 13)}</button></div></div>`;
  }
  const running = m.status === 'running';
  const tok = m.usage && (m.usage.input || m.usage.output) ? `${fmtTok(m.usage.input + m.usage.output)} tokens` : '';
  const secs = m.ms ? `${Math.max(1, Math.round(m.ms / 1000))}s` : '';
  return `<div class="a-msg ${m.team ? 'in-team' : ''} ${running ? 'running' : ''} ${m.error ? 'failed' : ''}" data-mid="${m.id}" style="--ac:${m.color || colorOf(m.agentId)}">
    ${m.handover ? `<div class="handover">Handed over from ${esc(m.handover)}</div>` : ''}
    ${teamTag(m)}
    <div class="a-head"><span class="a-av">${avatar(m, 'sm')}</span><span class="n">${esc(m.agentName)}</span><span class="m">${esc(provLabel(m.provider))}${m.model ? ' · ' + esc(m.model) : ''}</span><span class="a-time">${m.t ? clock(m.t) : ''}</span></div>
    ${m.thinking ? `<div class="steps think"><details class="step"><summary><span class="s-ic">${icon('sparkle', 13)}</span><span class="verb">Thought</span><span class="obj">${esc(m.thinking.slice(0, 140))}</span><span class="chev">${icon('right', 12)}</span></summary><pre>${esc(m.thinking)}</pre></details></div>` : ''}
    ${m.steps.length ? `<div class="steps">${m.steps.map((s) => stepHtml(s, running)).join('')}</div>` : ''}
    ${bodyHtml(m)}
    ${filesHtml(m)}
    ${running ? `<div class="working-line"><span class="dots"><i></i><i></i><i></i></span><span class="shimmer">${m.text ? 'Writing' : m.note ? esc(m.note.charAt(0).toUpperCase() + m.note.slice(1)) : m.steps.length ? 'Working' : 'Reading the brain'}</span><span class="secs" data-since="${m.t}">${ago(m.t)}</span></div>` : ''}
    ${m.brain && m.brain.length ? `<div class="saved">${m.brain.map((b) => `<div class="s">${icon('brain', 14)}<span><b>${KIND[b.kind] || b.kind}</b> saved to brain · ${esc(b.text.slice(0, 120))}</span></div>`).join('')}</div>` : ''}
    ${m.error ? errHtml(m) : ''}
    ${!running && !m.error && m.text && TW[m.id] == null ? `<div class="a-foot">${secs ? `<span class="af">${icon('clock', 12)}${secs}</span>` : ''}${tok ? `<span class="af">${icon('cpu', 12)}${tok}</span>` : ''}<span class="grow"></span><button class="m-act" data-copy="${m.id}" title="Copy reply">${icon('copy', 13)}</button></div>` : ''}
  </div>`;
}

// The reply text. While it is being typed out, only the part typed so far shows.
function bodyHtml(m) {
  if (!m.text) return '';
  const full = m.text.length;
  const n = TW[m.id] != null ? Math.min(TW[m.id], full) : full;
  const typing = n < full;
  return `<div class="body ${m.status === 'running' ? 'streaming' : ''} ${typing || m.status === 'running' ? 'typing' : ''}">${md(typing ? m.text.slice(0, n) : m.text)}</div>`;
}

// Files the AI made in this reply, and pictures it names, shown under the text.
const IMG_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const MADE = new Set(['Write', 'write_file', 'write_to_file', 'create_file', 'NotebookEdit']);
const PATH_RE = /(?:^|[\s`'"(\[])((?:[A-Za-z]:[\\/]|[.~/\\])?[\w.~\\/-]*[\w-]\.(?:png|jpe?g|gif|webp|svg|bmp|avif))(?=[\s`'").,;:\]]|$)/gim;
S.media = {};
function msgFiles(m) {
  const out = [];
  const seen = new Set();
  const add = (p, how) => {
    p = String(p || '').trim().replace(/^["'`]|["'`]$/g, '');
    const key = !p ? '' : absPath(p).replace(/\\/g, '/').replace(/\/\.\//g, '/').toLowerCase();
    if (!p || p.endsWith('…') || p.length > 400 || seen.has(key)) return;
    seen.add(key);
    out.push({ p, img: IMG_RE.test(p), how });
  };
  for (const s of m.steps || []) {
    if (s.isError) continue;
    if (MADE.has(s.name)) (s.files && s.files.length ? s.files : [s.detail]).forEach((f) => add(f, 'made'));
    else if (s.files) s.files.filter((f) => IMG_RE.test(f)).forEach((f) => add(f, 'made'));
  }
  const inMd = new Set([...(m.text || '').matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((x) => x[1]));
  for (const x of (m.text || '').matchAll(PATH_RE)) {
    if (!inMd.has(x[1])) add(x[1], 'named');
  }
  return out.slice(0, 12);
}
const mediaKey = (p) => `${(S.thread || {}).workspace || ''}|${p}`;
function absPath(p) {
  if (/^([A-Za-z]:[\\/]|\/|\\\\)/.test(p)) return p;
  const ws = (S.thread || {}).workspace || '';
  const sep = ws.includes('\\') ? '\\' : '/';
  return ws + sep + p.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep);
}
function filesHtml(m) {
  const list = msgFiles(m).filter((f) => f.how === 'made' || !(S.media[mediaKey(f.p)] || {}).missing);
  if (!list.length) return '';
  const pics = list.filter((f) => f.img);
  const docs = list.filter((f) => !f.img);
  const pic = (f) => {
    const r = S.media[mediaKey(f.p)] || {};
    return `<button class="m-img ${r.url ? 'ok' : r.missing ? 'gone' : ''}" data-img="${esc(f.p)}" title="${esc(f.p)}">${r.url ? `<img src="${r.url}" alt="">` : r.missing ? `${icon('alert', 14)}<span>Not found</span>` : '<span class="ph"></span>'}<span class="cap">${esc(baseName(f.p))}</span></button>`;
  };
  const doc = (f) => {
    const ext = (/\.(\w{1,6})$/.exec(f.p) || [0, 'file'])[1].toLowerCase();
    return `<div class="m-file" title="${esc(f.p)}"><span class="fx" data-ext="${esc(ext)}">${esc(ext.slice(0, 4))}</span><span class="fn"><b>${esc(baseName(f.p))}</b><small>${f.how === 'made' ? 'Created' : 'File'} · ${esc(f.p.length > 46 ? '…' + f.p.slice(-45) : f.p)}</small></span>
      <button class="icon-btn" data-openfile="${esc(f.p)}" title="Open">${icon('external', 13)}</button><button class="icon-btn" data-showfile="${esc(f.p)}" title="Show in folder">${icon('folder', 13)}</button></div>`;
  };
  return `<div class="m-files">${pics.length ? `<div class="m-pics n${Math.min(pics.length, 3)}">${pics.map(pic).join('')}</div>` : ''}${docs.map(doc).join('')}</div>`;
}
// Loads pictures for [data-img] placeholders (the page cannot read files itself).
function hydrateMedia(root) {
  for (const el of $$('[data-img]', root || main())) {
    const p = el.dataset.img;
    const k = mediaKey(p);
    const r = S.media[k];
    if (r && (r.url || r.missing)) { paintImg(el, r); continue; }
    if (r && r.busy) continue;
    S.media[k] = { busy: true };
    hive.call('file:preview', { path: p, cwd: (S.thread || {}).workspace }).then((x) => {
      S.media[k] = x && x.url ? { url: x.url, path: x.path } : { missing: true, path: x && x.path };
      for (const e of $$('[data-img]')) if (e.dataset.img === p) paintImg(e, S.media[k]);
    }).catch(() => { S.media[k] = { missing: true }; });
  }
}
function paintImg(el, r) {
  if (el.classList.contains('ok') || el.classList.contains('gone')) return;
  const cap = el.querySelector('.cap');
  if (r.url) { el.classList.add('ok'); el.innerHTML = `<img src="${r.url}" alt="">${cap ? cap.outerHTML : ''}`; }
  else { el.classList.add('gone'); el.innerHTML = `${icon('alert', 14)}<span>Not found</span>${cap ? cap.outerHTML : ''}`; }
}
function openPic(p) {
  const r = S.media[mediaKey(p)] || {};
  if (!r.url) return call('shell:openPath', r.path || absPath(p));
  modal(`<div class="pic-view"><img src="${r.url}" alt=""><div class="pv-bar"><span class="pv-n" title="${esc(r.path || p)}">${esc(baseName(p))}</span><span class="grow"></span>
    <button class="btn sm" id="pvShow">${icon('folder', 13)}Show in folder</button><button class="btn sm primary" id="pvOpen">${icon('external', 13)}Open</button></div></div>`, (el) => {
    el.classList.add('wide');
    S.modalClose = () => el.classList.remove('wide');
    $('#pvOpen', el).onclick = () => { call('shell:openPath', r.path || absPath(p)); closeModal(); };
    $('#pvShow', el).onclick = () => { call('shell:showItem', r.path || absPath(p)); closeModal(); };
  });
}

// Is this account running in this chat? (A CLI account can work in several chats at once.)
const workingIn = (a, threadId) => a.state === 'working' && (a.threads ? a.threads.includes(threadId) : a.threadId === threadId);

// ---------- composer state ----------
const isTeam = (t) => !!(t && S.teamMode[t.id]);
const teamRunning = (t) => !!(t && t.messages.some((m) => m.role === 'team' && teamLive(m)));

function teamSel(t) {
  let sel = S.teamSel[t.id];
  if (!sel) {
    const saved = t.team || {};
    const ids = (saved.agentIds || []).filter(agentById);
    const pick = ids.length >= 2 ? ids : S.agents.filter((a) => a.state !== 'limited').map((a) => a.id);
    const ids2 = pick.length >= 2 ? pick : S.agents.map((a) => a.id);
    const lead = saved.leadId && ids2.includes(saved.leadId) ? saved.leadId : (ids2.find((id) => (agentById(id) || {}).provider === 'claude') || ids2[0]);
    sel = S.teamSel[t.id] = { ids: ids2, lead };
  }
  sel.ids = sel.ids.filter(agentById);
  if (!sel.ids.includes(sel.lead)) sel.lead = sel.ids[0];
  return sel;
}

function modelSel() {
  return selFor(S.threadId, S.pick);
}

// One-line progress for a running team, kept in view above the input.
function teamStrip(t) {
  const m = t.messages.filter((x) => x.role === 'team' && teamLive(x)).pop();
  if (!m) return '';
  const tasks = m.tasks || [];
  const fin = tasks.filter((x) => ['done', 'error', 'stopped'].includes(x.status)).length;
  const runningNow = tasks.filter((x) => x.status === 'running').map((x) => x.agentName);
  const eta = m.status === 'running' ? etaText(m.etaAt) : '';
  const what = m.status === 'running' ? `${fin} of ${tasks.length} done${eta ? ` · ${eta}` : ''}${runningNow.length ? ` · ${runningNow.join(', ')} working` : ''}` : TEAM_TEXT[m.status];
  return `<button class="team-strip" data-goto="${m.id}">${icon('team', 13)}<span class="shimmer">${esc(what)}</span><span class="grow"></span>
    <span class="dots">${tasks.map((x) => `<i class="${x.status}"></i>`).join('')}</span></button>`;
}

function teamBtnHtml(t) {
  const sel = teamSel(t);
  const faces = sel.ids.slice(0, 4).map((id, i) => `<span class="face ${id === sel.lead ? 'lead' : ''}" style="--i:${i}">${avatar(agentById(id), 'xs')}</span>`).join('');
  return `<span class="faces tight">${faces}</span><span>${sel.ids.length} accounts</span>${icon('down', 14)}`;
}

// ---------- composer pieces ----------
const PROV_TAG = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini CLI', copilot: 'Copilot', 'gemini-web': 'Gemini app', 'chatgpt-web': 'ChatGPT app', custom: 'Custom' };
const MODES = { safe: ['Plan', 'shield', 'Reads and plans. Changes nothing.'], auto_edit: ['Edit', 'edit', 'Edits files in the working folder.'], full: ['Turbo', 'bolt', 'Runs any command without asking. No sandbox.'] };
const EFFORT_NAME = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent' };
const EFFORT_SHORT = { '': 'Auto', none: 'None', minimal: 'Min', low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max', ultra: 'Ultra', persistent: 'Pers.' };
const effortName = (a, e) => (!e ? '' : EFFORT_NAME[e] || e);
const CAVE = { off: ['Normal', 'Full sentences.'], lite: ['Brief', 'No filler. About 30% fewer words.'], full: ['Caveman', 'Short words, short sentences. Code stays exact.'], ultra: ['Ultra', 'Fewest words. Fragments OK.'] };
// Reasoning levels this account's CLI accepts for a model ('' = let the CLI pick).
function effortLevels(a, model) {
  if (!a || isWeb(a)) return [];
  const p = S.providers.find((x) => x.id === a.provider) || {};
  const cat = S.models[a.id];
  const m = model || (cfgAgent(a.id) || {}).model || '';
  const info = cat && cat.info && cat.info[m];
  if (info) return info.efforts || [];
  return (cat && cat.efforts) || p.efforts || [];
}
// Loads every account's model list once, so effort levels match the model.
function prefetchModels() {
  for (const a of S.agents) if (!isWeb(a) && a.provider !== 'antigravity' && !S.models[a.id]) {
    S.models[a.id] = { pending: true };
    hive.call('models:list', a.id).then((r) => { S.models[a.id] = r && !r.error ? r : null; if (S.view === 'chat') refreshComposer(); }).catch(() => { S.models[a.id] = null; });
  }
}
const effKey = (id) => `eff:${id}`;
function selFor(threadId, id) {
  const k = `${threadId}:${id}`;
  return (S.modelSel[k] = S.modelSel[k] || { model: '', effort: localStorage.getItem(effKey(id)) || '' });
}
function setEffort(id, e) {
  selFor(S.threadId, id).effort = e;
  if (e) localStorage.setItem(effKey(id), e); else localStorage.removeItem(effKey(id));
}
// A picked effort the model does not offer falls back to the CLI default.
function liveEffort(id) {
  const ms = selFor(S.threadId, id);
  const lv = effortLevels(agentById(id), ms.model);
  return lv.includes(ms.effort) ? ms.effort : '';
}
const acctBadge = (a) => `${initials(a.name)}${(String(a.name).match(/\d+/) || [''])[0]}`;
const modeOf = (t) => (t && S.modeSel[t.id]) || (cfgAgent(S.pick) || {}).approval || 'auto_edit';
const userName = () => (setting('userName') || (S.sys && S.sys.user) || 'there').split(/\s+/)[0];

function pillHtml(t) {
  if (isTeam(t)) return `<span class="mp-ic">${icon('team', 13)}</span>${teamBtnHtml(t)}`;
  const a = agentById(S.pick);
  if (!a) return `<span class="mp-ic">${icon('sparkle', 13)}</span><span class="mp-n">Choose a model</span>${icon('down', 14)}`;
  const c = cfgAgent(a.id) || {};
  const m = modelSel();
  const mid = m.model || c.model;
  const minfo = mid && S.models[a.id] && S.models[a.id].info && S.models[a.id].info[mid];
  const name = isWeb(a) ? provLabel(a.provider) : minfo ? minfo.name : mid || `${PROV_TAG[a.provider] || provLabel(a.provider)} default`;
  const lv = effortLevels(a, m.model);
  const e = liveEffort(a.id);
  const eff = lv.length ? `<em class="mp-e" title="Reasoning effort">${effBars(lv, e)}${esc(e ? EFFORT_SHORT[e] : 'Auto')}</em>` : '';
  const signIn = isWeb(a) && a.signedIn === false ? '<em class="mp-e warn">sign in</em>' : '';
  return `<span class="mp-logo" title="${esc(a.name)} · ${esc(provLabel(a.provider))}">${avatar(a, 'xs')}</span><span class="mp-acc" style="--c:${a.color}">${esc(acctBadge(a))}</span><span class="mp-n">${esc(name)}</span>${eff}${signIn}${icon('down', 14)}`;
}

function effBars(levels, e) {
  const i = levels.indexOf(e);
  const n = Math.min(4, levels.length);
  const on = i < 0 ? 0 : Math.max(1, Math.round(((i + 1) / levels.length) * n));
  return `<span class="eb">${Array.from({ length: n }, (_, k) => `<i class="${k < on ? 'on' : ''}" style="--h:${(k + 1) / n}"></i>`).join('')}</span>`;
}

// Solo / Team switch on the text box.
function modeSegHtml(t) {
  const team = isTeam(t);
  return `<div class="mode-seg ${team ? 'is-team' : ''}" id="soloTeam" role="tablist" aria-label="Who answers">
    <span class="ms-ind"></span>
    <button class="${team ? '' : 'on'}" data-st="solo" role="tab" aria-selected="${!team}" title="One account answers">${icon('chat', 13)}<span>Solo</span></button>
    <button class="${team ? 'on' : ''}" data-st="team" role="tab" aria-selected="${team}" title="${S.agents.length < 2 ? 'Needs two accounts' : 'A lead plans, members build at the same time, the lead checks'}">${icon('team', 13)}<span>Team</span></button></div>`;
}
function setTeamMode(t, team) {
  if (team && S.agents.length < 2) return toast('Team mode needs at least two accounts.', true);
  if (team === isTeam(t)) return;
  S.teamMode[t.id] = team;
  t.messages.length ? refreshComposer() : renderChat();
}

// Reply style chip (caveman saves tokens).
function caveHtml() {
  const v = setting('caveman') || 'full';
  const lv = { off: 0, lite: 1, full: 2, ultra: 3 }[v] || 0;
  return `<button class="ctx flat cave icon-only ${v === 'off' ? 'off' : ''}" id="caveBtn" title="Reply style: ${esc(CAVE[v][0])}. ${esc(CAVE[v][1])}">${icon('caveman', 14)}<span class="cv-lv">${[1, 2, 3].map((k) => `<i class="${k <= lv ? 'on' : ''}"></i>`).join('')}</span></button>`;
}
function caveMenu(btn) {
  const v = setting('caveman') || 'full';
  openMenu(btn, [
    { label: 'Reply style for every account' },
    ...Object.entries(CAVE).map(([k, [l, d]]) => ({ lead: icon(k === 'off' ? 'chat' : 'caveman'), html: l, sub: d, checked: v === k, run: async () => { await saveSetting('caveman', k); refreshComposer(); toast(k === 'off' ? 'Replies in full sentences.' : `${l} replies on. Saves tokens.`); } })),
  ], { above: true });
}

// ---------- usage under the text box (like the Claude Code status line) ----------
function miniBar(used) {
  return `<span class="mini-bar"><i class="${used >= 100 ? 'full' : used >= (setting('warnPct') || 80) ? 'hot' : ''}" style="width:${Math.min(100, used)}%"></i></span>`;
}
function winChip(w, dim) {
  const used = liveUsed(w);
  return `<span class="u-win ${dim ? 'dim' : ''} ${used >= (setting('warnPct') || 80) ? 'hot' : ''}" title="${esc(w.label)}: ${used}% used${w.resetsAt ? ' · ' + untilText(w.resetsAt) : ''}">${esc(winShort(w))} ${miniBar(used)}<b>${used}%</b></span>`;
}
function usageLineHtml(t) {
  if (setting('composerUsage') === false || !t) return '';
  if (isTeam(t)) {
    const sel = teamSel(t);
    return `<button class="u-line" id="uLine"><span class="u-who">${icon('team', 13)}Team</span>${sel.ids.map((id) => {
      const a = agentById(id);
      if (!a) return '';
      const ws = ((a.usage.plan || {}).windows || []);
      const peak = ws.length ? Math.max(...ws.map(liveUsed)) : null;
      const none = isWeb(a) ? `<b class="faint">${(a.usage.plan || {}).today || 0} today</b>` : '<b class="faint">—</b>';
      return `<span class="u-mem" title="${esc(a.name)}">${avatar(a, 'xs')}${peak == null ? none : `${miniBar(peak)}<b>${peak}%</b>`}</span>`;
    }).join('')}</button>`;
  }
  const a = agentById(S.pick);
  if (!a) return '';
  const p = a.usage.plan || {};
  const ws = p.windows || [];
  const m = modelSel().model || a.model || '';
  let body = '';
  let reset = '';
  if (isWeb(a)) {
    const w = ws[0];
    body = `<span class="u-win ${w && w.used >= (setting('warnPct') || 80) ? 'hot' : ''}">Today ${w ? miniBar(w.used) : ''}<b>${p.today || 0}${w ? ` / ${w.max}` : ''}</b> ${(w ? w.max : p.today) === 1 ? 'prompt' : 'prompts'}</span>`;
    if (a.state === 'limited') reset = '<span class="u-reset bad-t">limit reached</span>';
  } else if (ws.length) {
    const pools = poolsOf(p);
    if (pools) {
      const active = poolOf(m) || 'gemini';
      // The pool this model spends gets full meters; the other pool just its highest number.
      body = Object.entries(pools).sort(([k]) => (k === active ? -1 : 1)).map(([k, list]) => {
        const peak = Math.max(...list.map(liveUsed));
        return k === active
          ? `<span class="u-pool on"><span class="pool-dot ${k}"></span>${esc(POOL_NAME[k] || k)}${list.slice(0, 2).map((w) => winChip(w)).join('')}</span>`
          : `<span class="u-pool" title="${esc(POOL_NAME[k])} models: ${peak}% used (not used by this model)"><span class="pool-dot ${k}"></span>${esc(POOL_NAME[k] || k)} <b>${peak}%</b></span>`;
      }).join('');
      const peak = (pools[active] || ws).reduce((x, w) => (liveUsed(w) > liveUsed(x) ? w : x));
      reset = peak.resetsAt ? `<span class="u-reset">${esc(untilText(peak.resetsAt))}</span>` : '';
    } else {
      body = ws.slice(0, 3).map((w) => winChip(w)).join('');
      const peak = ws.reduce((x, w) => (liveUsed(w) > liveUsed(x) ? w : x));
      reset = peak.resetsAt || peak.resetText ? `<span class="u-reset">${esc(peak.resetText || untilText(peak.resetsAt))}</span>` : '';
    }
    if (p.stale) reset += '<span class="u-reset" title="Could not refresh. Showing the last numbers read.">last known</span>';
  } else {
    body = `<span class="u-win dim">${fmtTok(a.usage.h5.tokens)} tokens in 5h</span>${p.error ? `<span class="u-reset" title="${esc(p.error)}">limits unavailable</span>` : ''}`;
  }
  return `<button class="u-line" id="uLine" title="Plan usage. Click for details."><span class="u-who">${avatar(a, 'xs')}${esc(a.name)}</span>${body}${reset}</button>`;
}
function refreshUsageLine() {
  const el = $('#usageLine');
  if (!el || !S.thread) return;
  const h = usageLineHtml(S.thread);
  if (el._h === h) return;
  el._h = h;
  el.innerHTML = h;
  const b = $('#uLine');
  if (b) b.onclick = () => usageMenu(b);
}
function usageMenu(btn) {
  const t = S.thread;
  const ids = isTeam(t) ? teamSel(t).ids : [S.pick];
  const items = [];
  for (const id of ids) {
    const a = agentById(id);
    if (!a) continue;
    const p = a.usage.plan || {};
    items.push({ label: `${a.name} · ${provLabel(a.provider)}` });
    const ws = p.windows || [];
    if (!ws.length) items.push({ html: isWeb(a) ? `${p.today || 0} prompts today` : 'No plan numbers yet', sub: esc(p.error || (isWeb(a) ? 'Set a daily limit in Edit account to see a meter.' : 'They show after the first refresh.')), info: true, run() {} });
    for (const w of ws) {
      const used = liveUsed(w);
      items.push({ lead: `<span class="pool-dot ${w.pool || ''}"></span>`, html: `${esc(w.pool ? POOL_NAME[w.pool] + ' · ' + winShort(w) : w.label)} <b class="${used >= 80 ? 'hot-t' : ''}">${used}%</b>`, sub: esc([`${100 - used}% left`, w.resetText || untilText(w.resetsAt)].filter(Boolean).join(' · ')), info: true, run() {} });
    }
  }
  items.push('sep', { lead: icon('refresh'), html: 'Refresh now', run: async () => { await call('usage:refresh'); toast('Plan limits updated.'); } });
  if (!isTeam(t) && !isWeb(agentById(S.pick))) items.push({ lead: icon('gauge'), html: 'Open official usage', run: async () => consoleResult(await call('agent:usageConsole', S.pick)) });
  openMenu(btn, items, { above: true });
}

// ---------- context chips: where, which folder, which branch ----------
S.git = {};
function gitOf(ws) {
  const c = S.git[ws];
  if (!c || (!c.busy && Date.now() - c.t > 15000)) fetchGit(ws);
  return c && c.info;
}
async function fetchGit(ws) {
  if (!ws) return;
  const prev = S.git[ws] || {};
  if (prev.busy) return;
  S.git[ws] = { ...prev, busy: true, t: Date.now() };
  const info = await hive.call('git:info', ws).catch(() => null);
  S.git[ws] = { t: Date.now(), info: info && !info.error ? info : { repo: false } };
  if (S.thread && S.thread.workspace === ws) refreshCtx();
}
const wsName = (ws) => String(ws || '').split(/[\\/]/).filter(Boolean).pop() || ws || 'Folder';

function ctxChipsHtml(t) {
  const g = gitOf(t.workspace);
  const label = !g ? '…' : g.repo ? g.branch || 'detached' : 'No git';
  return `<button class="ctx" id="wsBtn" title="Working folder: ${esc(t.workspace)}">${icon('folder', 14)}<span>${esc(wsName(t.workspace))}</span>${icon('down', 13)}</button>
    <button class="ctx" id="gitBtn" title="${g && g.repo ? esc(g.root) + (g.github ? ' · github.com/' + esc(g.github) : '') : 'Git'}">${icon(g && g.github ? 'github' : 'branch', 14)}<span>${esc(label)}</span>${g && g.changed ? `<i class="dirty" title="${g.changed} changed files">${g.changed}</i>` : ''}${icon('down', 13)}</button>`;
}

function composerBoxHtml(t) {
  const a = agentById(S.pick);
  const team = isTeam(t);
  const busyHere = team ? teamRunning(t) : !!a && workingIn(a, t.id);
  const ph = !S.agents.length ? 'Add an account to start' : team ? 'Describe what the team should build…' : isWeb(a) ? `Message ${a.name}…` : 'How can I help you today?';
  const mode = MODES[modeOf(t)] || MODES.auto_edit;
  return `<div class="composer ${busyHere ? 'busy' : ''} ${team ? 'team' : ''}" id="composer">
    <span class="c-edge"></span><div class="slash-pop" id="slashPop"></div>
    ${team && busyHere ? teamStrip(t) : ''}
    ${S.attach.length ? `<div class="attach-row">${S.attach.map((f, i) => `<span class="file-chip" title="${esc(f)}">${icon('clip', 12)}${esc(baseName(f))}<button data-unattach="${i}" title="Remove">${icon('x', 11)}</button></span>`).join('')}</div>` : ''}
    <textarea id="draft" rows="1" placeholder="${esc(ph)}"></textarea>
    <div class="composer-bar">
      <button class="c-plus" id="plusBtn" title="Attach, skills, team mode">${icon('plus', 15)}</button>
      ${modeSegHtml(t)}
      <button class="mpill" id="modelBtn" title="${team ? 'Members, lead and effort' : 'Account, model and effort'}">${pillHtml(t)}</button>
      <span class="grow"></span>
      ${caveHtml()}
      ${team || isWeb(a) ? '' : `<button class="ctx flat mode-${modeOf(t)}" id="modeBtn" title="${esc(mode[2])}">${icon(mode[1], 13)}<span>${mode[0]}</span>${icon('down', 13)}</button>`}
      ${busyHere ? `<button class="send stop" id="stopBtn" title="Stop">${icon('stop', 14)}</button>` : `<button class="send idle" id="sendBtn" title="Send (Enter)">${icon('up', 16)}</button>`}
    </div></div>`;
}

function composerHtml(t) {
  return `<div class="cwrap" id="cwrap"><div class="ctx-row"><div class="ctx-chips" id="ctxChips">${ctxChipsHtml(t)}</div><span class="grow"></span>
    ${setting('mascots') !== false ? Prism.mascots() : ''}</div>${composerBoxHtml(t)}</div>`;
}

// ---------- welcome stats card ----------
S.st = { tab: 'overview', range: '30d', project: '', more: false, data: null };
const SERIES_COLORS = ['#5b8def', '#9bcf3c', '#9cc0ff', '#f08a4b', '#a78bfa', '#f2b33d', '#4fc3c7', '#e86a92', '#b8bcc4'];
const pct1 = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const shortDay = (k) => new Date(k + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });

function statsShell() {
  const tabs = [['overview', 'Overview'], ['models', 'Models'], ['quotas', 'Quotas']];
  return `<div class="s-tabs">${tabs.map(([k, l]) => `<button data-stab="${k}" class="${S.st.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="s-body" id="sBody">${S.st.data || S.st.tab === 'quotas' ? statsBody() : '<div class="s-load"><span class="mini-spin"></span></div>'}</div>`;
}
async function loadStats() {
  const d = await hive.call('stats:get', { range: S.st.range, project: S.st.project }).catch(() => null);
  if (!d || d.error) return;
  S.st.data = d;
  const b = $('#sBody');
  if (b) b.innerHTML = statsBody();
}
function statsFilters(d) {
  const ranges = [['all', 'All'], ['30d', '30d'], ['7d', '7d']];
  return `<div class="s-filters"><select class="s-proj" id="sProj"><option value="">All Projects</option>${(d.projects || []).map((p) => `<option value="${esc(p)}" ${p === S.st.project ? 'selected' : ''}>${esc(wsName(p))}</option>`).join('')}</select>
    <div class="s-range">${ranges.map(([k, l]) => `<button data-srange="${k}" class="${S.st.range === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>`;
}
function statsBody() {
  const d = S.st.data;
  if (S.st.tab === 'quotas') return quotasHtml();
  if (!d) return '<div class="s-load"><span class="mini-spin"></span></div>';
  if (S.st.tab === 'models') return statsFilters(d) + modelsHtml(d);
  const tile = (k, v, sub) => `<div class="s-tile"><div class="k">${k}</div><div class="v">${v}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
  const max = Math.max(1, ...d.heat.map((x) => x.tok));
  const cells = d.heat.map((x) => {
    const lv = !x.tok ? 0 : Math.min(4, 1 + Math.floor((x.tok / max) * 3.999));
    return `<i class="l${lv}" title="${esc(shortDay(x.day))}: ${fmtTok(x.tok)} tokens"></i>`;
  }).join('');
  const books = d.tokens / 200000;
  const fun = !d.tokens ? 'No tokens counted yet. Send a message and the numbers start here.'
    : books >= 1 ? `You've used ~${Math.round(books).toLocaleString()}× the tokens in The Three-Body Problem.`
      : `You've used about ${Math.max(1, Math.round(books * 100))}% of the tokens in The Three-Body Problem.`;
  return `${statsFilters(d)}<div class="s-grid">
      ${tile('Sessions', d.sessions.toLocaleString())}
      ${tile('Messages', d.messages.toLocaleString())}
      ${tile('Total tokens', fmtTok(d.tokens), `${fmtTok(d.input)} in · ${fmtTok(d.output)} out`)}
      ${tile('Active days', d.activeDays)}
      ${tile('Cache hit rate', pct1(d.cacheRate), 'Claude and Codex report it')}
      ${tile('Favorite model', esc(d.favorite || '—'), d.favorite ? '' : 'No runs yet')}
    </div>
    <div class="heat">${cells}</div>
    <div class="s-fun">${esc(fun)}</div>
    <div class="s-foot">Counts chats saved in Hivemind on this PC, across all ${S.agents.length} linked ${S.agents.length === 1 ? 'account' : 'accounts'}.</div>`;
}
function modelsHtml(d) {
  if (!d.models.length) return '<div class="s-empty">No model usage in this range yet.</div><div class="s-foot">Counts chats saved in Hivemind on this PC.</div>';
  const color = {};
  d.models.forEach((m, i) => (color[m.name] = SERIES_COLORS[i % SERIES_COLORS.length]));
  const W = 640, H = 170, L = 40, B = 22, T = 8;
  const totals = d.series.map((s) => Object.values(s.by).reduce((a, b) => a + b, 0));
  const top = Math.max(1, ...totals);
  const ticks = 4;
  const step = Math.pow(10, Math.floor(Math.log10(top / ticks)));
  const unit = Math.ceil(top / ticks / step) * step;
  const yMax = unit * ticks;
  const n = d.series.length;
  const bw = (W - L - 6) / n;
  const y = (v) => T + (H - T - B) * (1 - v / yMax);
  let bars = '';
  d.series.forEach((s, i) => {
    let acc = 0;
    for (const m of d.models) {
      const v = s.by[m.name] || 0;
      if (!v) continue;
      bars += `<rect x="${(L + i * bw + bw * 0.12).toFixed(1)}" y="${y(acc + v).toFixed(1)}" width="${(bw * 0.76).toFixed(1)}" height="${(y(acc) - y(acc + v)).toFixed(1)}" fill="${color[m.name]}" rx="1.5"><title>${esc(shortDay(s.day))} · ${esc(m.name)}: ${fmtTok(v)}</title></rect>`;
      acc += v;
    }
  });
  const pts = totals.map((v, i) => [L + i * bw + bw / 2, y(v)]);
  const path = pts.map((p, i) => (i ? `L${p[0].toFixed(1)} ${p[1].toFixed(1)}` : `M${p[0].toFixed(1)} ${p[1].toFixed(1)}`)).join(' ');
  const peak = totals.indexOf(top);
  const grid = Array.from({ length: ticks + 1 }, (_, k) => `<line x1="${L}" x2="${W}" y1="${y(unit * k)}" y2="${y(unit * k)}" class="gl"/><text x="${L - 6}" y="${y(unit * k) + 3}" text-anchor="end">${fmtTok(unit * k)}</text>`).join('');
  const every = Math.max(1, Math.round(n / 7));
  const xl = d.series.map((s, i) => (i % every ? '' : `<text x="${L + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(shortDay(s.day))}</text>`)).join('');
  const rows = (S.st.more ? d.models : d.models.slice(0, 6)).map((m) => `<div class="m-row"><i style="background:${color[m.name]}"></i><span class="nm">${esc(m.name)}</span>
    <span class="io">${fmtTok(m.input)} in · ${fmtTok(m.output)} out${m.cached ? ` · ${Math.round(m.cacheRate * 100)}% cache` : ''}</span><b>${(m.share * 100).toFixed(1)}%</b></div>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}">${grid}${bars}<path d="${path}" class="tl"/>${top > 0 ? `<circle cx="${pts[peak][0]}" cy="${pts[peak][1]}" r="3.5" class="pk"/>` : ''}${xl}</svg>
    <div class="m-rows">${rows}</div>
    ${d.models.length > 6 ? `<button class="s-more" data-smore="1">${S.st.more ? 'Show less' : `Show ${d.models.length - 6} more`}</button>` : ''}
    <div class="s-foot">Counts chats saved in Hivemind on this PC.</div>`;
}
function quotasHtml() {
  const rows = S.agents.map((a) => {
    const p = a.usage.plan || {};
    const ws = p.windows || [];
    const peak = ws.length ? Math.max(...ws.map(liveUsed)) : null;
    const st = a.state === 'limited' || peak >= 100 ? ['At limit', 'bad'] : peak >= (setting('warnPct') || 80) ? ['Running low', 'warn'] : peak == null ? ['No data', ''] : ['Healthy', 'ok'];
    const bars = ws.slice(0, 4).map((w) => {
      const used = liveUsed(w);
      return `<div class="q-win"><div class="q-l"><span>${esc(w.pool ? `${POOL_NAME[w.pool]} · ${winShort(w)}` : w.label)}</span><span class="${used >= 90 ? 'hot-t' : ''}">${100 - used}% · ${esc(w.resetText || untilText(w.resetsAt) || '')}</span></div>
        <div class="q-bar"><span class="${used >= 100 ? 'full' : used >= 80 ? 'hot' : ''}" style="width:${Math.max(0, 100 - used)}%"></span></div></div>`;
    }).join('');
    return `<div class="q-acc"><div class="q-h">${avatar(a, 'sm')}<span class="n">${esc(a.name)}</span><span class="faint">${esc(PROV_TAG[a.provider] || provLabel(a.provider))}</span><span class="grow"></span><span class="q-st ${st[1]}">${st[0]}</span></div>
      ${bars || `<div class="q-none">${esc(isWeb(a) ? `${p.today || 0} prompts today` : p.error || 'Plan numbers show after the first refresh.')}</div>`}</div>`;
  }).join('');
  return `<div class="q-head"><span>Plan quota remaining</span><span class="grow"></span><button class="btn sm ghost" data-qrefresh="1">${icon('refresh', 13)}Refresh</button></div>
    <div class="q-list">${rows || '<div class="s-empty">No accounts linked yet.</div>'}</div>`;
}

// ---------- Expo dev server ----------
// When a terminal in this chat prints an exp:// link, show its QR code above the input, so
// Expo Go on a phone can scan it. The QR picture is kept so redraws do not flicker.
S.expoQr = { url: '', svg: '' };
function expoHtml(t) {
  const x = t && t.expo;
  if (!x || !x.url) return '';
  const qr = S.expoQr.url === x.url ? S.expoQr.svg : '';
  const lan = /^exps?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|localhost)/.test(x.url);
  return `<div class="expo-card"><div class="expo-qr ${qr ? 'ready' : ''}" id="expoQr">${qr}</div>
    <div class="expo-tx"><b>Your app is ready in Expo Go</b><span>Scan this with your phone's camera.${lan ? ' The phone needs to be on the same Wi-Fi.' : ''}</span>
      <code title="${esc(x.url)}">${esc(x.url)}</code>
      <div class="expo-btns"><button class="btn sm" data-expocopy>${icon('copy', 12)}Copy link</button><button class="btn sm ghost" data-expohide>Hide</button></div></div></div>`;
}
async function paintExpo() {
  const slot = $('#expoSlot');
  const t = S.thread;
  if (!slot || !t) return;
  const x = t.expo;
  if (!x || !x.url) { slot.innerHTML = ''; return; }
  if (!slot.querySelector('.expo-card')) slot.innerHTML = expoHtml(t);
  const c = slot.querySelector('[data-expocopy]');
  if (c) c.onclick = () => copyText(x.url, c);
  const h = slot.querySelector('[data-expohide]');
  if (h) h.onclick = () => { call('thread:expo', { id: t.id, url: '' }).catch(() => {}); t.expo = null; slot.innerHTML = ''; };
  if (S.expoQr.url === x.url) return;
  const q = await call('remote:qr', x.url).catch(() => null);
  if (!q || !q.d || !S.thread || !S.thread.expo || S.thread.expo.url !== x.url) return;
  const pad = 2;
  const n = q.n + pad * 2;
  S.expoQr = { url: x.url, svg: `<svg viewBox="${-pad} ${-pad} ${n} ${n}" shape-rendering="crispEdges"><rect x="${-pad}" y="${-pad}" width="${n}" height="${n}" fill="#fff"/><path d="${q.d}" fill="#0b0c10"/></svg>` };
  const box = $('#expoQr');
  if (box) { box.innerHTML = S.expoQr.svg; box.classList.add('ready'); }
}
// "Start in terminal" on a command an AI suggested: run it in a new terminal of this chat.
function runSuggested(command) {
  const t = S.thread;
  if (!t || !command) return;
  S.cp.open = true;
  S.cp.tab = 'term';
  localStorage.setItem('cpOpen', '1');
  localStorage.setItem('cpTab', 'term');
  drawPanel(true);
  const u = newTerm();
  if (u) runLine(u, command);
}

function renderChat() {
  const t = S.thread;
  if (!t) return;
  const draft = $('#draft') ? $('#draft').value : '';
  const empty = !t.messages.length;
  const team = isTeam(t);
  document.body.dataset.scene = empty ? 'welcome' : 'chat';
  setTop(empty ? `<span class="grow"></span>${searchBtn()}${cpButtons()}` : `<span class="title" id="ctitle" title="Double-click to rename">${esc(t.title)}</span><span class="grow"></span>
    ${searchBtn()}${cpButtons()}<button class="icon-btn" id="chatMore" title="Chat options">${icon('more', 15)}</button>`, !empty);
  cpWire();
  wireTop();
  if (empty) {
    const words = (team ? `What should the team build, ${userName()}?` : `What's up next, ${userName()}?`).split(' ');
    main().innerHTML = `<div class="chat-split"><div class="welcome ${team ? 'team' : ''}"><div class="w-top"><div class="col wide">
      <h1 class="greet"><span class="mark">${icon(team ? 'team' : 'logo', 22)}</span>${words.map((w, i) => `<span class="w" style="--i:${i}">${esc(w)}</span>`).join(' ')}</h1>
      <div class="scard" id="scard">${statsShell()}</div></div></div>
      <div class="composer-area"><div class="col"><div id="expoSlot">${expoHtml(t)}</div>${composerHtml(t)}<div class="status-line" id="usageLine"></div></div></div></div><aside class="cpanel" id="cpanel"></aside></div>`;
    main().onclick = async (e) => {
      const tb = e.target.closest('[data-stab]');
      if (tb) { S.st.tab = tb.dataset.stab; $$('#scard .s-tabs button').forEach((b) => b.classList.toggle('on', b === tb)); $('#sBody').innerHTML = statsBody(); return; }
      const rg = e.target.closest('[data-srange]');
      if (rg) { S.st.range = rg.dataset.srange; $$('[data-srange]').forEach((b) => b.classList.toggle('on', b === rg)); loadStats(); return; }
      if (e.target.closest('[data-smore]')) { S.st.more = !S.st.more; $('#sBody').innerHTML = statsBody(); return; }
      const q = e.target.closest('[data-qrefresh]');
      if (q) { q.classList.add('spinning'); try { await call('usage:refresh'); } finally { q.classList.remove('spinning'); } if (S.st.tab === 'quotas') $('#sBody').innerHTML = statsBody(); }
    };
    main().onchange = (e) => { if (e.target.id === 'sProj') { S.st.project = e.target.value; loadStats(); } };
    loadStats();
  } else {
    main().innerHTML = `<div class="chat-split"><div class="chat"><div class="scroll" id="scroll"><div class="col"><div class="msgs">${t.messages.map(msgHtml).join('')}</div></div></div>
      <div class="composer-area"><div class="col"><div id="expoSlot">${expoHtml(t)}</div>${composerHtml(t)}<div class="status-line" id="usageLine"></div></div></div></div><aside class="cpanel" id="cpanel"></aside></div>`;
    main().onclick = (e) => {
      const rn = e.target.closest('[data-run]');
      if (rn) { runSuggested(rn.dataset.run); return; }
      const cp = e.target.closest('[data-copy]');
      if (cp) { const m = S.thread.messages.find((x) => x.id === cp.dataset.copy); if (m) copyText(m.text || '', cp); return; }
      const cc = e.target.closest('[data-codecopy]');
      if (cc) { const c = cc.closest('pre').querySelector('code'); copyText(c ? c.textContent : '', cc); return; }
      const g = e.target.closest('[data-goto]');
      if (g) { const el = document.querySelector(`[data-mid="${g.dataset.goto}"]`); if (el) { el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } return; }
      const n = e.target.closest('[data-note]');
      if (n) { openNote(n.dataset.note); return; }
      const im = e.target.closest('.m-img[data-img]');
      if (im) { openPic(im.dataset.img); return; }
      const of = e.target.closest('[data-openfile]');
      if (of) { const r = S.media[mediaKey(of.dataset.openfile)] || {}; call('shell:openPath', r.path || absPath(of.dataset.openfile)); return; }
      const sf = e.target.closest('[data-showfile]');
      if (sf) { call('shell:showItem', absPath(sf.dataset.showfile)); return; }
      const w = e.target.closest('[data-wiki]');
      if (w) openNote(w.dataset.wiki);
    };
  }
  if (enterIfNew('chat:' + t.id + (empty ? ':w' : '')) && !empty) {
    // Otherwise every later update of a message would play its fade-in again.
    const ch = main().firstElementChild;
    setTimeout(() => ch && ch.classList.remove('enter'), 700);
  } else if (!empty) main().firstElementChild.classList.remove('enter');
  const comp = $('#composer');
  if (comp) comp._h = composerBoxHtml(t);
  const chips0 = $('#ctxChips');
  if (chips0) chips0._h = ctxChipsHtml(t);
  wireComposer(t);
  paintExpo();
  syncMascots();
  const ct = $('#ctitle');
  if (ct) ct.ondblclick = renameThread;
  const cm = $('#chatMore');
  if (cm) cm.onclick = () => openMenu(cm, [
    { lead: icon('pin'), html: (S.threads.find((x) => x.id === t.id) || {}).pinned ? 'Unpin' : 'Pin to top', run: () => call('thread:update', { id: t.id, patch: { pinned: !(S.threads.find((x) => x.id === t.id) || {}).pinned } }) },
    { lead: icon('edit'), html: 'Rename', run: renameThread },
    { lead: icon('copy'), html: 'Duplicate', run: async () => { const n = await call('thread:duplicate', t.id); openThread(n.id); } },
    { lead: icon('folder'), html: 'Open working folder', sub: esc(t.workspace), run: () => call('shell:openPath', t.workspace) },
    'sep',
    { lead: icon('trash'), html: 'Delete chat', run: async () => { if (await confirmBox('Delete this chat?', 'Anything saved to the brain stays.')) { await call('thread:delete', t.id); go('overview'); } } },
  ]);
  const d = $('#draft');
  d.value = draft;
  autoGrow(d);
  syncSend();
  d.focus();
  applyAccent();
  refreshUsageLine();
  drawPanel();
  hydrateMedia();
  scrollBottom();
}

async function copyText(text, btn) {
  try { await call('clip:write', text); } catch { return; }
  if (!btn) return toast('Copied.');
  btn.classList.add('copied');
  const was = btn.innerHTML;
  btn.innerHTML = btn.classList.contains('code-copy') ? 'Copied' : icon('check', 13);
  setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = was; }, 1400);
}

function syncSend() {
  const d = $('#draft');
  const b = $('#sendBtn');
  if (b && d) b.classList.toggle('idle', !d.value.trim());
}

// ---------- slash menu ----------
const SL = { items: [], sel: 0, open: false };
async function caps(id, ws) {
  const k = `${id}|${ws}`;
  const c = S.caps[k];
  if (c && Date.now() - c.t < 60000) return c.items;
  const r = await call('abilities:scan', { id, workspace: ws });
  S.caps[k] = { t: Date.now(), items: r.items || [] };
  return S.caps[k].items;
}
const SL_ICON = { skill: 'sparkle', command: 'slash', workflow: 'map', agent: 'accounts' };
async function updateSlash() {
  const d = $('#draft');
  const pop = $('#slashPop');
  if (!d || !pop || !S.thread) return;
  const m = /^\/([\w:.-]*)$/.exec(d.value);
  if (!m || isTeam(S.thread) || !S.pick) { closeSlash(); return; }
  const items = (await caps(S.pick, S.thread.workspace)).filter((x) => SL_ICON[x.kind]);
  const q = m[1].toLowerCase();
  SL.items = items.filter((x) => x.name.toLowerCase().includes(q)).sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 8);
  SL.sel = Math.min(SL.sel, Math.max(0, SL.items.length - 1));
  SL.open = true;
  pop.innerHTML = SL.items.length
    ? `<div class="sp-head">Skills and commands · ${esc((agentById(S.pick) || {}).name || '')}</div>` + SL.items.map((x, i) => `<button class="sp-item ${i === SL.sel ? 'on' : ''}" data-si="${i}">${icon(SL_ICON[x.kind], 14)}<span class="nm">/${esc(x.name)}${x.args ? ` <span class="faint">${esc(x.args)}</span>` : ''}</span><span class="ds">${esc(x.desc || x.kind)}</span><span class="kd">${esc(x.kind)}</span></button>`).join('')
    : `<div class="sp-empty">No skills or commands found for this account. Add them in the CLI the usual way (for example <code>~/.claude/skills</code>) and they show up here.</div>`;
  pop.classList.add('show');
  pop.onmousedown = (e) => { const b = e.target.closest('[data-si]'); if (b) { e.preventDefault(); pickSlash(+b.dataset.si); } };
}
function closeSlash() { SL.open = false; const p = $('#slashPop'); if (p) p.classList.remove('show'); }
function pickSlash(i) {
  const it = SL.items[i];
  if (!it) return;
  const d = $('#draft');
  d.value = `/${it.name} `;
  d.focus();
  closeSlash();
  syncSend();
}

// ---------- attachments ----------
function addAttach(paths) {
  for (const p of paths) if (p && !S.attach.includes(p)) S.attach.push(p);
  refreshComposer();
}
async function pasteImage(file) {
  const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  const r = await call('attach:saveImage', { data, ext: (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg') });
  addAttach([r.path]);
}

function teamMenu(btn, t) {
  const sel = teamSel(t);
  openMenu(btn, [
    { label: 'Who works on this' },
    ...S.agents.map((a) => ({
      lead: avatar(a, 'sm'),
      html: esc(a.name),
      sub: `${esc(provLabel(a.provider))} · ${STATE_LABEL[a.state]}${planShort(a)}`,
      checked: sel.ids.includes(a.id),
      run: () => {
        if (sel.ids.includes(a.id)) sel.ids = sel.ids.filter((x) => x !== a.id); else sel.ids.push(a.id);
        refreshComposer();
        teamMenu($('#teamBtn'), t);
      },
    })),
    'sep',
    { label: 'Lead (plans and reviews)' },
    ...sel.ids.map((id) => agentById(id)).filter(Boolean).map((a) => ({
      lead: icon('crown'), html: esc(a.name), checked: a.id === sel.lead,
      run: () => { sel.lead = a.id; refreshComposer(); },
    })),
  ], { above: true });
}

function planShort(a) {
  const w = ((a.usage.plan || {}).windows || [])[0];
  return w ? ` · ${Math.round(w.used)}% of ${w.label.replace(/ limit$/, '')}` : '';
}

// ---------- model popover: every linked account, its model, and effort ----------
S.models = {};
function placeMenu(m, anchor, above) {
  const r = anchor.getBoundingClientRect();
  const mh = m.offsetHeight;
  const mw = m.offsetWidth;
  const up = above ? r.top - mh - 8 > 8 : r.bottom + mh > window.innerHeight - 8;
  m.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.left)) + 'px';
  m.style.top = Math.max(8, up ? r.top - mh - 8 : r.bottom + 6) + 'px';
  m.style.transformOrigin = up ? 'bottom left' : 'top left';
}
function openPanel(anchor, draw, onClick, cls) {
  const m = $('#menu');
  m.className = `menu panel ${cls || ''}`;
  m.innerHTML = draw();
  void m.offsetWidth;
  m.classList.add('show');
  placeMenu(m, anchor, true);
  m.onclick = onClick;
  // The anchor may be redrawn while the panel is open; follow the new one.
  const anc = () => (anchor.isConnected ? anchor : (anchor.id && $('#' + anchor.id)) || anchor);
  return { redraw() { m.innerHTML = draw(); placeMenu(m, anc(), true); }, el: m };
}
const closeMenuPanel = () => { const m = $('#menu'); m.classList.remove('show'); setTimeout(() => { if (!m.classList.contains('show')) m.className = 'menu'; }, 200); };

async function agentModels(a) {
  const p = S.providers.find((x) => x.id === a.provider) || {};
  if (!S.models[a.id] || !S.models[a.id].models) S.models[a.id] = await hive.call('models:list', a.id).catch(() => null);
  return (S.models[a.id] && S.models[a.id].models) || p.models || [];
}

function modelPop(btn) {
  const t = S.thread;
  const P = { view: 'main', agent: null, list: [] };
  const msel = (id) => selFor(S.threadId, id);
  const back = (label) => `<button class="pm-back" data-back="1">${icon('back', 13)}<span>${esc(label)}</span></button>`;
  const modelName = (a) => {
    const c = cfgAgent(a.id) || {};
    const m = msel(a.id).model || c.model;
    const info = m && S.models[a.id] && S.models[a.id].info && S.models[a.id].info[m];
    return isWeb(a) ? provLabel(a.provider) : info ? info.name : m || `${PROV_TAG[a.provider] || provLabel(a.provider)} default`;
  };
  const tagOf = (a) => {
    const ws = (a.usage.plan || {}).windows || [];
    const peak = ws.length ? Math.max(...ws.map(liveUsed)) : null;
    return a.state === 'limited' ? '<span class="pm-tag bad">At limit</span>' : a.state === 'working' ? `<span class="pm-tag live">${isWeb(a) ? 'Busy' : (a.runs || 1) > 1 ? `${a.runs} chats` : 'Working'}</span>`
      : isWeb(a) && a.signedIn === false ? '<span class="pm-tag">Sign in</span>' : peak != null ? `<span class="pm-tag ${peak >= (setting('warnPct') || 80) ? 'hot' : ''}">${peak}%</span>` : '';
  };
  // Small dot scale for one member's effort (team view).
  const dots = (a) => {
    const lv = effortLevels(a, msel(a.id).model);
    if (!lv.length) return '<span class="ed off" title="This model sets its own effort">Auto</span>';
    const cur = liveEffort(a.id);
    const all = ['', ...lv];
    const ci = all.indexOf(cur);
    return `<span class="ed" data-eagent="${a.id}">${all.map((e, i) => `<i data-ei="${i}" class="${i <= ci ? 'on' : ''} ${i === ci ? 'cur' : ''}" title="${esc(e ? EFFORT_NAME[e] : 'Auto (CLI default)')}"></i>`).join('')}<b>${esc(EFFORT_SHORT[cur])}</b></span>`;
  };
  const segHtml = (team) => `<div class="pm-seg ${team ? 'is-team' : ''}"><span class="ms-ind"></span>
      <button data-mode="solo" class="${team ? '' : 'on'}">${icon('chat', 14)}<span><b>Solo</b><small>One account answers</small></span></button>
      <button data-mode="team" class="${team ? 'on' : ''}">${icon('team', 14)}<span><b>Team</b><small>Lead plans, all build</small></span></button></div>`;
  const soloView = () => {
    const rows = S.agents.map((a) => {
      const on = a.id === S.pick;
      return `<div class="pm-row ${on ? 'on' : ''} ${a.state === 'limited' ? 'dim' : ''}" data-acc="${a.id}" role="button" tabindex="0">
        <span class="pm-logo">${avatar(a, 'sm')}<i class="pm-st ${a.state}"></i></span>
        <span class="pm-txt"><span class="pm-n">${esc(modelName(a))}</span><span class="pm-who">${esc(a.name)}</span></span>${tagOf(a)}
        ${on ? `<span class="pm-ck">${icon('check', 13)}</span>` : ''}
        ${!isWeb(a) && a.provider !== 'custom' ? `<button class="pm-more" data-models="${a.id}" title="Choose ${esc(a.name)}'s model">${icon('right', 12)}</button>` : ''}</div>`;
    }).join('') || '<div class="pm-empty">No accounts linked yet.</div>';
    const a = agentById(S.pick);
    const lv = effortLevels(a, a ? msel(a.id).model : '');
    const all = ['', ...lv];
    const cur = a ? liveEffort(a.id) : '';
    const ci = Math.max(0, all.indexOf(cur));
    const off = !a || !lv.length;
    const pos = off ? 0 : ci / (all.length - 1);
    const eff = off
      ? `<div class="pm-effort off"><div class="pe-h"><span>${icon('brain', 13)}Reasoning effort</span><span class="pe-v">Automatic</span></div><div class="pe-note">${a ? `${esc(modelName(a))} sets its own effort.` : 'Pick an account.'}</div></div>`
      : `<div class="pm-effort"><div class="pe-h"><span>${icon('brain', 13)}Reasoning effort</span><span class="pe-v" style="--k:${pos}">${esc(cur ? EFFORT_NAME[cur] : 'Auto')}</span></div>
        <div class="pe-track" id="peTrack" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="${all.length - 1}" aria-valuenow="${ci}" aria-valuetext="${esc(cur ? EFFORT_NAME[cur] : 'Auto')}" style="--p:${pos}">
          <span class="pe-rail"></span><span class="pe-fill"></span>
          ${all.map((e, i) => `<span class="pe-stop ${i <= ci ? 'on' : ''}" style="--x:${i / (all.length - 1)}"></span>`).join('')}
          <span class="pe-knob"></span></div>
        <div class="pe-lbls">${all.map((e, i) => `<button class="${i === ci ? 'on' : ''}" data-eidx="${i}" style="--x:${i / (all.length - 1)}">${esc(EFFORT_SHORT[e])}</button>`).join('')}</div>
        <div class="pe-note">${all.length - 1} levels for ${esc(modelName(a))}. Higher thinks longer and uses more of the plan.</div></div>`;
    return `${segHtml(false)}<div class="pm-h">Account and model</div><div class="pm-list">${rows}</div>${eff}`;
  };
  const teamView = () => {
    const sel = teamSel(t);
    const rows = S.agents.map((a) => {
      const inTeam = sel.ids.includes(a.id);
      const lead = sel.lead === a.id;
      return `<div class="pm-row tm ${inTeam ? 'in' : ''} ${a.state === 'limited' ? 'dim' : ''}" data-member="${a.id}" role="button" tabindex="0">
        <span class="pm-box">${inTeam ? icon('check', 11) : ''}</span>
        <span class="pm-logo">${avatar(a, 'sm')}<i class="pm-st ${a.state}"></i></span>
        <span class="pm-txt"><span class="pm-n">${esc(a.name)}${lead ? ' <em class="lead-t">Lead</em>' : ''}</span><span class="pm-who">${esc(modelName(a))}</span></span>
        ${inTeam ? dots(a) : tagOf(a)}
        ${inTeam ? `<button class="pm-crown ${lead ? 'on' : ''}" data-crown="${a.id}" title="${lead ? 'Lead: plans and reviews' : 'Make lead'}">${icon('crown', 13)}</button>` : ''}
        ${!isWeb(a) && a.provider !== 'custom' ? `<button class="pm-more" data-models="${a.id}" title="Choose ${esc(a.name)}'s model">${icon('right', 12)}</button>` : ''}</div>`;
    }).join('');
    return `${segHtml(true)}<div class="pm-h">Members <span>${sel.ids.length} picked · dots set each one's effort</span></div><div class="pm-list">${rows}</div>`;
  };
  const mainView = () => `${isTeam(t) ? teamView() : soloView()}
      <div class="pm-sep"></div>
      <button class="pm-act" data-act="usage">${icon('gauge', 14)}<span>View usage</span>${icon('right', 12)}</button>`;
  const modelsView = () => {
    const a = agentById(P.agent) || {};
    const c = cfgAgent(P.agent) || {};
    const ms = msel(P.agent);
    const info = (S.models[a.id] && S.models[a.id].info) || {};
    const lvText = (lv) => (lv && lv.length ? `${EFFORT_NAME[lv[0]]} to ${EFFORT_NAME[lv[lv.length - 1]]}` : 'Effort automatic');
    const row = (val, label, sub) => `<button class="pm-row ${ms.model === val ? 'on' : ''}" data-model="${esc(val)}"><span class="pm-txt"><span class="pm-n">${esc(label)}</span>${sub ? `<span class="pm-who">${sub}</span>` : ''}</span>${ms.model === val ? `<span class="pm-ck">${icon('check', 13)}</span>` : ''}</button>`;
    const pools = a.provider === 'antigravity';
    let list = P.list.map((x) => {
      const i = info[x];
      if (i) return row(x, i.name, `${esc(i.desc || x)}<span class="pm-lv">${icon('brain', 11)}${esc(lvText(i.efforts))}</span>`);
      return row(x, x, pools ? esc(`${POOL_NAME[poolOf(x) || 'gemini']} pool`) : '');
    });
    if (P.loading) list = ['<div class="pm-empty"><span class="mini-spin"></span></div>'];
    return `${back(a.name || 'Back')}<div class="pm-list tall">${row('', 'Account default', esc(c.model || 'Whatever the CLI picks'))}${list.join('')}
      <button class="pm-row" data-model-other="1"><span class="pm-txt"><span class="pm-n">Other model…</span><span class="pm-who">Type any name the CLI accepts</span></span></button></div>`;
  };
  const draw = () => (P.view === 'models' ? modelsView() : mainView());
  const after = () => { closeMenuPanel(); refreshComposer(); };
  const soft = () => { refreshComposer(); ctl.redraw(); };
  const setIdx = (i) => {
    const a = agentById(S.pick);
    const all = ['', ...effortLevels(a, msel(a.id).model)];
    const k = Math.max(0, Math.min(all.length - 1, i));
    if (liveEffort(a.id) !== all[k]) { setEffort(a.id, all[k]); ctl.redraw(); const tr = $('#peTrack'); if (tr) tr.focus(); }
  };
  const ctl = openPanel(btn, draw, async (e) => {
    if (e.target.closest('[data-back]')) { P.view = 'main'; return ctl.redraw(); }
    const mm = e.target.closest('[data-models]');
    if (mm) {
      e.stopPropagation();
      P.view = 'models';
      P.agent = mm.dataset.models;
      const a = agentById(P.agent);
      P.loading = !(S.models[a.id] && S.models[a.id].models);
      ctl.redraw();
      P.list = await agentModels(a);
      P.loading = false;
      if (P.view === 'models') ctl.redraw();
      return;
    }
    const mo = e.target.closest('[data-mode]');
    if (mo) {
      const team = mo.dataset.mode === 'team';
      if (team && S.agents.length < 2) { toast('Team mode needs at least two accounts.', true); return; }
      if (team === isTeam(t)) return;
      S.teamMode[t.id] = team;
      if (!t.messages.length) { closeMenuPanel(); return renderChat(); }
      return soft();
    }
    const ei = e.target.closest('[data-ei]');
    if (ei) {
      e.stopPropagation();
      const id = ei.closest('[data-eagent]').dataset.eagent;
      const all = ['', ...effortLevels(agentById(id), msel(id).model)];
      setEffort(id, all[+ei.dataset.ei] || '');
      return soft();
    }
    const cr = e.target.closest('[data-crown]');
    if (cr) { e.stopPropagation(); teamSel(t).lead = cr.dataset.crown; return soft(); }
    const mem = e.target.closest('[data-member]');
    if (mem) {
      const sel = teamSel(t);
      const id = mem.dataset.member;
      if (sel.ids.includes(id)) { if (sel.ids.length <= 2) return toast('A team needs at least two accounts.', true); sel.ids = sel.ids.filter((x) => x !== id); } else sel.ids.push(id);
      return soft();
    }
    const lb = e.target.closest('[data-eidx]');
    if (lb) { setIdx(+lb.dataset.eidx); return refreshComposer(); }
    const acc = e.target.closest('[data-acc]');
    if (acc) {
      S.pick = acc.dataset.acc;
      S.teamMode[t.id] = false;
      return soft();
    }
    const md = e.target.closest('[data-model]');
    if (md) {
      msel(P.agent).model = md.dataset.model;
      if (!isTeam(t)) S.pick = P.agent;
      P.view = 'main';
      return soft();
    }
    if (e.target.closest('[data-model-other]')) {
      const a = agentById(P.agent) || {};
      closeMenuPanel();
      const v = await askBox('Model name', msel(P.agent).model || (cfgAgent(P.agent) || {}).model || '', a.provider === 'antigravity' ? 'Run agy models to see the exact names' : 'For example gpt-6.2-sol, opus or claude-sonnet-5.5');
      if (v != null) { msel(P.agent).model = v.trim(); if (!isTeam(t)) S.pick = P.agent; refreshComposer(); }
      return;
    }
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'usage') { closeMenuPanel(); setTimeout(() => usageMenu($('#modelBtn')), 0); }
  }, 'pop-model');
  requestAnimationFrame(() => { const s = $('.pm-seg', ctl.el); if (s) s.classList.add('ready'); });
  // Effort slider: click, drag or arrow keys.
  ctl.el.onmousedown = (e) => {
    const tr = e.target.closest('#peTrack');
    if (!tr) return;
    e.preventDefault();
    const a = agentById(S.pick);
    const n = effortLevels(a, msel(a.id).model).length;
    const setAt = (x) => {
      const r = $('#peTrack').getBoundingClientRect();
      setIdx(Math.round(Math.max(0, Math.min(1, (x - r.left) / r.width)) * n));
    };
    setAt(e.clientX);
    const mv = (ev) => setAt(ev.clientX);
    const up = () => { document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); refreshComposer(); };
    document.addEventListener('mousemove', mv);
    document.addEventListener('mouseup', up);
  };
  ctl.el.onkeydown = (e) => {
    if (!e.target.closest('#peTrack')) return;
    const a = agentById(S.pick);
    const all = ['', ...effortLevels(a, msel(a.id).model)];
    const i = all.indexOf(liveEffort(a.id));
    const k = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: all.length - 1 }[e.key];
    if (k == null) return;
    e.preventDefault();
    setIdx(k);
    refreshComposer();
  };
}

// ---------- context chip menus ----------
function envMenu(btn) {
  const sys = S.sys || {};
  openMenu(btn, [
    { label: 'Where agents run' },
    { lead: icon('monitor'), html: 'This Computer', sub: esc(`${sys.host || 'This PC'} · your own sign-ins and tools`), checked: true, info: true, run() {} },
    'sep',
    { lead: icon('terminal'), html: 'Open the shared terminal', sub: 'Every command any account runs', run: () => go('terminal') },
    { lead: icon('folder'), html: 'Open working folder', sub: esc(S.thread.workspace), run: () => call('shell:openPath', S.thread.workspace) },
  ], { above: true });
}

async function setWorkspace(p) {
  const t = S.thread;
  if (!t || !p) return;
  await call('thread:update', { id: t.id, patch: { workspace: p } });
  t.workspace = p;
  refreshComposer();
}

function wsMenu(btn) {
  const t = S.thread;
  const recent = [...new Set([t.workspace, ...S.threads.map((x) => x.workspace), S.config.defaultWorkspace].filter(Boolean))].slice(0, 7);
  const gh = S.github || {};
  openMenu(btn, [
    { label: 'Working folder' },
    ...recent.map((p) => ({ lead: icon('folder'), html: esc(wsName(p)), sub: esc(p), checked: p === t.workspace, run: () => setWorkspace(p) })),
    'sep',
    { lead: icon('plus'), html: 'Choose a folder…', run: async () => setWorkspace(await call('dialog:pickFolder', 'Working folder for this chat')) },
    { lead: icon('github'), html: gh.signedIn ? 'Clone from GitHub…' : 'Connect GitHub to clone…', sub: gh.signedIn ? `@${esc(gh.login)}` : '', run: () => (gh.signedIn ? cloneDialog() : githubConnect()) },
    { lead: icon('external'), html: 'Open in file manager', run: () => call('shell:openPath', t.workspace) },
  ], { above: true });
}

function gitMenu(btn) {
  const t = S.thread;
  const ws = t.workspace;
  const g = (S.git[ws] || {}).info;
  const gh = S.github || {};
  const refresh = () => { S.git[ws] = null; fetchGit(ws); };
  if (!g || !g.repo) {
    return openMenu(btn, [
      { label: 'Git' },
      { html: 'This folder is not a git repository', sub: g && g.noGit ? 'git is not installed' : esc(wsName(ws)), info: true, run() {} },
      'sep',
      ...(g && g.noGit ? [] : [{ lead: icon('branch'), html: 'Start git here', sub: 'git init', run: async () => { await call('git:init', ws); refresh(); toast('Git started in this folder.'); } }]),
      { lead: icon('github'), html: gh.signedIn ? 'Clone from GitHub…' : 'Connect GitHub…', run: () => (gh.signedIn ? cloneDialog() : githubConnect()) },
    ], { above: true });
  }
  const branchItems = g.branches.slice(0, 10).map((b) => ({
    lead: icon('branch'), html: esc(b), checked: b === g.branch,
    run: async () => { if (b === g.branch) return; const r = await call('git:checkout', { cwd: ws, branch: b }); S.git[ws] = { t: Date.now(), info: r }; refreshCtx(); toast(`Switched to ${b}.`); },
  }));
  const gh2 = g.github;
  openMenu(btn, [
    { label: `Branches · ${g.changed ? `${g.changed} changed ${g.changed === 1 ? 'file' : 'files'}` : 'clean'}` },
    ...branchItems,
    { lead: icon('plus'), html: 'New branch…', run: async () => {
      const name = await askBox('New branch', '', `Made from ${g.branch}. Agents commit on it.`);
      if (!name || !name.trim()) return;
      const r = await call('git:checkout', { cwd: ws, branch: name.trim(), create: true });
      S.git[ws] = { t: Date.now(), info: r };
      refreshCtx();
      toast(`On new branch ${name.trim()}.`);
    } },
    'sep',
    ...(gh2 ? [
      { lead: icon('github'), html: 'Open on GitHub', sub: esc(gh2), run: () => call('shell:openExternal', `https://github.com/${gh2}/tree/${encodeURIComponent(g.branch)}`) },
      { lead: icon('external'), html: 'Open a pull request', sub: `${esc(g.branch)} → default branch`, run: () => call('shell:openExternal', `https://github.com/${gh2}/compare/${encodeURIComponent(g.branch)}?expand=1`) },
      { lead: icon('sparkle'), html: 'Ask the agent to push and open a PR', run: () => { const d = $('#draft'); d.value = `Commit the current changes on a new branch if needed, push it to GitHub and open a pull request with gh. Give me the link.`; autoGrow(d); syncSend(); d.focus(); } },
    ] : [{ html: 'No GitHub remote', sub: esc(g.remote || 'origin is not set'), info: true, run() {} }]),
    { lead: icon('refresh'), html: 'Refresh', run: refresh },
  ], { above: true });
}

function plusMenu(btn) {
  const t = S.thread;
  openMenu(btn, [
    { lead: icon('clip'), html: 'Attach files or images', sub: 'Or drop them on the text box', run: async () => addAttach(await call('attach:pick')) },
    { lead: icon('slash'), html: 'Skills and commands', sub: 'From this account\'s install', run: () => { const d = $('#draft'); d.value = '/'; d.focus(); updateSlash(); } },
    { lead: icon('team'), html: 'Team mode', sub: 'Several accounts on one request', checked: isTeam(t), run: () => {
      if (!isTeam(t) && S.agents.length < 2) return toast('Team mode needs at least two accounts.', true);
      S.teamMode[t.id] = !isTeam(t);
      t.messages.length ? refreshComposer() : renderChat();
    } },
    { lead: icon('caveman'), html: 'Reply style', sub: `${CAVE[setting('caveman') || 'full'][0]} · saves tokens`, run: () => setTimeout(() => caveMenu($('#caveBtn') || btn), 0) },
    { lead: icon('note'), html: 'New brain note', run: newNote },
  ], { above: true });
}

function modeMenu(btn) {
  const t = S.thread;
  const c = cfgAgent(S.pick) || {};
  const cur = modeOf(t);
  openMenu(btn, [
    { label: 'Permissions for this chat' },
    ...Object.entries(MODES).map(([k, [label, ic, desc]]) => ({ lead: icon(ic), html: `${label}${k === (c.approval || 'auto_edit') ? ' <span class="faint">· account default</span>' : ''}`, sub: esc(desc), checked: cur === k, run: () => { S.modeSel[t.id] = k; refreshComposer(); } })),
  ], { above: true });
}

// ---------- GitHub ----------
async function githubConnect() {
  const g = S.github || {};
  if (g.installed === false) {
    return modal(`<h2>Install GitHub CLI</h2><p class="sub">Hivemind signs in to GitHub through the official GitHub CLI, so your token stays in its secure store.</p>
      <div class="notice">Open PowerShell and run <code>winget install --id GitHub.cli</code>, or download it from cli.github.com. Then come back and choose <b>Check again</b>.</div>
      <div class="modal-actions"><button class="btn ghost" id="ghDl">${icon('external', 14)}Download page</button><button class="btn primary" id="ghAgain">Check again</button></div>`, (m) => {
      $('#ghDl', m).onclick = () => call('shell:openExternal', 'https://cli.github.com/');
      $('#ghAgain', m).onclick = async () => { S.github = await call('github:status', true); closeModal(); if (S.github.installed) githubConnect(); else toast('GitHub CLI still not found.', true); };
    });
  }
  const r = await call('github:login');
  if (r && r.manual) consoleResult(r);
  else toast('Finish GitHub sign-in in the window that opened. Hivemind notices when you are in.');
}

async function ghAction(kind) {
  if (kind === 'connect') return githubConnect();
  if (kind === 'repos') return cloneDialog();
  if (kind === 'refresh') { S.github = await call('github:status', true); toast(S.github.signedIn ? `GitHub: @${S.github.login}` : 'GitHub is not connected.'); return rerenderGithub(); }
  if (kind === 'logout') {
    if (!(await confirmBox('Sign out of GitHub?', 'This signs the GitHub CLI out on this PC. Agents lose GitHub access.', 'Sign out'))) return;
    S.github = await call('github:logout');
    return rerenderGithub();
  }
  if (kind === 'setupGit') { await call('github:setupGit'); toast('git now uses your GitHub sign-in for push and pull.'); }
  if (kind === 'copilot') { go('accounts'); editAgent(null, 'copilot'); }
  if (kind === 'page') go('github');
}
function rerenderGithub() {
  if (S.view === 'accounts' && !$('#modalBack').classList.contains('show')) renderAccounts();
  if (S.view === 'settings') { const el = $('#ghStatus'); if (el) el.innerHTML = githubStatusText(); }
  const signed = !!(S.github && S.github.signedIn);
  if (S.view === 'github' && S.ghSigned !== signed && !$('#modalBack').classList.contains('show')) renderGithub();
  S.ghSigned = signed;
  refreshCtx();
}
function githubStatusText() {
  const g = S.github;
  if (!g) return 'Checking…';
  if (g.installed === false) return 'GitHub CLI (gh) is not installed.';
  if (!g.signedIn) return g.error ? esc(g.error) : 'Not connected.';
  return `Signed in as <b>@${esc(g.login)}</b>${g.name ? ` (${esc(g.name)})` : ''} · ${g.agentsReady ? 'agents can use git and gh' : 'agents cannot use it'}`;
}
function githubCard() {
  const g = S.github;
  return `<div class="gh-card"><span class="gh-ic">${icon('github', 22)}</span><div class="gh-t"><div class="n">GitHub</div><div class="s">${githubStatusText()}</div></div><span class="grow"></span>
    ${g && g.signedIn ? `<button class="btn sm" data-gh="page">${icon('github', 13)}Open GitHub page</button><button class="btn sm ghost" data-gh="repos">${icon('download', 13)}Clone a repo</button><button class="btn sm ghost" data-gh="copilot">${icon('plus', 13)}Copilot account</button><button class="btn sm ghost" data-gh="logout">Sign out</button>`
      : `<button class="btn sm primary" data-gh="connect">${icon('login', 13)}Connect GitHub</button>`}
    <button class="icon-btn" data-gh="refresh" title="Check again">${icon('refresh', 14)}</button></div>`;
}

async function cloneDialog() {
  modal(`<h2>Clone from GitHub</h2><p class="sub">Into ${esc(S.config.defaultWorkspace)}. This chat then works in it.</p>
    <div class="form"><label class="field full"><input id="rq" placeholder="Filter, or type owner/repo" spellcheck="false"></label></div>
    <div class="repo-list" id="rlist"><div class="explain"><span class="mini-spin"></span> Loading your repositories…</div></div>
    <div class="modal-actions"><button class="btn ghost" id="rNo">Cancel</button></div>`, async (m) => {
    $('#rNo', m).onclick = closeModal;
    let repos = [];
    const draw = () => {
      const q = $('#rq', m).value.trim().toLowerCase();
      const list = repos.filter((r) => !q || r.name.toLowerCase().includes(q) || r.desc.toLowerCase().includes(q)).slice(0, 60);
      $('#rlist', m).innerHTML = list.map((r) => `<button class="repo" data-repo="${esc(r.name)}">${icon('github', 14)}<span class="rn">${esc(r.name)}${r.private ? ' <span class="pm-tag">Private</span>' : ''}</span><span class="rd">${esc(r.desc)}</span><span class="ra">${r.updated ? ago(r.updated) : ''}</span></button>`).join('')
        || `<div class="explain">${/^[\w.-]+\/[\w.-]+$/.test(q) ? `Press Enter to clone <b>${esc(q)}</b>.` : 'No repositories match.'}</div>`;
    };
    $('#rq', m).oninput = draw;
    $('#rq', m).onkeydown = (e) => { const v = e.target.value.trim(); if (e.key === 'Enter' && /^[\w.-]+\/[\w.-]+$/.test(v)) doClone(v); };
    $('#rq', m).focus();
    $('#rlist', m).onclick = (e) => { const b = e.target.closest('[data-repo]'); if (b) doClone(b.dataset.repo); };
    try { repos = await call('github:repos'); draw(); } catch { $('#rlist', m).innerHTML = '<div class="explain">Could not list repositories. Type owner/repo and press Enter.</div>'; }
  });
}
async function doClone(name) {
  closeModal();
  toast(`Cloning ${name}…`);
  const r = await call('github:clone', { name });
  if (S.view === 'chat' && S.thread) await setWorkspace(r.dir);
  toast(r.existed ? `${name} was already cloned. This chat now works in it.` : `Cloned ${name}. This chat now works in it.`);
}

// ---------- wiring ----------
function wireCtx(t) {
  if (!$('#wsBtn')) return;
  $('#wsBtn').onclick = () => wsMenu($('#wsBtn'));
  $('#gitBtn').onclick = () => gitMenu($('#gitBtn'));
}
function refreshCtx() {
  const el = $('#ctxChips');
  if (!el || !S.thread) return;
  const h = ctxChipsHtml(S.thread);
  if (el._h === h) return;
  el._h = h;
  el.innerHTML = h;
  wireCtx(S.thread);
}
function syncMascots() {
  const mb = $('#mascots');
  if (mb) mb.classList.toggle('busy', S.agents.some((a) => a.state === 'working'));
}

function wireComposer(t) {
  wireCtx(t);
  const d = $('#draft');
  d.oninput = () => { autoGrow(d); syncSend(); updateSlash(); };
  d.onkeydown = (e) => {
    if (SL.open && SL.items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        SL.sel = (SL.sel + (e.key === 'ArrowDown' ? 1 : SL.items.length - 1)) % SL.items.length;
        $$('#slashPop .sp-item').forEach((b, i) => b.classList.toggle('on', i === SL.sel));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickSlash(SL.sel); return; }
      if (e.key === 'Escape') { e.stopPropagation(); closeSlash(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const modKey = IS_MAC ? e.metaKey : e.ctrlKey;
      if (setting('sendKey') === 'mod-enter' && !modKey) return;
      e.preventDefault();
      sendMsg();
    }
  };
  d.onblur = () => setTimeout(closeSlash, 120);
  d.onpaste = (e) => {
    const files = [...(e.clipboardData || {}).files || []].filter((f) => /^image\//.test(f.type));
    if (files.length) { e.preventDefault(); files.forEach(pasteImage); }
  };
  const comp = $('#composer');
  comp.ondragover = (e) => { e.preventDefault(); comp.classList.add('drop'); };
  comp.ondragleave = () => comp.classList.remove('drop');
  comp.ondrop = (e) => {
    e.preventDefault();
    comp.classList.remove('drop');
    const paths = [...e.dataTransfer.files].map((f) => hive.pathFor(f)).filter(Boolean);
    if (paths.length) addAttach(paths);
  };
  comp.onclick = (e) => {
    const u = e.target.closest('[data-unattach]');
    if (u) { S.attach.splice(+u.dataset.unattach, 1); refreshComposer(); return; }
    const g = e.target.closest('.team-strip');
    if (g) { const el = document.querySelector(`[data-mid="${g.dataset.goto}"]`); if (el) el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); }
  };
  const sb = $('#sendBtn');
  if (sb) sb.onclick = sendMsg;
  const st = $('#stopBtn');
  if (st) st.onclick = () => (isTeam(t) ? call('team:stop', t.id) : call('agent:stop', { id: S.pick, threadId: t.id }));
  $('#plusBtn').onclick = () => plusMenu($('#plusBtn'));
  $('#modelBtn').onclick = () => modelPop($('#modelBtn'));
  const seg = $('#soloTeam');
  if (seg) {
    seg.onclick = (e) => { const b = e.target.closest('[data-st]'); if (b) setTeamMode(t, b.dataset.st === 'team'); };
    requestAnimationFrame(() => seg.classList.add('ready'));
  }
  const cv = $('#caveBtn');
  if (cv) cv.onclick = () => caveMenu(cv);
  const mb = $('#modeBtn');
  if (mb) mb.onclick = () => modeMenu(mb);
}

function refreshComposer() {
  const c = $('#composer');
  if (!c || !S.thread) return;
  const html = composerBoxHtml(S.thread);
  const chipsNow = $('#ctxChips');
  const chipsHtml = ctxChipsHtml(S.thread);
  // Agents report progress many times a second; redraw only when the composer would look different.
  if (c._h === html && (!chipsNow || chipsNow._h === chipsHtml)) { syncMascots(); refreshUsageLine(); return; }
  const d = $('#draft');
  const val = d ? d.value : '';
  const focused = document.activeElement === d;
  c.outerHTML = html;
  const nc = $('#composer');
  nc._h = html;
  nc.style.animation = 'none';
  const chips = $('#ctxChips');
  if (chips && chips._h !== chipsHtml) { chips._h = chipsHtml; chips.innerHTML = chipsHtml; }
  wireComposer(S.thread);
  const nd = $('#draft');
  nd.value = val;
  autoGrow(nd);
  syncSend();
  syncMascots();
  applyAccent();
  if (focused) nd.focus();
  refreshUsageLine();
}

async function renameThread() {
  const title = await askBox('Rename chat', S.thread.title);
  if (title && title.trim()) {
    await call('thread:update', { id: S.thread.id, patch: { title: title.trim() } });
    S.thread.title = title.trim();
    renderChat();
  }
}

// Small text-input dialog (window.prompt does not exist in Electron).
function askBox(title, value = '', help = '') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeModal(); resolve(v); };
    modal(`<h2>${esc(title)}</h2>${help ? `<p class="sub">${esc(help)}</p>` : ''}<div class="form"><label class="field full"><input id="askIn" value="${esc(value)}"></label></div>
      <div class="modal-actions"><button class="btn ghost" id="askNo">Cancel</button><button class="btn primary" id="askOk">OK</button></div>`, (m) => {
      const i = $('#askIn', m);
      i.focus();
      i.select();
      i.onkeydown = (e) => { if (e.key === 'Enter') finish(i.value); };
      $('#askOk', m).onclick = () => finish(i.value);
      $('#askNo', m).onclick = () => finish(null);
    });
    S.modalClose = () => finish(null);
  });
}

function confirmBox(title, text = '', ok = 'Delete') {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; closeModal(); resolve(v); };
    modal(`<h2>${esc(title)}</h2>${text ? `<p class="sub">${esc(text)}</p>` : ''}
      <div class="modal-actions"><button class="btn ghost" id="cfNo">Cancel</button><button class="btn primary danger" id="cfOk">${esc(ok)}</button></div>`, (m) => {
      $('#cfOk', m).onclick = () => finish(true);
      $('#cfNo', m).onclick = () => finish(false);
      $('#cfOk', m).focus();
    });
    S.modalClose = () => finish(false);
  });
}

function autoGrow(el) { const cap = document.body.dataset.scene === 'welcome' ? Math.min(190, innerHeight * 0.22) : Math.min(280, innerHeight * 0.32); el.style.height = 'auto'; el.style.height = Math.min(cap, el.scrollHeight) + 'px'; }
function scrollBottom(smooth) { const m = $('#scroll'); if (m) m.scrollTo({ top: m.scrollHeight, behavior: smooth && !REDUCED ? 'smooth' : 'auto' }); }

async function sendMsg() {
  const d = $('#draft');
  let text = d.value.trim();
  if (!text) return;
  const t = S.thread;
  const files = S.attach.slice();
  closeSlash();
  if (isTeam(t)) {
    const sel = teamSel(t);
    if (sel.ids.length < 2) return toast('Pick at least two accounts for the team.', true);
    if (files.length) text += `\n\nAttached files:\n${files.map((f) => `- ${f}`).join('\n')}`;
    d.value = '';
    S.attach = [];
    try {
      const picks = Object.fromEntries(sel.ids.map((id) => [id, { model: selFor(S.threadId, id).model, effort: liveEffort(id) }]));
      await call('team:send', { threadId: S.threadId, agentIds: sel.ids, leadId: sel.lead, text, picks });
    } catch { d.value = text; S.attach = files; refreshComposer(); return; }
  } else {
    if (!S.pick) return toast('Choose an account first.', true);
    const a = agentById(S.pick);
    if (a && (isWeb(a) ? a.state === 'working' : workingIn(a, S.threadId))) return toast(`${a.name} is ${isWeb(a) ? 'answering in another chat' : 'still working here'}. Choose another account or wait.`, true);
    const m = modelSel();
    d.value = '';
    S.attach = [];
    try {
      await call('chat:send', { threadId: S.threadId, agentId: S.pick, text, attachments: files, model: m.model, effort: liveEffort(S.pick), approval: S.modeSel[t.id] });
    } catch { d.value = text; S.attach = files; refreshComposer(); return; }
  }
  S.thread = await call('thread:get', S.threadId);
  renderChat();
  Prism.heart('ember');
  $$('.msgs > *').slice(-2).forEach((el, i) => { el.classList.add('pop-in'); el.style.animationDelay = `${i * 90}ms`; });
}

// Updates a live element to match new HTML in place, touching only what changed. Replacing the
// element on every streamed word restarted its animations (spinner, caret, fade-in) many times a
// second, which made the chat flicker while agents worked.
const KEEP_CLS = ['flash', 'pop-in', 'bump', 'still'];
function morph(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) { a.replaceWith(b); return b; }
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return a; }
  for (const { name } of [...a.attributes]) {
    if (b.hasAttribute(name)) continue;
    if (name === 'open' && a.nodeName === 'DETAILS') continue; // keep what the user opened
    a.removeAttribute(name);
  }
  for (const { name, value } of [...b.attributes]) {
    if (name === 'class') {
      const keep = KEEP_CLS.filter((c) => a.classList.contains(c) && !b.classList.contains(c));
      const want = keep.length ? `${value} ${keep.join(' ')}` : value;
      if (a.getAttribute('class') !== want) a.setAttribute('class', want);
    } else if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  }
  const ac = [...a.childNodes];
  const bc = [...b.childNodes];
  bc.forEach((n, i) => { if (i < ac.length) morph(ac[i], n); else a.appendChild(n); });
  for (let i = bc.length; i < ac.length; i++) ac[i].remove();
  return a;
}
const htmlNode = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

function patchMsg(threadId, msg) {
  if (S.view !== 'chat' || S.threadId !== threadId || !S.thread) return;
  const i = S.thread.messages.findIndex((m) => m.id === msg.id);
  if (i < 0) return;
  const old = S.thread.messages[i];
  S.thread.messages[i] = msg;
  cpOnMsg(threadId);
  const was = (old.text || '').length;
  if (!REDUCED && setting('motion') !== 'off' && msg.role !== 'user' && msg.role !== 'team' && (msg.text || '').length > was) {
    if (TW[msg.id] == null) TW[msg.id] = was;
    twStart();
  }
  const el = document.querySelector(`[data-mid="${msg.id}"]`);
  if (!el) return;
  const sc = $('#scroll');
  const near = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
  const open = $$('details', el).map((x) => x.open);
  const before = $$('details.step', el).length;
  const prevSt = Object.fromEntries($$('.tc-task[data-tid]', el).map((x) => [x.dataset.tid, x.dataset.st]));
  const hadTasks = Object.keys(prevSt).length > 0;
  const nel = morph(el, htmlNode(msgHtml(msg)));
  if (msg.role === 'team') {
    for (const x of $$('.tc-task[data-tid]', nel)) {
      if (!hadTasks || prevSt[x.dataset.tid] === x.dataset.st) continue;
      x.classList.remove('bump'); void x.offsetWidth; x.classList.add('bump');
    }
    refreshComposer();
  }
  $$('details', nel).forEach((x, k) => { if (open[k]) x.open = true; });
  $$('details.step', nel).slice(before).forEach((x) => { if (before) x.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' }); });
  if (msg.status !== 'running') {
    for (const x of $$('.saved .s, .err', nel)) x.classList.add('pop-in');
  }
  if (near) scrollBottom();
  hydrateMedia(nel);
}

// ---------- typing out replies ----------
// Text arrives in bursts. Instead of jumping in, it is revealed a few words at a time, faster
// when more is waiting, so a reply reads like it is being typed.
const TW = {};
let twRaf = 0;
let twLast = 0;
function twStart() { if (!twRaf) twRaf = requestAnimationFrame(twTick); }
function twTick(now) {
  twRaf = 0;
  if (now - twLast < 30) return twStart();
  twLast = now;
  let more = false;
  for (const id of Object.keys(TW)) {
    const m = S.view === 'chat' && S.thread && S.thread.messages.find((x) => x.id === id);
    if (!m) { delete TW[id]; continue; }
    const text = m.text || '';
    const full = text.length;
    let n = TW[id];
    if (n < full) {
      const step = Math.max(3, Math.ceil((full - n) / 9));
      let k = Math.min(full, n + step);
      while (k < full && k - n < step + 14 && !/\s/.test(text[k])) k++;
      TW[id] = k;
      n = k;
    }
    const el = document.querySelector(`[data-mid="${id}"]`);
    if (n >= full) {
      delete TW[id];
      if (el) patchMsg(S.thread.id, m);
      continue;
    }
    more = true;
    if (!el) continue;
    const b = el.querySelector(':scope > .body');
    const nb = htmlNode(bodyHtml(m));
    if (b) morph(b, nb);
    else { const h = el.querySelector(':scope > .m-files') || el.querySelector(':scope > .working-line') || null; el.insertBefore(nb, h); }
    const sc = $('#scroll');
    if (sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 200) sc.scrollTop = sc.scrollHeight;
  }
  if (more) twStart();
}

// Live "12s" counters for running work.
setInterval(() => { for (const el of $$('[data-since]')) el.textContent = ago(+el.dataset.since); }, 1000);

// ---------- backdrop: glyph field and aurora ----------
let glyphCtl = null;
let glyphKey = '';
function startGlyphs(force) {
  const st = (S.config && S.config.settings) || {};
  const motion = REDUCED && (st.motion || 'standard') === 'standard' ? 'off' : st.motion || 'standard';
  const key = `${st.glyphs !== false}|${motion}|${document.documentElement.dataset.theme}|${st.accent}`;
  if (!force && key === glyphKey) return;
  glyphKey = key;
  glyphCtl = Prism.glyphs($('#glyphs'), { motion, on: st.glyphs !== false });
}
function restartSky() { startGlyphs(true); }
// "Follow model": the accent takes the color of the account you are talking to.
function applyAccent() {
  const r = document.documentElement;
  const a = agentById(S.pick);
  if (setting('accent') === 'model' && a && S.view === 'chat') r.style.setProperty('--accent', a.color);
  else r.style.removeProperty('--accent');
}

// ---------- terminal ----------
function termLine(e, fresh) {
  return `<div class="tl ${e.type} ${fresh ? 'new' : ''}"><time>${clock(e.t)}</time><span class="by">${avatar(agentById(e.agentId) || { name: e.agentName }, 'xs')}${esc(e.agentName)}</span><pre>${esc(e.text)}</pre></div>`;
}

function renderTerminal() {
  setTop(`<span class="title">Terminal</span><span class="faint" style="font-size:12.5px">Commands and output from every account</span><span class="grow"></span>
    <select class="filter" id="tf"><option value="">All accounts</option>${S.agents.map((a) => `<option value="${a.id}" ${S.termFilter === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>${searchBtn()}`, true);
  wireTop();
  const lines = S.terminal.filter((e) => !S.termFilter || e.agentId === S.termFilter);
  main().innerHTML = `<div class="term" id="term">${lines.map((e) => termLine(e)).join('') || '<div class="faint">No commands yet. When an account runs something, it shows here live.</div>'}</div>`;
  $('#tf').onchange = (e) => { S.termFilter = e.target.value; renderTerminal(); };
  const t = $('#term');
  t.scrollTop = t.scrollHeight;
  enterIfNew('terminal');
}

function pushTerm(e) {
  S.terminal.push(e);
  if (S.terminal.length > 800) S.terminal.shift();
  if (S.view === 'terminal' && (!S.termFilter || S.termFilter === e.agentId)) {
    const t = $('#term');
    if (!t) return;
    const near = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    if (t.firstElementChild && t.firstElementChild.classList.contains('faint')) t.innerHTML = '';
    t.insertAdjacentHTML('beforeend', termLine(e, true));
    if (near) t.scrollTop = t.scrollHeight;
  }
  if (S.view === 'overview' && e.type !== 'log' && e.type !== 'output') scheduleOverview();
}

// ---------- brain ----------
const unwrap = (h) => h.replace(/^<p>|<\/p>$/g, '');
function brainLine(l) {
  const m = /^- \[(\d{4}-\d\d-\d\d \d\d:\d\d)\] \(([^)]+)\)\s*(.*)$/.exec(l);
  if (!m) return `<div class="li"><div>${unwrap(md(l.replace(/^- /, '')))}</div></div>`;
  return `<div class="li"><div><div>${unwrap(md(m[3]))}</div><div class="meta">${esc(m[2])} · ${esc(m[1])}</div></div></div>`;
}

const BRAIN_TABS = [['graph', 'Graph', 'graph'], ['notes', 'Notes', 'note'], ['board', 'Board', 'overview'], ['log', 'Activity', 'clock']];
let graphCtl = null;

// Notes + links + agents, filtered by the graph options.
function graphData(g) {
  const o = S.gopt;
  const keep = (n) => (o.activity || !(n.folder || '').startsWith('activity')) && (o.ghosts || n.type !== 'ghost');
  const nodes = g.nodes.filter(keep);
  const ids = new Set(nodes.map((n) => n.id));
  const links = g.links.filter((l) => ids.has(l.source) && ids.has(l.target));
  if (o.agents) {
    for (const a of S.agents) {
      const notes = g.mentions.filter((m) => m.agent === a.name && ids.has(m.note));
      if (!notes.length) continue;
      const id = `agent:${a.id}`;
      nodes.push({ id, name: a.name, type: 'agent', color: a.color, agentId: a.id });
      for (const m of notes) links.push({ source: id, target: m.note, kind: 'wrote' });
    }
  }
  return { nodes, links };
}

function brainHead(dir) {
  return `<div class="page-head"><div><h1>Brain</h1><p>Shared memory every account reads before it works. Open the folder in Obsidian for the same notes.</p></div><span class="grow"></span>
      <button class="btn ghost" id="bmove" title="Point the brain at another folder, like an Obsidian vault">Change folder</button>
      <button class="btn" id="bopen">${icon('external', 14)}Open folder</button>
      <button class="btn primary" id="bnew">${icon('plus', 14)}New note</button></div>
    <div class="path" style="margin:-12px 0 16px" title="${esc(dir)}">${esc(dir)}</div>
    <div class="tabs">${BRAIN_TABS.map(([k, l, ic]) => `<button class="tab ${S.brainTab === k ? 'on' : ''}" data-tab="${k}">${icon(ic, 14)}${l}</button>`).join('')}<span class="tab-ind" id="tabInd"></span></div>`;
}

async function renderBrain() {
  const [b, g] = await Promise.all([call('brain:summary'), call('brain:graph')]);
  if (S.view !== 'brain') return;
  S.brainGraph = g;
  setTop(`<span class="grow"></span>${searchBtn()}`);
  wireTop();
  const full = S.brainTab === 'graph' || S.brainTab === 'notes';
  main().innerHTML = `<div class="page ${full ? 'page-fill' : ''}"><div class="page-in">${brainHead(b.dir)}<div id="bbody" class="bbody"></div></div></div>`;
  moveTabInd();
  const fresh = enterIfNew('brain');
  if (S.brainTab === 'graph') drawGraphTab(g);
  else if (S.brainTab === 'notes') await drawNotesTab(g);
  else if (S.brainTab === 'board') drawBoardTab(b);
  else drawLogTab(b);
  if (!fresh) {
    const bb = $('#bbody');
    if (bb && !REDUCED) bb.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  }
  $('.tabs').onclick = (e) => { const x = e.target.closest('[data-tab]'); if (x && S.brainTab !== x.dataset.tab) { S.brainTab = x.dataset.tab; renderBrain(); } };
  $('#bopen').onclick = () => call('brain:openFolder');
  $('#bnew').onclick = newNote;
  $('#bmove').onclick = async () => { const r = await call('brain:chooseFolder'); if (r && r.dir) { toast('Brain folder changed.'); renderBrain(); } };
}

async function newNote() {
  const t = await askBox('New note', '', 'Every account can read it. Link it from other notes with [[its name]].');
  if (!t || !t.trim()) return;
  const r = await call('brain:newNote', t);
  S.note = r.name;
  S.noteEdit = true;
  S.brainTab = 'notes';
  if (S.view !== 'brain') go('brain'); else renderBrain();
}

// Opens a note by path or [[name]]. Missing notes can be made on the spot.
async function openNote(ref) {
  const list = await call('brain:list');
  const k = String(ref).toLowerCase().replace(/\.md$/, '');
  const hit = list.find((f) => f.path.toLowerCase() === `${k}.md` || f.path.toLowerCase() === k) || list.find((f) => f.name.toLowerCase() === k.split('/').pop());
  if (!hit) {
    if (await confirmBox(`"${ref}" does not exist yet`, 'Create it as a new note?', 'Create note')) {
      const r = await call('brain:newNote', String(ref).split('/').pop());
      S.note = r.name;
      S.noteEdit = true;
    } else return;
  } else { S.note = hit.path; S.noteEdit = false; }
  S.brainTab = 'notes';
  if (S.view !== 'brain') go('brain'); else renderBrain();
}

// ---- graph tab ----
function drawGraphTab(g) {
  const data = graphData(g);
  const notes = g.nodes.filter((n) => n.type === 'note').length;
  $('#bbody').innerHTML = `<div class="graph-wrap" id="gwrap">
    <canvas id="gcv"></canvas>
    <div class="g-tools">
      <label class="g-search">${icon('search', 13)}<input id="gq" placeholder="Find a note" value="${esc(S.gq || '')}" spellcheck="false"></label>
      <div class="g-toggles">
        <button class="g-tog ${S.gopt.agents ? 'on' : ''}" data-gopt="agents">${icon('accounts', 13)}Agents</button>
        <button class="g-tog ${S.gopt.activity ? 'on' : ''}" data-gopt="activity">${icon('clock', 13)}Daily logs</button>
        <button class="g-tog ${S.gopt.ghosts ? 'on' : ''}" data-gopt="ghosts">${icon('plus', 13)}Missing notes</button>
      </div></div>
    <div class="g-zoom"><button class="icon-btn" data-gz="in" title="Zoom in">${icon('plus', 14)}</button><button class="icon-btn" data-gz="out" title="Zoom out"><svg class="i" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 8h10"/></svg></button><button class="icon-btn" data-gz="fit" title="Fit all">${icon('overview', 14)}</button></div>
    <div class="g-legend" id="glegend"></div>
    <div class="g-stats">${notes} notes · ${g.links.length} links · drag to move, scroll to zoom, double-click to open</div>
    <aside class="g-side" id="gside"></aside>
  </div>`;
  if (graphCtl) graphCtl.destroy();
  graphCtl = BrainGraph.mount($('#gcv'), data, {
    onSelect: (n) => showNodeSide(n),
    onOpen: (n) => { if (n.type === 'note') openNote(n.id); else if (n.type === 'ghost') openNote(n.name); },
  });
  graphCtl.setFilter(S.gq || '');
  setTimeout(drawLegend, 50);
  $('#gq').oninput = (e) => { S.gq = e.target.value; graphCtl.setFilter(S.gq); };
  $('#gwrap').onclick = (e) => {
    const t = e.target.closest('[data-gopt]');
    if (t) { S.gopt[t.dataset.gopt] = !S.gopt[t.dataset.gopt]; t.classList.toggle('on'); graphCtl.setData(graphData(S.brainGraph)); graphCtl.reheat(); setTimeout(drawLegend, 30); return; }
    const z = e.target.closest('[data-gz]');
    if (z) { if (z.dataset.gz === 'fit') graphCtl.fit(); else graphCtl.zoom(z.dataset.gz === 'in' ? 1.25 : 0.8); return; }
    const sel = e.target.closest('[data-gsel]');
    if (sel) { const n = graphCtl.select(sel.dataset.gsel); if (n) showNodeSide(n); return; }
    const op = e.target.closest('[data-gopen]');
    if (op) { openNote(op.dataset.gopen); return; }
    if (e.target.closest('[data-gclose]')) { graphCtl.clearSelection(); showNodeSide(null); }
  };
}

function drawLegend() {
  const el = $('#glegend');
  if (!el || !graphCtl) return;
  const f = graphCtl.folders();
  const items = [['var(--accent)', 'Main notes'], ...Object.entries(f).map(([k, c]) => [c, k]), ...(S.gopt.activity ? [['var(--muted)', 'activity']] : [])];
  el.innerHTML = items.map(([c, l]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join('');
}

async function showNodeSide(n) {
  const side = $('#gside');
  if (!side) return;
  if (!n) { side.classList.remove('show'); return; }
  const g = S.brainGraph;
  const link = (id) => { const x = g.nodes.find((y) => y.id === id); return x ? `<button class="g-link" data-gsel="${esc(id)}">${icon(x.type === 'ghost' ? 'plus' : 'note', 12)}${esc(x.name)}</button>` : ''; };
  let body = '';
  if (n.type === 'agent') {
    const notes = g.mentions.filter((m) => m.agent === n.name);
    const a = agentById(n.agentId) || n;
    body = `<div class="gs-head">${avatar(a, 'lg')}<div><div class="gs-t">${esc(n.name)}</div><div class="gs-s">${esc(provLabel(a.provider))} · wrote in ${notes.length} notes</div></div></div>
      <div class="gs-sec">Notes this account wrote in</div><div class="gs-links">${notes.map((m) => link(m.note)).join('')}</div>`;
  } else if (n.type === 'ghost') {
    const from = g.links.filter((l) => l.target === n.id).map((l) => l.source);
    body = `<div class="gs-t">${esc(n.name)}</div><div class="gs-s">Linked but not written yet</div>
      <div class="gs-actions"><button class="btn sm primary" data-gopen="${esc(n.name)}">${icon('plus', 13)}Create note</button></div>
      <div class="gs-sec">Linked from</div><div class="gs-links">${from.map(link).join('')}</div>`;
  } else {
    const out = g.links.filter((l) => l.source === n.id).map((l) => l.target);
    const back = g.links.filter((l) => l.target === n.id).map((l) => l.source);
    const who = g.mentions.filter((m) => m.note === n.id).map((m) => S.agents.find((a) => a.name === m.agent)).filter(Boolean);
    const f = await call('brain:read', n.id);
    body = `<div class="gs-t">${esc(n.name)}</div><div class="gs-s">${esc(n.folder || 'brain')} · ${n.mtime ? ago(n.mtime) + ' ago' : ''}</div>
      ${who.length ? `<div class="gs-who">${who.map((a) => `<span title="${esc(a.name)}">${avatar(a, 'xs')}</span>`).join('')}<span class="faint">wrote here</span></div>` : ''}
      <div class="gs-actions"><button class="btn sm primary" data-gopen="${esc(n.id)}">${icon('note', 13)}Open note</button></div>
      <div class="gs-preview body">${md(f.text.slice(0, 2400))}</div>
      ${back.length ? `<div class="gs-sec">Linked from · ${back.length}</div><div class="gs-links">${back.map(link).join('')}</div>` : ''}
      ${out.length ? `<div class="gs-sec">Links to · ${out.length}</div><div class="gs-links">${out.map(link).join('')}</div>` : ''}`;
  }
  side.innerHTML = `<button class="icon-btn gs-x" data-gclose="1" title="Close">${icon('x', 14)}</button>${body}`;
  side.classList.remove('show');
  void side.offsetWidth;
  side.classList.add('show');
}

// ---- notes tab ----
async function drawNotesTab(g) {
  const list = await call('brain:list');
  if (!S.note || !list.some((f) => f.path === S.note)) S.note = (list.find((f) => f.path === 'project.md') || list[0] || {}).path;
  const f = S.note ? await call('brain:read', S.note) : { text: '' };
  const cur = list.find((x) => x.path === S.note) || {};
  const groups = {};
  for (const x of list) (groups[x.folder || ''] = groups[x.folder || ''] || []).push(x);
  const order = Object.keys(groups).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  const fileList = order.map((k) => `<div class="n-group" data-group="${esc(k)}"><div class="n-gname">${icon('folder', 12)}${esc(k || 'Brain')}<span class="c">${groups[k].length}</span></div>
    ${groups[k].sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<button class="n-file ${x.path === S.note ? 'on' : ''}" data-nf="${esc(x.path)}">${icon('note', 13)}<span>${esc(x.name)}</span></button>`).join('')}</div>`).join('');
  const back = g.links.filter((l) => l.target === S.note).map((l) => g.nodes.find((n) => n.id === l.source)).filter(Boolean);
  const out = g.links.filter((l) => l.source === S.note).map((l) => g.nodes.find((n) => n.id === l.target)).filter(Boolean);
  const linkBtn = (n) => `<button class="g-link ${n.type === 'ghost' ? 'ghost' : ''}" data-open-note="${esc(n.type === 'ghost' ? n.name : n.id)}">${icon(n.type === 'ghost' ? 'plus' : 'note', 12)}${esc(n.name)}</button>`;
  const hint = S.note === 'project.md' ? 'Read by every account before each reply. Describe the project, stack and rules.' : '';
  $('#bbody').innerHTML = `<div class="notes">
    <aside class="n-list"><label class="g-search">${icon('search', 13)}<input id="nq" placeholder="Filter notes" spellcheck="false"></label><div class="n-files" id="nfiles">${fileList || '<div class="faint">No notes yet.</div>'}</div></aside>
    <section class="n-main">
      <div class="n-head"><div><div class="n-title">${esc(cur.name || '')}</div><div class="n-path">${esc(S.note || '')}${hint ? ` · ${hint}` : ''}</div></div><span class="grow"></span>
        <div class="seg small" id="nseg"><span class="seg-ind"></span><button data-v="view" class="${S.noteEdit ? '' : 'on'}">Read</button><button data-v="edit" class="${S.noteEdit ? 'on' : ''}">Edit</button></div>
        ${S.noteEdit ? `<button class="btn primary sm" id="nsave">Save</button>` : ''}</div>
      <div class="n-body">${S.noteEdit ? '<textarea class="editor" id="ntext" spellcheck="false"></textarea>' : `<div class="body note-view">${md(f.text) || '<p class="faint">Empty note.</p>'}</div>`}</div>
    </section>
    <aside class="n-links">
      <div class="gs-sec">Linked from · ${back.length}</div><div class="gs-links">${back.map(linkBtn).join('') || '<span class="faint">No backlinks yet.</span>'}</div>
      <div class="gs-sec">Links to · ${out.length}</div><div class="gs-links">${out.map(linkBtn).join('') || '<span class="faint">Add [[Note name]] to link.</span>'}</div>
      <button class="btn sm ghost" id="nInGraph" style="margin-top:14px">${icon('graph', 13)}Show in graph</button>
    </aside></div>`;
  if (S.noteEdit) { const t = $('#ntext'); t.value = f.text; t.focus(); }
  requestAnimationFrame(() => {
    const seg = $('#nseg');
    const on = $('button.on', seg);
    const ind = $('.seg-ind', seg);
    ind.style.width = on.offsetWidth + 'px';
    ind.style.transform = `translateX(${on.offsetLeft}px)`;
  });
  $('#nseg').onclick = (e) => { const b = e.target.closest('[data-v]'); if (b && (b.dataset.v === 'edit') !== !!S.noteEdit) { S.noteEdit = b.dataset.v === 'edit'; renderBrain(); } };
  const save = $('#nsave');
  if (save) {
    const doSave = async () => { await call('brain:write', { name: S.note, text: $('#ntext').value }); toast('Saved. Accounts see it on their next reply.'); };
    save.onclick = doSave;
    $('#ntext').onkeydown = (e) => { if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); doSave(); } };
  }
  $('#nq').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    for (const b of $$('.n-file')) b.style.display = b.textContent.toLowerCase().includes(q) ? '' : 'none';
    for (const gr of $$('.n-group')) gr.style.display = $$('.n-file', gr).some((b) => b.style.display !== 'none') ? '' : 'none';
  };
  $('#nInGraph').onclick = () => { S.brainTab = 'graph'; renderBrain().then(() => setTimeout(() => { if (graphCtl) { const n = graphCtl.select(S.note); if (n) showNodeSide(n); } }, 300)); };
  $('#bbody').onclick = (e) => {
    const nf = e.target.closest('[data-nf]');
    if (nf) { S.note = nf.dataset.nf; S.noteEdit = false; renderBrain(); return; }
    const on = e.target.closest('[data-open-note]');
    if (on) { openNote(on.dataset.openNote); return; }
    const w = e.target.closest('[data-wiki]');
    if (w) openNote(w.dataset.wiki);
  };
}

// ---- board tab ----
function drawBoardTab(b) {
  const open = b.tasks.filter((l) => /^- \[ \]/.test(l)).length;
  $('#bbody').innerHTML = `<div class="cols stagger">
    <div class="panel list-panel" style="--i:0"><div class="lp-head">Tasks <span class="c">${open} open</span></div>
      <div class="add-row"><input id="newTask" placeholder="Add a task any account can pick up"><button class="btn sm" id="addTask">Add</button></div>
      <div class="lp-body">${b.tasks.slice().reverse().map((l) => {
        const done = /^- \[x\]/.test(l);
        const id = (/\bT\d+\b/.exec(l) || [''])[0];
        const txt = l.replace(/^- \[[ x]\]\s*/, '');
        const by = /_\(by ([^,]+), ([^)]+)\)_/.exec(txt);
        return `<div class="li ${done ? 'done' : ''}"><button class="cb ${done ? 'on' : ''}" ${done ? 'disabled' : `data-task="${id}"`}>${icon('check', 11)}</button>
          <div><div>${unwrap(md(txt.replace(/\s*_\(by [^)]*\)_/, '').replace(/\s*_\(done by [^)]*\)_/, '')))}</div>${by ? `<div class="meta">${esc(by[1])} · ${esc(by[2])}</div>` : ''}</div></div>`;
      }).join('') || '<div class="explain">No tasks yet.</div>'}</div></div>
    <div class="panel list-panel" style="--i:1"><div class="lp-head">Decisions <span class="c">binding for every account</span></div>
      <div class="lp-body">${b.decisions.slice().reverse().map(brainLine).join('') || '<div class="explain">Nothing decided yet. Accounts record decisions here as they work.</div>'}</div></div>
    <div class="panel list-panel" style="--i:2"><div class="lp-head">Notes <span class="c">left by accounts for each other</span></div>
      <div class="lp-body">${b.notes.slice().reverse().map(brainLine).join('') || '<div class="explain">No notes yet.</div>'}</div></div>
    <div class="panel list-panel" style="--i:3"><div class="lp-head">How the brain works</div>
      <div class="explain">Before each reply, an account receives the project file, decisions, open tasks, notes, the list of notes, what the other accounts are doing right now, and recent activity.<br><br>
      When it finishes, lines such as <code>BRAIN:DECISION</code>, <code>BRAIN:TASK</code>, <code>BRAIN:DONE</code>, <code>BRAIN:NOTE</code>, <code>BRAIN:FACT</code> and <code>BRAIN:PAGE</code> in its reply are saved here. Pages and <code>[[links]]</code> show up in the graph.<br><br>
      Everything is plain Markdown, so you can open the folder as an Obsidian vault.</div></div>
  </div>`;
  const add = $('#addTask');
  const doAdd = async () => { const v = $('#newTask').value.trim(); if (v) { await call('brain:addTask', v); renderBrain(); } };
  add.onclick = doAdd;
  $('#newTask').onkeydown = (e) => { if (e.key === 'Enter') doAdd(); };
  $('#bbody').onclick = async (e) => {
    const c = e.target.closest('[data-task]');
    if (c) { await call('brain:toggleTask', c.dataset.task); renderBrain(); return; }
    const w = e.target.closest('[data-wiki]');
    if (w) openNote(w.dataset.wiki);
  };
}

// ---- activity tab ----
function drawLogTab(b) {
  $('#bbody').innerHTML = `<div class="panel">${b.activity.slice().reverse().map((l) => {
    const m = /^(\S+) (\d\d:\d\d) \*\*(.+?)\*\* (.*)$/.exec(l);
    const a = m && S.agents.find((x) => x.name === m[3]);
    return m ? `<div class="feed-row"><time>${esc(m[2])}</time><span class="by"><i style="background:${a ? a.color : 'var(--faint)'}"></i>${esc(m[3])}</span><span class="what">${esc(m[4])}</span></div>` : `<div class="feed-row"><span></span><span></span><span class="what">${esc(l)}</span></div>`;
  }).join('') || '<div class="explain">No activity yet.</div>'}</div>`;
}

// ---------- skills and tools ----------
const ABIL_KIND = [['skill', 'Skills', 'sparkle'], ['command', 'Slash commands', 'slash'], ['workflow', 'Workflows', 'map'], ['agent', 'Subagents', 'accounts'], ['plugin', 'Plugins', 'plug'], ['mcp', 'MCP servers', 'plug'], ['memory', 'Memory files', 'book']];
async function showAbilities(id) {
  const a = cfgAgent(id);
  if (!a) return;
  modal(`<h2>${esc(a.name)} · skills and tools</h2><p class="sub">Loading…</p>`);
  const r = await call('abilities:scan', { id, workspace: (S.thread && S.thread.workspace) || S.config.defaultWorkspace });
  const items = r.items || [];
  const groups = ABIL_KIND.map(([k, label, ic]) => {
    const list = items.filter((x) => x.kind === k);
    if (!list.length) return '';
    return `<div class="ab-group"><div class="ab-h">${icon(ic, 14)}${label}<span class="c">${list.length}</span></div>
      ${list.slice(0, 60).map((x) => `<div class="ab-item"><span class="nm">${k === 'command' || k === 'workflow' || k === 'skill' ? '/' : ''}${esc(x.name)}</span><span class="ds">${esc(x.desc || '')}</span><span class="src">${esc(x.source)}</span></div>`).join('')}</div>`;
  }).join('');
  modal(`<h2>${esc(a.name)} · skills and tools</h2>
    <p class="sub">Everything the real ${esc(provLabel(a.provider))} app would load for this account. Type <code>/</code> in a chat to use skills and commands.
    ${a.useDefaultLogin ? 'This account uses your main install directly.' : r.shared ? 'Shared from your main install, plus this account\'s own folder.' : 'Sharing from your main install is off for this account.'}</p>
    <div class="ab-list">${groups || '<div class="explain">Nothing found yet. Skills, slash commands, subagents, plugins and MCP servers you add to the CLI show up here.</div>'}</div>
    <div class="modal-actions"><button class="btn" id="abOk">Done</button></div>`, (m) => { $('#abOk', m).onclick = closeModal; });
}

// Slides the tab underline from the previous tab to the new one.
function moveTabInd() {
  const ind = $('#tabInd');
  const on = $('.tab.on');
  if (!ind || !on) return;
  const to = { x: on.offsetLeft, w: on.offsetWidth };
  if (S.tabX && !REDUCED) {
    ind.style.transition = 'none';
    ind.style.transform = `translateX(${S.tabX.x}px)`;
    ind.style.width = S.tabX.w + 'px';
    void ind.offsetWidth;
    ind.style.transition = '';
  }
  ind.style.transform = `translateX(${to.x}px)`;
  ind.style.width = to.w + 'px';
  S.tabX = to;
}

// ---------- accounts ----------
function renderAccounts() {
  setTop(`<span class="grow"></span>${searchBtn()}`);
  wireTop();
  const theme = document.documentElement.dataset.theme;
  main().innerHTML = `<div class="page"><div class="page-in">
    <div class="page-head"><div><h1>Accounts</h1><p>Each row is one subscription login. Add as many of each kind as you have.</p></div><span class="grow"></span>
      <button class="btn primary" id="addAgent">${icon('plus', 14)}Add account</button></div>
    ${githubCard()}
    <div class="notice">Coding accounts run the official tools that come with your plans: <b>Claude Code</b>, <b>Codex CLI</b>, <b>Antigravity CLI</b> and <b>GitHub Copilot CLI</b>.
      <b>Gemini app</b> and <b>ChatGPT app</b> accounts use the normal web chats, signed in inside Hivemind.
      Every account keeps its own sign-in, so two accounts of the same kind never share a login.</div>
    ${S.agents.length ? `<div class="panel"><table class="table">
      <thead><tr><th>Account</th><th>Type</th><th>Permissions</th><th>Status</th><th></th></tr></thead>
      <tbody>${S.agents.map((a) => {
        const c = cfgAgent(a.id) || {};
        return `<tr>
        <td><div class="who">${avatar(a)}<div style="min-width:0"><div class="n">${esc(a.name)}</div><div class="s">${esc(a.accountLabel || 'No label')}</div></div></div></td>
        <td class="muted"><span class="prov-name">${esc(provLabel(a.provider))}</span></td>
        <td class="muted">${isWeb(a) ? 'Chat only' : { safe: 'Read only', auto_edit: 'Edit files', full: 'Full access' }[c.approval] || 'Edit files'}</td>
        <td>${statusHtml(a.state)}</td>
        <td><div class="row-actions">
          <button class="btn sm ghost" data-check="${a.id}">Test</button>
          ${a.provider !== 'custom' && !isWeb(a) ? `<button class="btn sm ghost" data-abil="${a.id}" title="Skills, commands, MCP servers">${icon('sparkle', 13)}Skills</button>` : ''}
          ${isWeb(a) ? `<button class="btn sm" data-websign="${a.id}">${icon('login', 14)}Sign in</button>` : a.provider !== 'custom' ? `<button class="btn sm" data-login="${a.id}">${icon('login', 14)}Sign in</button>` : ''}
          <button class="icon-btn" data-edit="${a.id}" title="Edit">${icon('edit', 14)}</button>
          <button class="icon-btn" data-del="${a.id}" title="Remove">${icon('trash', 14)}</button></div></td></tr>`;
      }).join('')}</tbody></table></div>` : '<div class="panel"><div class="empty-state"><h2>No accounts yet</h2><p>Add one to get started.</p></div></div>'}
    <div class="set-hint">${icon('gear', 14)}<span>Default folder, theme and defaults for new accounts are in <button class="link" id="toSettings">Settings</button>.</span></div>
  </div></div>`;
  enterIfNew('accounts');
  $('#addAgent').onclick = () => editAgent();
  $('#toSettings').onclick = () => go('settings');
  main().onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.gh) return ghAction(b.dataset.gh);
    if (b.dataset.themePick) setTheme(b.dataset.themePick);
    if (b.dataset.abil) showAbilities(b.dataset.abil);
    if (b.dataset.websign) webSignIn(b.dataset.websign);
    if (b.dataset.edit) editAgent(cfgAgent(b.dataset.edit));
    if (b.dataset.del && await confirmBox('Remove this account?', 'Its sign-in folder stays on disk, so you can add it back later.', 'Remove')) {
      await call('agent:delete', b.dataset.del);
      S.config.agents = S.config.agents.filter((x) => x.id !== b.dataset.del);
    }
    if (b.dataset.login) {
      const a = cfgAgent(b.dataset.login);
      const p = S.providers.find((x) => x.id === a.provider);
      const r = await call('agent:login', a.id);
      if (r.manual) consoleResult(r); else toast(p.loginHint);
    }
    if (b.dataset.check) {
      b.textContent = 'Testing…';
      const r = await call('agent:check', b.dataset.check);
      b.textContent = 'Test';
      toast(r.ok ? `Found ${r.text}` : r.text, !r.ok);
    }
  };
}

const SETUP = {
  claude: 'Install with <code>npm i -g @anthropic-ai/claude-code</code>. Works with Pro and Max plans. After adding, choose <b>Sign in</b> and type <code>/login</code>.',
  codex: 'Install with <code>npm i -g @openai/codex</code>. Works with ChatGPT Plus and Pro plans. After adding, choose <b>Sign in</b>.',
  antigravity: 'Antigravity has two quota pools: one for Gemini models and one for Claude and GPT models. Hivemind shows both and picks the pool from the model you choose.<br>Install on Windows: open PowerShell and run <code>irm https://antigravity.google/cli/install.ps1 | iex</code>. Then choose <b>Sign in</b> and pick Google with the account that has your AI Pro or Ultra plan.<br>Your first Google account should use the sign-in already on this PC. Extra Google accounts get their own folder, but Antigravity may keep sign-ins in Windows Credential Manager, so test that each one shows the right plan.',
  gemini: 'Google switched off Gemini CLI for personal Google plans. Use <b>Antigravity CLI</b> for AI Pro or Ultra. Gemini CLI still works with a paid Gemini API key (set <code>GEMINI_API_KEY</code>) or a Code Assist Standard or Enterprise license.',
  copilot: 'Uses your GitHub Copilot plan. Install with <code>npm i -g @github/copilot</code>. Choose <b>Use the sign-in already on this PC</b> to use the GitHub CLI sign-in, or choose <b>Sign in</b> and type <code>/login</code>. Hivemind writes each prompt to a file and points Copilot at it.',
  custom: 'Any command-line tool that reads a prompt from standard input and prints a reply.',
  'gemini-web': 'The normal Gemini chat at gemini.google.com, with the limits of your Google AI plan (not Antigravity). After adding, sign in on the page that opens. Nothing to install.',
  'chatgpt-web': 'The normal ChatGPT chat at chatgpt.com. Its messages do not use Codex limits. After adding, sign in on the page that opens. Nothing to install.',
};

function editAgent(a, kind) {
  const isNew = !a;
  a = a || { provider: kind || 'claude', approval: setting('defaultApproval') || 'auto_edit', shareSetup: setting('shareSetup') !== false, limits: {} };
  let approval = a.approval || 'auto_edit';
  const count = (p) => S.config.agents.filter((x) => x.provider === p).length;
  modal(`<h2>${isNew ? 'Add account' : 'Edit account'}</h2><p class="sub">${isNew ? 'Connect one subscription login.' : esc(a.name)}</p>
    <div class="form">
      <div class="field full">Type<div class="prov-grid" id="f_provs">${S.providers.map((p) => `<button type="button" class="prov ${p.id === a.provider ? 'on' : ''}" data-prov="${p.id}">${Logos.tile(p.id, 'md')}<span>${esc(p.label)}</span></button>`).join('')}</div>
        <select id="f_provider" hidden>${S.providers.map((p) => `<option value="${p.id}" ${p.id === a.provider ? 'selected' : ''}>${p.label}</option>`).join('')}</select></div>
      <label class="field">Name<input id="f_name" value="${esc(a.name || '')}"></label>
      <label class="field">Label<input id="f_label" value="${esc(a.accountLabel || '')}" placeholder="Work, Personal, Max plan…"></label>
      <label class="field" id="f_model_wrap">Model<input id="f_model" value="${esc(a.model || '')}" placeholder="Default"></label>
      <label class="field" id="f_daily_wrap">Daily prompt limit<input id="f_daily" type="number" min="0" value="${a.dailyPrompts || ''}" placeholder="None"><span class="help">The number your plan allows per day, for the meter. Gemini shows it in its own limit message.</span></label>
      <div class="field full" id="f_perm_wrap">Permissions
        <div class="seg" id="f_seg"><span class="seg-ind"></span>
          <button data-v="safe">Read only</button><button data-v="auto_edit">Edit files</button><button data-v="full">Full access</button></div>
        <span class="help" id="f_seg_help"></span></div>
      <label class="field cli-only">5-hour token budget<input id="f_l5" type="number" min="0" value="${(a.limits || {}).tokens5h || ''}" placeholder="Optional"><span class="help">Only used when the real plan limit cannot be read.</span></label>
      <label class="field cli-only">Weekly token budget<input id="f_lw" type="number" min="0" value="${(a.limits || {}).tokensWeek || ''}" placeholder="Optional"></label>
      <label class="field full cli-only">CLI location<input id="f_cli" value="${esc(a.cliPath || '')}" placeholder="Found automatically"></label>
      <label class="field full" id="f_extra_wrap">Arguments<input id="f_extra" value="${esc(a.extraArgs || '')}" placeholder="The prompt is sent on standard input"></label>
      <label class="check full cli-only"><input type="checkbox" id="f_default" ${a.useDefaultLogin ? 'checked' : ''}><span>Use the sign-in already on this PC<span class="help">For one account per type that you signed into before installing Hivemind.</span></span></label>
      <label class="check full" id="f_share_wrap"><input type="checkbox" id="f_share" ${a.shareSetup !== false ? 'checked' : ''}><span>Use my skills, plugins and MCP servers<span class="help">Links the skills, slash commands, subagents, plugins, MCP servers and memory files from your main install into this account, so it works like the real app. Sign-ins are never shared.</span></span></label>
      <label class="check full" id="f_plain_wrap"><input type="checkbox" id="f_plain" ${a.plainOutput ? 'checked' : ''}><span>Plain text output<span class="help">Only for older Gemini CLI versions that fail with structured output.</span></span></label>
    </div>
    <div class="setup" id="f_note"></div>
    <div class="modal-actions"><button class="btn ghost" id="f_cancel">Cancel</button><button class="btn primary" id="f_save">${isNew ? 'Add account' : 'Save'}</button></div>`, (m) => {
    const segHelp = { safe: 'Can read files and answer. Cannot change anything.', auto_edit: 'Can edit files inside the chat\'s working folder.', full: 'Can run any command without a sandbox. Use with care.' };
    const syncSeg = () => {
      let on = null;
      for (const b of $$('#f_seg button', m)) { b.classList.toggle('on', b.dataset.v === approval); if (b.dataset.v === approval) on = b; }
      const ind = $('.seg-ind', m);
      ind.style.width = on.offsetWidth + 'px';
      ind.style.transform = `translateX(${on.offsetLeft}px)`;
      $('#f_seg_help', m).textContent = segHelp[approval];
    };
    $('#f_seg', m).onclick = (e) => { const b = e.target.closest('button'); if (b) { approval = b.dataset.v; syncSeg(); } };
    requestAnimationFrame(syncSeg);
    const sync = () => {
      const p = $('#f_provider', m).value;
      const web = /-web$/.test(p);
      for (const el of $$('.cli-only', m)) el.style.display = web ? 'none' : '';
      $('#f_model_wrap', m).style.display = web ? 'none' : '';
      $('#f_perm_wrap', m).style.display = web ? 'none' : '';
      $('#f_daily_wrap', m).style.display = web ? '' : 'none';
      $('#f_extra_wrap', m).style.display = p === 'custom' ? '' : 'none';
      $('#f_plain_wrap', m).style.display = p === 'gemini' ? '' : 'none';
      $('#f_share_wrap', m).style.display = p === 'custom' || web || $('#f_default', m).checked ? 'none' : '';
      if (isNew && !$('#f_name', m).dataset.touched) $('#f_name', m).value = `${web ? provLabel(p) : provLabel(p).split(' ')[0]} ${count(p) + 1}`;
      if (isNew) $('#f_default', m).checked = p === 'antigravity' && count(p) === 0;
      if (isNew && web && !$('#f_daily', m).dataset.touched) $('#f_daily', m).value = p === 'gemini-web' ? 100 : '';
      $('#f_note', m).innerHTML = SETUP[p];
    };
    $('#f_name', m).oninput = (e) => (e.target.dataset.touched = 1);
    $('#f_daily', m).oninput = (e) => (e.target.dataset.touched = 1);
    $('#f_provider', m).onchange = sync;
    $('#f_provs', m).onclick = (e) => {
      const b = e.target.closest('[data-prov]');
      if (!b) return;
      $$('#f_provs .prov', m).forEach((x) => x.classList.toggle('on', x === b));
      $('#f_provider', m).value = b.dataset.prov;
      sync();
    };
    $('#f_default', m).onchange = sync;
    sync();
    if (!isNew) $('#f_name', m).dataset.touched = 1;
    $('#f_cancel', m).onclick = closeModal;
    $('#f_save', m).onclick = async () => {
      const saved = await call('agent:save', {
        id: a.id, color: a.color,
        provider: $('#f_provider', m).value, name: $('#f_name', m).value, accountLabel: $('#f_label', m).value,
        model: $('#f_model', m).value, approval, cliPath: $('#f_cli', m).value,
        extraArgs: $('#f_extra', m).value, useDefaultLogin: $('#f_default', m).checked, plainOutput: $('#f_plain', m).checked, shareSetup: $('#f_share', m).checked,
        limits: { tokens5h: $('#f_l5', m).value, tokensWeek: $('#f_lw', m).value }, dailyPrompts: $('#f_daily', m).value,
      });
      const i = S.config.agents.findIndex((x) => x.id === saved.id);
      if (i >= 0) S.config.agents[i] = saved; else S.config.agents.push(saved);
      closeModal();
      const web = /-web$/.test(saved.provider);
      toast(isNew ? (web ? `${saved.name} added. Sign in in the window that opens.` : `${saved.name} added. Choose Sign in to connect it.`) : 'Saved.');
      if (isNew && web) { S.pick = saved.id; render(); return webSignIn(saved.id, true); }
      render();
    };
  });
}

// ---------- web chats (Gemini app, ChatGPT app) ----------
// The site is never shown in the app. You chat here; Hivemind types into a hidden page.
// Sign-in is the one step that opens the real site, in its own small window.
async function webSignIn(id, quiet) {
  const a = cfgAgent(id);
  if (!a) return;
  if (!quiet) toast(`Sign in to ${provLabel(a.provider)} in the window that opened. It closes by itself.`);
  const r = await call('web:signIn', id);
  if (r && r.signedIn) toast(`${a.name} is ready. Chat with it here.`);
}
async function webSignOut(id) {
  if (!(await confirmBox('Sign out of this web account?', 'Its cookies and saved site data are removed from Hivemind.', 'Sign out'))) return;
  await call('web:signOut', id);
  toast('Signed out.');
}

// ---------- settings ----------
const SET_SECTIONS = [['general', 'General', 'gear'], ['remote', 'Phone remote', 'phone'], ['appearance', 'Appearance', 'theme'], ['github', 'GitHub', 'github'], ['usage', 'Usage and limits', 'gauge'], ['team', 'Team mode', 'team'], ['accounts', 'New accounts', 'accounts'], ['brain', 'Brain', 'brain'], ['updates', 'Updates', 'download'], ['data', 'Data', 'inbox'], ['keys', 'Shortcuts', 'keyboard']];
function segCtl(key, opts, raw) {
  const v = setting(key);
  return `<div class="seg sm" data-set="${key}"><span class="seg-ind"></span>${opts.map(([val, label]) => `<button data-v='${JSON.stringify(val)}' class="${v === val ? 'on' : ''}">${raw ? label : esc(label)}</button>`).join('')}</div>`;
}
const ACCENTS = [['model', 'Follow model', 'conic-gradient(#e8774f, #8f7cf0, #2f71e3, #9bcf3c, #e8774f)'], ['cobalt', 'Cobalt', '#2f71e3'], ['iris', 'Iris', '#8f7cf0'], ['amber', 'Amber', '#f2a93b'], ['mono', 'Monochrome', '#d6d8dc']];
function toggleCtl(key) {
  return `<button class="switch ${setting(key) ? 'on' : ''}" data-tog="${key}" role="switch" aria-checked="${!!setting(key)}"><i></i></button>`;
}
function setRow(title, desc, ctl) {
  return `<div class="set-row"><div class="set-t"><div class="n">${title}</div>${desc ? `<div class="d">${desc}</div>` : ''}</div><div class="set-c">${ctl}</div></div>`;
}
function updateText() {
  const u = S.update || {};
  return { checking: 'Checking for updates…', downloading: `Downloading ${u.version || 'update'} · ${Math.round(u.percent || 0)}%`, ready: `Version ${u.version} is ready. Restart to install.`, current: 'You have the latest version.', error: u.message || 'Could not check for updates.' }[u.state] || 'Updates come from GitHub Releases.';
}
function renderSettings() {
  setTop(`<span class="grow"></span>${searchBtn()}`);
  wireTop();
  const theme = document.documentElement.dataset.theme;
  const keys = [['New chat', `${MOD} N`], ['New team chat', `${MOD} ⇧ N`], ['Search and commands', `${MOD} K`], ['Overview, Terminal, Brain, Accounts', `${MOD} 1 – 4`], ['GitHub', `${MOD} ⇧ G`], ['Show or hide the side bar', `${MOD} B`], ['Settings', `${MOD} ,`], ['Send message', setting('sendKey') === 'mod-enter' ? `${MOD} Enter` : 'Enter'], ['New line', setting('sendKey') === 'mod-enter' ? 'Enter' : '⇧ Enter'], ['Close a dialog', 'Esc']];
  main().innerHTML = `<div class="page settings"><div class="page-in">
    <div class="page-head"><div><h1>Settings</h1><p>How Hivemind looks, behaves and watches your plans.</p></div></div>
    <div class="set-wrap">
      <nav class="set-nav" id="setNav">${SET_SECTIONS.map(([id, label, ic], i) => `<button data-sec="${id}" class="${i ? '' : 'on'}">${icon(ic, 15)}${label}</button>`).join('')}</nav>
      <div class="set-body" id="setBody">
        <section id="sec-general"><h3>General</h3><div class="set-card">
          ${setRow('Default working folder', esc(S.config.defaultWorkspace), '<button class="btn sm" id="sWs">Change</button>')}
          ${setRow('Send messages with', 'The other key adds a new line.', segCtl('sendKey', [['enter', 'Enter'], ['mod-enter', `${MOD} Enter`]]))}
          ${setRow('Reply style', 'For every account and team member. Caveman keeps facts and code exact but drops filler, so replies cost fewer tokens.', segCtl('caveman', [['off', 'Normal'], ['lite', 'Brief'], ['full', 'Caveman'], ['ultra', 'Ultra']]))}
          ${setRow('Notify me when work finishes', 'A desktop notice when a chat or team run ends while Hivemind is in the background.', toggleCtl('notifyDone'))}
        </div></section>
        <section id="sec-remote"><h3>Phone remote</h3><div class="set-card" id="remoteCard">${remoteCardHtml()}</div></section>
        <section id="sec-appearance"><h3>Appearance</h3><div class="set-card">
          <div class="set-row col"><div class="set-t"><div class="n">Theme</div></div>
            <div class="themes">${THEMES.map((t) => `<button class="theme-card ${theme === t.id ? 'on' : ''}" data-theme-pick="${t.id}">
              <div class="sw" style="background:${t.bg}"><span class="bar" style="background:${t.side}"></span><i></i><u></u><b style="background:${t.accent}"></b></div>
              <div class="nm">${t.name}</div><div class="ds">${t.desc}</div></button>`).join('')}</div></div>
          ${setRow('Your name', 'Used in the greeting.', `<input class="set-in" id="sName" maxlength="40" value="${esc(setting('userName') || '')}" placeholder="${esc((S.sys && S.sys.user) || 'Your name')}">`)}
          ${setRow('Contrast', '', segCtl('contrast', [['default', 'Default'], ['strong', 'Strong']]))}
          ${setRow('Font', '', segCtl('font', [['google', 'Google Sans'], ['system', 'System'], ['mono', 'Mono']]))}
          ${setRow('Text size', '', segCtl('fontSize', [[12.5, 'Small'], [13.5, 'Default'], [14.5, 'Large'], [15.5, 'Larger']]))}
          ${setRow('Density', 'Compact fits more on screen.', segCtl('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']]))}
          ${setRow('Conversation steps', 'Verbose opens every step an agent took.', segCtl('steps', [['default', 'Default'], ['verbose', 'Verbose']]))}
        </div>
        <h4 class="set-sub">Prism</h4><div class="set-card">
          ${setRow('Accent tone', 'Active controls, focus rings and charts. Follow model takes the color of the account you are talking to.', segCtl('accent', ACCENTS.map(([k, l, c]) => [k, `<i class="dot" style="background:${c}"></i>${l}`]), true))}
          ${setRow('Corner radius', 'Composer, cards and popovers.', segCtl('radius', [['sharp', 'Sharp'], ['balanced', 'Balanced'], ['soft', 'Soft']]))}
          ${setRow('Ambient glow', 'Strength of the aurora and the edge glow on the text box.', segCtl('glow', [[0, '0%'], [35, '35%'], [70, '70%'], [100, '100%']]))}
          ${setRow('Dark horizon', 'Brightness and reach of the aurora behind the chat.', segCtl('horizon', [['subtle', 'Subtle'], ['balanced', 'Balanced'], ['vivid', 'Vivid']]))}
          ${setRow('Glyph field', 'Drifting code glyphs behind the chat.', toggleCtl('glyphs'))}
          ${setRow('Mascots', 'Ember and Iris sit on the text box, bounce while agents work and send hearts.', toggleCtl('mascots'))}
          ${setRow('Motion level', 'Springs, streaming text and scene animations.', segCtl('motion', [['off', 'Off'], ['subtle', 'Subtle'], ['standard', 'Standard'], ['ultra', 'Ultra']]))}
        </div></section>
        <section id="sec-github"><h3>GitHub</h3><div class="set-card">
          ${setRow('Account', `<span id="ghStatus">${githubStatusText()}</span>`, S.github && S.github.signedIn ? '<button class="btn sm ghost" data-gh="logout">Sign out</button><button class="btn sm" data-gh="refresh">Check</button>' : '<button class="btn sm primary" data-gh="connect">Connect GitHub</button>')}
          ${setRow('Let agents use GitHub', 'Every coding account gets your GitHub sign-in for git push and the gh CLI: pull requests, issues, Actions. Claude and Codex get permission for git and gh commands.', toggleCtl('githubForAgents'))}
          ${setRow('When an agent finishes', 'Push straight to the branch the folder is on, or to a new branch with a pull request.', segCtl('githubPush', [['direct', 'Push straight'], ['branch', 'Branch and PR']]))}
          ${setRow('GitHub page', 'Commit, push, pull requests, issues, releases and Actions for any working folder.', '<button class="btn sm" id="sGhPage">' + icon('github', 13) + 'Open</button>')}
          ${setRow('Use GitHub sign-in for git', 'Sets git to push and pull with your GitHub CLI sign-in (gh auth setup-git).', '<button class="btn sm" data-gh="setupGit">Set up</button>')}
          ${setRow('Clone a repository', `Into ${esc(S.config.defaultWorkspace)}`, '<button class="btn sm" data-gh="repos">Clone…</button>')}
          ${setRow('GitHub Copilot', 'Add your Copilot plan as an account. It joins chats and team mode like the others.', '<button class="btn sm" data-gh="copilot">Add Copilot account</button>')}
        </div></section>
        <section id="sec-usage"><h3>Usage and limits</h3><div class="set-card">
          ${setRow('Show usage under the text box', 'Like the Claude Code status line: plan use and reset time for the account you are talking to.', toggleCtl('composerUsage'))}
          ${setRow('Read plan limits every', 'Also read after every run.', segCtl('refreshMin', [[2, '2 min'], [5, '5 min'], [10, '10 min'], [30, '30 min']]))}
          ${setRow('Warn me at', 'Meters turn amber from this point.', segCtl('warnPct', [[70, '70%'], [80, '80%'], [90, '90%']]))}
          ${setRow('Read limits now', 'From Claude, ChatGPT and Antigravity.', '<button class="btn sm" id="sRefresh">' + icon('refresh', 13) + 'Refresh</button>')}
        </div></section>
        <section id="sec-team"><h3>Team mode</h3><div class="set-card">
          ${setRow('Skip members above', 'Team mode does not give work to an account whose plan use is past this point.', segCtl('teamMaxPct', [[90, '90%'], [95, '95%'], [98, '98%'], [100, 'Never skip']]))}
        </div></section>
        <section id="sec-accounts"><h3>New accounts</h3><div class="set-card">
          ${setRow('Default permissions', 'You can change it per account.', segCtl('defaultApproval', [['safe', 'Read only'], ['auto_edit', 'Edit files'], ['full', 'Full access']]))}
          ${setRow('Share my skills, plugins and MCP servers', 'New accounts link the setup from your main install.', toggleCtl('shareSetup'))}
          ${setRow('Manage accounts', `${S.agents.length} connected`, '<button class="btn sm" id="sAcc">Open Accounts</button>')}
        </div></section>
        <section id="sec-brain"><h3>Brain</h3><div class="set-card">
          ${setRow('Brain folder', `<span id="sBrainDir">${esc(S.brainDir || 'Your Hivemind data folder')}</span>`, '<button class="btn sm ghost" id="sBrainOpen">Open</button><button class="btn sm" id="sBrainPick">Change</button>')}
        </div></section>
        <section id="sec-updates"><h3>Updates</h3><div class="set-card">
          ${setRow(`Hivemind ${esc(S.version || '')}`, `<span id="sUpd">${esc(updateText())}</span>`, S.update && S.update.state === 'ready' ? '<button class="btn sm primary" id="sInstall">Restart to update</button>' : '<button class="btn sm" id="sCheck">Check now</button>')}
          ${setRow('Download updates on their own', 'New versions install the next time you restart.', toggleCtl('autoUpdate'))}
        </div></section>
        <section id="sec-data"><h3>Data</h3><div class="set-card">
          ${setRow('Data folder', esc(S.dataDir || ''), '<button class="btn sm ghost" id="sData">Open</button>')}
          ${setRow('Delete chats', `${S.threads.filter((t) => !t.pinned).length} chats that are not pinned. The brain is kept.`, '<button class="btn sm danger-ghost" id="sClear">Delete…</button>')}
        </div></section>
        <section id="sec-keys"><h3>Shortcuts</h3><div class="set-card">
          ${keys.map(([k, v]) => setRow(esc(k), '', `<span class="kbd lg">${esc(v)}</span>`)).join('')}
        </div></section>
      </div></div></div></div>`;
  enterIfNew('settings');
  wireRemote();
  requestAnimationFrame(() => $$('.settings .seg').forEach(moveSeg));
  hive.call('brain:summary').then((b) => { if (b && b.dir) { S.brainDir = b.dir; const el = $('#sBrainDir'); if (el) el.textContent = b.dir; } });
  $('#sName').onchange = (e) => saveSetting('userName', e.target.value.trim().slice(0, 40));
  const body = $('#setBody');
  const scroller = $('.settings');
  $('#setNav').onclick = (e) => { const b = e.target.closest('[data-sec]'); if (b) $(`#sec-${b.dataset.sec}`).scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); };
  scroller.onscroll = () => {
    let cur = SET_SECTIONS[0][0];
    for (const [id] of SET_SECTIONS) { const el = $(`#sec-${id}`); if (el && el.getBoundingClientRect().top < 160) cur = id; }
    $$('#setNav button').forEach((b) => b.classList.toggle('on', b.dataset.sec === cur));
  };
  body.onclick = async (e) => {
    const sb = e.target.closest('.seg[data-set] button');
    if (sb) { const seg = sb.closest('.seg'); saveSetting(seg.dataset.set, JSON.parse(sb.dataset.v)); $$('button', seg).forEach((x) => x.classList.toggle('on', x === sb)); moveSeg(seg); return; }
    const tg = e.target.closest('[data-tog]');
    if (tg) { const v = !tg.classList.contains('on'); tg.classList.toggle('on', v); tg.setAttribute('aria-checked', v); saveSetting(tg.dataset.tog, v); return; }
    const th = e.target.closest('[data-theme-pick]');
    if (th) { setTheme(th.dataset.themePick); $$('.theme-card').forEach((x) => x.classList.toggle('on', x === th)); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.gh) { await ghAction(b.dataset.gh); if (['logout', 'refresh'].includes(b.dataset.gh)) renderSettings(); return; }
    if (b.id === 'sWs') { const p = await call('dialog:pickFolder', 'Default working folder'); if (p) { S.config = await call('config:set', { defaultWorkspace: p }); renderSettings(); } }
    if (b.id === 'sRefresh') { b.classList.add('spinning'); try { await call('usage:refresh'); toast('Plan limits updated.'); } finally { b.classList.remove('spinning'); } }
    if (b.id === 'sAcc') go('accounts');
    if (b.id === 'sGhPage') go('github');
    if (b.id === 'sBrainOpen') call('brain:openFolder');
    if (b.id === 'sBrainPick') { const r = await call('brain:chooseFolder'); if (r.dir) { S.brainDir = r.dir; renderSettings(); } }
    if (b.id === 'sCheck') checkUpdates();
    if (b.id === 'sInstall') call('update:install');
    if (b.id === 'sData') call('shell:openPath', S.dataDir);
    if (b.id === 'sClear') {
      const list = S.threads.filter((t) => !t.pinned);
      if (!list.length) return toast('No chats to delete.');
      if (!(await confirmBox(`Delete ${list.length} ${list.length === 1 ? 'chat' : 'chats'}?`, 'Pinned chats and the brain are kept.'))) return;
      for (const t of list) await call('thread:delete', t.id);
      toast('Chats deleted.');
      renderSettings();
    }
  };
}
// ---------- phone remote ----------
function openRemote() {
  go('settings');
  setTimeout(() => { const el = $('#sec-remote'); if (el) el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); }, 60);
}
function paintRemoteDot() {
  const b = $('#phoneBtn');
  if (!b) return;
  b.classList.toggle('on', !!(S.remote && S.remote.on));
  b.classList.toggle('linked', !!(S.remote && S.remote.clients));
}
const RC_KINDS = { relay: ['Anywhere', 'globe'], lan: ['Same Wi-Fi', 'wifi'], vpn: ['Tailscale / VPN', 'shield'], tunnel: ['Cloudflare', 'globe'] };
function relayRow(r) {
  const x = r.relay || {};
  const text = !x.on ? (x.builtIn ? 'Reach this computer from any network. Messages are encrypted on both ends; the relay cannot read them.' : 'Reach this computer from any network through your own relay. Paste its address, then scan the QR code again. Messages are encrypted on both ends; the relay cannot read them.')
    : x.state === 'on' ? `<span class="rc-live ${x.phones ? 'on' : ''}"><i></i>${x.phones ? `Connected · ${x.phones} phone${x.phones > 1 ? 's' : ''}` : 'Connected · the QR code now works anywhere'}</span>`
    : x.error ? esc(x.error) : 'Connecting…';
  return `${setRow('Hivemind relay', text, `<button class="switch ${x.on ? 'on' : ''}" id="rcRelay" role="switch" aria-checked="${!!x.on}"><i></i></button>`)}
    <div class="rc-relay"><input class="set-in" id="rcRelayUrl" placeholder="${x.builtIn ? 'Own relay address (optional, leave empty for the built-in one)' : 'https://hivemind-relay.you.workers.dev'}" value="${esc(x.url || '')}" spellcheck="false"></div>`;
}
// A short code for a phone that opens the relay page by itself, like an app on its home screen.
function codeRow(r) {
  const c = S.pairCode && S.pairCode.expires > Date.now() ? S.pairCode : null;
  const host = String((c && c.url) || r.relay.url || r.relay.builtIn || '').replace(/^https?:\/\//, '');
  const text = c ? `On your phone, open <b>${esc(host)}</b> and type <b class="rc-code">${esc(c.code)}</b>. It works once, for 10 minutes.`
    : `No camera needed: open <b>${esc(host)}</b> on your phone and type a code from here.`;
  return setRow('Pair with a code', text, `<button class="btn sm ${c ? 'ghost' : ''}" id="rcCode">${icon('phone', 13)}${c ? 'New code' : 'Get code'}</button>`);
}
const rcPick = () => { const r = S.remote || { urls: [] }; return r.urls.find((u) => u.kind === S.remoteKind) || r.urls[0]; };
function remoteCardHtml() {
  const r = S.remote || { on: false, urls: [] };
  if (!r.on) {
    return `${setRow('Control Hivemind from your phone', 'Chat, start team runs, watch agents work and stop them from any phone browser. The phone pairs once with a QR code.', '<button class="switch" id="rcTog" role="switch" aria-checked="false"><i></i></button>')}
      ${r.error ? `<div class="rc-err">${icon('alert', 14)}${esc(r.error)}</div>` : ''}`;
  }
  const pick = rcPick();
  const tun = r.tunnel || {};
  return `${setRow('Control Hivemind from your phone', `<span class="rc-live ${r.clients ? 'on' : ''}"><i></i>${r.clients ? `${r.clients} phone${r.clients > 1 ? 's' : ''} connected` : 'On · waiting for a phone'}</span>`, '<button class="switch on" id="rcTog" role="switch" aria-checked="true"><i></i></button>')}
    <div class="rc-pair">
      <div class="rc-qr" id="rcQr"><div class="rc-scan"></div></div>
      <div class="rc-side">
        <div class="rc-steps"><div><b>1</b>Open the camera on your phone.</div><div><b>2</b>Scan the code. Hivemind opens in the browser.</div><div><b>3</b>${r.relay && r.relay.state === 'on' ? 'For an app icon: Add to Home Screen, open it, then type a pairing code from below.' : 'Share → Add to Home Screen gives it an app icon.'}</div></div>
        ${pick ? `<div class="rc-kinds">${r.urls.map((u) => `<button class="chip ${u === pick ? 'on' : ''}" data-rk="${u.kind}">${icon((RC_KINDS[u.kind] || RC_KINDS.lan)[1], 13)}${(RC_KINDS[u.kind] || RC_KINDS.lan)[0]}</button>`).join('')}</div>
          <div class="rc-url"><code>${esc(pick.url)}</code><button class="btn sm ghost" id="rcCopy">${icon('copy', 13)}Copy link</button></div>`
    : '<div class="rc-err">No network found. Connect this computer to Wi-Fi.</div>'}
      </div>
    </div>
    ${relayRow(r)}
    ${r.relay && r.relay.state === 'on' ? codeRow(r) : ''}
    ${r.relay && r.relay.state === 'on' ? colabRow(r) : ''}
    ${setRow('Cloudflare link', r.cloudflared ? (tun.state === 'on' ? 'On, through a private Cloudflare link (HTTPS). The link changes each time.' : tun.error ? esc(tun.error) : 'For a phone on mobile data. Uses a free Cloudflare quick tunnel.') : 'Install cloudflared, or put Tailscale on both devices. Without one, the phone must be on the same Wi-Fi.',
    r.cloudflared ? `<button class="btn sm ${tun.state === 'on' ? 'ghost' : ''} ${tun.state === 'starting' ? 'busy' : ''}" id="rcTun">${icon('globe', 13)}${tun.state === 'on' ? 'Turn off' : tun.state === 'starting' ? 'Starting…' : 'Turn on'}</button>` : '<button class="btn sm ghost" id="rcGetCf">Get cloudflared</button>')}
    ${setRow('Pairing key', 'A new key unpairs every phone.', '<button class="btn sm ghost" id="rcRotate">New key</button>')}
    ${setRow('Port', 'Change it if another app uses this one.', `<input class="set-in sm" id="rcPort" value="${r.port}" inputmode="numeric" maxlength="5">`)}`;
}
// Hivemind in Google Colab: runs the AIs while this computer is off, started from the phone.
function colabRow(r) {
  return setRow('Run in Colab when this computer is off',
    'Your phone gets a Run now in Colab button while this computer is off. Copy the key once into the notebook\'s secrets (HIVEMIND_KEY). It uses your Colab credits only while it runs, and stops itself after 10 quiet minutes or when this computer is back.',
    `<div class="rc-colab"><button class="btn sm" id="rcColabKey">${icon('copy', 13)}Copy Colab key</button><button class="btn sm ghost" id="rcColabLogins">${icon('login', 13)}Logins for Colab</button>${r.cloudNotebook ? `<button class="btn sm ghost" id="rcColabOpen">${icon('globe', 13)}Open notebook</button>` : ''}</div>`);
}

// Each account's Colab secret name. Accounts of one AI are numbered in this list's order, the same
// order Hivemind in Colab hands out the logins (Gemini and Antigravity share GEMINI_API_KEY).
function colabSecrets() {
  const base = { claude: 'CLAUDE_CODE_OAUTH_TOKEN', codex: 'CODEX_AUTH_JSON', gemini: 'GEMINI_API_KEY', antigravity: 'GEMINI_API_KEY' };
  const n = {};
  const out = [];
  for (const a of S.agents) {
    const b = base[a.provider];
    if (!b) continue;
    n[b] = (n[b] || 0) + 1;
    out.push({ a, secret: n[b] === 1 ? b : `${b}_${n[b]}` });
  }
  return out;
}
function colabLoginsMenu(anchor) {
  const list = colabSecrets();
  if (!list.length) return toast('Add a Claude, Codex, Gemini or Antigravity account first.', true);
  openMenu(anchor, [
    { label: 'Pick an account. Its Colab secret name is under it.' },
    ...list.map(({ a, secret }) => ({
      lead: icon(a.provider === 'codex' ? 'copy' : a.provider === 'claude' ? 'terminal' : 'sparkle'),
      html: esc(a.name) + (a.accountLabel ? ` <span class="muted">${esc(a.accountLabel)}</span>` : ''),
      sub: a.provider === 'codex' ? `Copy login as ${secret}` : a.provider === 'claude' ? `Get a token as ${secret}` : `Google AI Studio key as ${secret}`,
      info: a.provider !== 'codex' && a.provider !== 'claude',
      run: async () => {
        let r; try { r = await call('colab:login', a.id); } catch { return; }
        if (!r) return;
        if (r.error) return toast(r.error, true);
        if (r.copied) return toast(`${a.name}'s login copied. In Colab, add it as the secret ${secret}. Anyone with it can use this account.`);
        if (r.manual) return toast(`Run this in a terminal, then paste the token as ${secret}: ${r.manual}`);
        toast(`A console opened for ${a.name}. Paste the token it prints as the Colab secret ${secret}.`);
      },
    })),
  ]);
}
async function drawQr() {
  const r = S.remote;
  const box = $('#rcQr');
  const pick = rcPick();
  if (!box || !r || !r.on || !pick) return;
  const q = await call('remote:qr', pick.pair);
  if (!q || !q.d) return;
  const pad = 2;
  const n = q.n + pad * 2;
  box.innerHTML = `<svg viewBox="${-pad} ${-pad} ${n} ${n}" shape-rendering="crispEdges"><rect x="${-pad}" y="${-pad}" width="${n}" height="${n}" fill="#fff"/><path d="${q.d}" fill="#0b0c10"/></svg><div class="rc-scan"></div>`;
  box.classList.add('ready');
}
function paintRemote() {
  const card = $('#remoteCard');
  if (!card) return;
  card.innerHTML = remoteCardHtml();
  wireRemote();
}
function wireRemote() {
  const card = $('#remoteCard');
  if (!card) return;
  if (!S.remote) { call('remote:status').then((r) => { if (r && !r.error) { S.remote = r; paintRemote(); } }); return; }
  drawQr();
  card.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    e.stopPropagation();
    if (b.id === 'rcTog') {
      b.classList.toggle('on');
      const r = await call(S.remote.on ? 'remote:stop' : 'remote:start');
      if (r && !r.error) S.remote = r;
      paintRemote();
      if (S.remote.on && !S.remote.error) toast('Remote control is on. Scan the code with your phone.');
    }
    if (b.dataset.rk) { S.remoteKind = b.dataset.rk; paintRemote(); }
    if (b.id === 'rcCopy') {
      await call('clip:write', rcPick().pair);
      toast('Link copied. It holds your pairing key, so send it only to yourself.');
    }
    if (b.id === 'rcRelay') {
      const url = ($('#rcRelayUrl') || {}).value || '';
      const on = !(S.remote.relay && S.remote.relay.on);
      if (on && !url.trim() && !(S.remote.relay && S.remote.relay.builtIn)) { toast('Paste your relay address first.', true); $('#rcRelayUrl').focus(); return; }
      const r = await call('remote:relay', { on, url: url.trim() });
      if (r && !r.error) { S.remote = r; if (on) S.remoteKind = 'relay'; paintRemote(); } else if (r) toast(r.error, true);
    }
    if (b.id === 'rcCode') {
      b.classList.add('busy');
      const c = await call('remote:paircode');
      if (!c || c.error) { b.classList.remove('busy'); toast((c && c.error) || 'Could not make a code.', true); return; }
      S.pairCode = c;
      paintRemote();
      clearTimeout(S.pairCodeTimer);
      S.pairCodeTimer = setTimeout(() => { if (S.pairCode === c) { S.pairCode = null; paintRemote(); } }, Math.max(1000, c.expires - Date.now()));
    }
    if (b.id === 'rcColabKey') {
      const k = await call('remote:cloudkey');
      if (!k || !k.key) return;
      await call('clip:write', k.key);
      toast('Colab key copied. Paste it as the HIVEMIND_KEY secret in Colab. Anyone with it can act as this computer.');
    }
    if (b.id === 'rcColabOpen') call('shell:openExternal', S.remote.cloudNotebook);
    if (b.id === 'rcColabLogins') colabLoginsMenu(b);
    if (b.id === 'rcTun') { const r = await call('remote:tunnel', S.remote.tunnel.state !== 'on'); if (r && !r.error) { S.remote = r; paintRemote(); } else if (r) toast(r.error, true); }
    if (b.id === 'rcGetCf') call('shell:openExternal', 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
    if (b.id === 'rcRotate') {
      if (!(await confirmBox('Make a new pairing key?', 'Every paired phone must scan the new code.'))) return;
      S.remote = await call('remote:rotate');
      S.pairCode = null;
      paintRemote();
      toast('New key made. Old phones are unpaired.');
    }
  };
  const ru = $('#rcRelayUrl');
  if (ru) ru.onchange = async () => { const r = await call('remote:relay', { url: ru.value.trim() }); if (r && !r.error) { S.remote = r; paintRemote(); } else if (r) toast(r.error, true); };
  const port = $('#rcPort');
  if (port) port.onchange = async () => { const r = await call('remote:port', +port.value); if (r && !r.error) { S.remote = r; paintRemote(); } else if (r) toast(r.error, true); };
}

function moveSeg(seg) {
  const on = $('button.on', seg);
  const ind = $('.seg-ind', seg);
  if (!on || !ind) return;
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
}
async function saveSetting(k, v) {
  S.config.settings = { ...(S.config.settings || {}), [k]: v };
  applySettings();
  const c = await call('config:set', { settings: { [k]: v } });
  if (c && c.settings) S.config.settings = c.settings;
}
function applySettings() {
  const st = (S.config && S.config.settings) || {};
  const r = document.documentElement;
  r.dataset.density = st.density || 'comfortable';
  r.style.setProperty('--fs', (st.fontSize || 13.5) + 'px');
  r.dataset.accent = st.accent || 'cobalt';
  r.dataset.radius = st.radius || 'balanced';
  r.dataset.horizon = st.horizon || 'balanced';
  r.dataset.contrast = st.contrast || 'default';
  r.dataset.font = st.font || 'google';
  r.dataset.motion = st.motion || 'standard';
  r.style.setProperty('--glow', String((st.glow ?? 100) / 100));
  r.classList.toggle('calm', st.motion === 'off' || !!st.reduceMotion);
  if ((st.sideOpen === false) !== document.body.classList.contains('side-off')) sideClass(st.sideOpen !== false);
  r.dataset.os = IS_MAC ? 'mac' : 'other';
  r.classList.toggle('no-glyphs', st.glyphs === false);
  applyAccent();
  startGlyphs();
}

// ---------- command palette ----------
const PAL = { items: [], sel: 0 };
function paletteItems() {
  const items = [
    { g: 'Actions', ic: 'plus', t: 'New chat', k: `${MOD} N`, run: () => newChat() },
    { g: 'Actions', ic: 'team', t: 'New team chat', hint: 'Several accounts on one task', k: `${MOD} ⇧ N`, run: () => newChat(null, true) },
    { g: 'Actions', ic: 'phone', t: 'Control from phone', hint: 'Pair a phone with a QR code', run: openRemote },
    { g: 'Actions', ic: 'note', t: 'New brain note', run: newNote },
    { g: 'Actions', ic: 'refresh', t: 'Refresh plan limits', run: async () => { await call('usage:refresh'); toast('Plan limits updated.'); } },
    { g: 'Actions', ic: 'accounts', t: 'Add account', run: () => { go('accounts'); editAgent(); } },
    { g: 'Actions', ic: 'theme', t: 'Switch theme', run: toggleTheme },
    { g: 'Actions', ic: 'refresh', t: 'Check for updates', run: checkUpdates },
    ...(S.agents.some((a) => a.state === 'working') ? [{ g: 'Actions', ic: 'stop', t: 'Stop all accounts', run: () => call('agent:stopAll') }] : []),
    { g: 'Go to', ic: 'overview', t: 'Overview', k: `${MOD} 1`, run: () => go('overview') },
    { g: 'Go to', ic: 'terminal', t: 'Terminal', k: `${MOD} 2`, run: () => go('terminal') },
    { g: 'Go to', ic: 'brain', t: 'Brain', k: `${MOD} 3`, run: () => go('brain') },
    { g: 'Go to', ic: 'accounts', t: 'Accounts', k: `${MOD} 4`, run: () => go('accounts') },
    { g: 'Go to', ic: 'github', t: 'GitHub', hint: 'Push, pull requests, releases, Actions', k: `${MOD} ⇧ G`, run: () => go('github') },
    { g: 'Actions', ic: 'sidebar', t: document.body.classList.contains('side-off') ? 'Show side bar' : 'Hide side bar', k: `${MOD} B`, run: () => setSide(document.body.classList.contains('side-off')) },
    { g: 'Actions', ic: 'caveman', t: 'Reply style', hint: CAVE[setting('caveman') || 'full'][0], run: () => go('settings') },
    { g: 'Go to', ic: 'gear', t: 'Settings', k: `${MOD} ,`, run: () => go('settings') },
    ...S.agents.map((a) => ({ g: 'Chat with', ic: 'chat', t: a.name, hint: `${provLabel(a.provider)} · ${STATE_LABEL[a.state]}`, run: () => newChat(a.id) })),
    ...S.threads.map((t) => ({ g: 'Chats', ic: 'chat', t: t.title, hint: ago(t.updated), run: () => openThread(t.id) })),
    ...(S.notes || []).map((f) => ({ g: 'Brain notes', ic: 'note', t: f.name, hint: f.folder || 'brain', run: () => openNote(f.path) })),
  ];
  return items;
}
function openPalette() {
  closeMenu();
  hive.call('brain:list').then((l) => { if (Array.isArray(l)) { S.notes = l.slice(0, 200); if ($('#palBack').classList.contains('show')) { PAL.all = paletteItems(); drawPalette(); } } });
  PAL.all = paletteItems();
  PAL.sel = 0;
  $('#pal').innerHTML = `<div class="pal-in">${icon('search', 16)}<input id="palQ" placeholder="Search chats, accounts and commands" autocomplete="off" spellcheck="false"></div>
    <div class="pal-list" id="palList"></div>
    <div class="pal-foot"><span><span class="kbd">↑</span> <span class="kbd">↓</span> move</span><span><span class="kbd">Enter</span> open</span><span><span class="kbd">Esc</span> close</span></div>`;
  $('#palBack').classList.add('show');
  const q = $('#palQ');
  q.oninput = () => { PAL.sel = 0; drawPalette(); };
  q.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); PAL.sel = Math.min(PAL.items.length - 1, PAL.sel + 1); drawPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); PAL.sel = Math.max(0, PAL.sel - 1); drawPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(PAL.sel); }
  };
  drawPalette();
  q.focus();
}
function drawPalette() {
  const words = $('#palQ').value.toLowerCase().split(/\s+/).filter(Boolean);
  PAL.items = PAL.all.filter((it) => words.every((w) => `${it.t} ${it.g} ${it.hint || ''}`.toLowerCase().includes(w))).slice(0, 60);
  let g = '';
  $('#palList').innerHTML = PAL.items.map((it, i) => {
    const head = it.g !== g ? `<div class="pal-group">${esc((g = it.g))}</div>` : '';
    return `${head}<button class="pal-item ${i === PAL.sel ? 'on' : ''}" data-pi="${i}">${icon(it.ic, 15)}<span class="txt">${esc(it.t)}</span>${it.hint ? `<span class="hint">${esc(it.hint)}</span>` : ''}${it.k ? `<span class="kbd">${it.k}</span>` : ''}</button>`;
  }).join('') || '<div class="pal-empty">Nothing found.</div>';
  const on = $('#palList .pal-item.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
function runPalette(i) {
  const it = PAL.items[i];
  closePalette();
  if (it) it.run();
}
function closePalette() { $('#palBack').classList.remove('show'); }
$('#palBack').addEventListener('mousedown', (e) => { if (e.target.id === 'palBack') closePalette(); });
$('#pal').addEventListener('click', (e) => { const b = e.target.closest('[data-pi]'); if (b) runPalette(+b.dataset.pi); });
$('#pal').addEventListener('mousemove', (e) => {
  const b = e.target.closest('[data-pi]');
  if (b && +b.dataset.pi !== PAL.sel) { PAL.sel = +b.dataset.pi; $$('#palList .pal-item').forEach((x) => x.classList.toggle('on', x === b)); }
});

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenu(); closeModal(); closePalette(); return; }
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'k' || k === 'p') { e.preventDefault(); $('#palBack').classList.contains('show') ? closePalette() : openPalette(); }
  else if (k === 'n') { e.preventDefault(); newChat(null, e.shiftKey); }
  else if (['1', '2', '3'].includes(k)) { e.preventDefault(); go(['overview', 'brain', 'accounts'][+k - 1]); }
  else if (k === '`' || k === 'j') { e.preventDefault(); if (S.view === 'chat' && S.thread) cpToggle('term'); }
  else if (k === ',') { e.preventDefault(); go('settings'); }
  else if (k === 'b' && !e.shiftKey) { e.preventDefault(); setSide(document.body.classList.contains('side-off')); }
  else if (k === 'g' && e.shiftKey) { e.preventDefault(); go('github'); }
});

// ---------- live updates ----------
let ovTimer = null;
function scheduleOverview() {
  if (ovTimer) return;
  ovTimer = setTimeout(() => { ovTimer = null; if (S.view === 'overview') renderOverview(); }, 300);
}

hive.on('push:agents', (agents) => {
  S.agents = agents;
  prefetchModels();
  renderSide();
  syncMascots();
  if (S.view === 'overview') scheduleOverview();
  if (S.view === 'chat') refreshComposer();
  if (S.view === 'accounts' && !$('#modalBack').classList.contains('show')) renderAccounts();
});
hive.on('push:msg', ({ threadId, msg }) => {
  const was = lastStatus[msg.id];
  maybeNotify(threadId, msg);
  patchMsg(threadId, msg);
  if (was === 'running' && msg.status === 'done' && threadId === S.threadId) {
    Prism.heart('iris');
    const ws = S.thread && S.thread.workspace;
    if (ws) { S.git[ws] = null; fetchGit(ws); }
  }
});
hive.on('push:expo', ({ threadId, expo }) => {
  const t = S.thread;
  if (!t || t.id !== threadId) return;
  t.expo = expo;
  const slot = $('#expoSlot');
  if (slot) slot.innerHTML = '';
  if (S.view === 'chat') paintExpo();
});
hive.on('push:github', (g) => { S.github = g; rerenderGithub(); });
hive.on('push:remote', (r) => { const was = S.remote; S.remote = r; if (S.view === 'settings' && (!was || was.on !== r.on || was.clients !== r.clients || (was.tunnel || {}).state !== r.tunnel.state || was.urls.length !== r.urls.length)) paintRemote(); paintRemoteDot(); });
// New messages in the open chat: add them below the others instead of redrawing everything.
function appendNewMsgs(old, t) {
  const box = $('.chat .msgs');
  if (!old || !box || !old.messages.length || t.messages.length < old.messages.length) return false;
  if (old.messages.some((m, i) => t.messages[i].id !== m.id)) return false;
  if (!old.messages.every((m) => box.querySelector(`[data-mid="${m.id}"]`))) return false;
  const sc = $('#scroll');
  const near = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
  for (const m of t.messages.slice(old.messages.length)) {
    const el = htmlNode(msgHtml(m));
    if (!el) return false;
    el.classList.add('pop-in');
    box.appendChild(el);
  }
  for (const m of t.messages.slice(0, old.messages.length)) {
    const el = box.querySelector(`[data-mid="${m.id}"]`);
    if (el && JSON.stringify(m) !== JSON.stringify(old.messages.find((x) => x.id === m.id))) morph(el, htmlNode(msgHtml(m)));
  }
  const ct = $('#ctitle');
  if (ct && ct.textContent !== t.title) ct.textContent = t.title;
  refreshComposer();
  if (near) scrollBottom();
  return true;
}
hive.on('push:threads', (threads) => {
  S.threads = threads;
  renderSide();
  if (S.view === 'chat' && S.threadId) {
    call('thread:get', S.threadId).then((t) => {
      if (!t || S.threadId !== t.id) return;
      const old = S.thread;
      const changed = !old || t.messages.length !== old.messages.length || t.title !== old.title;
      S.thread = t;
      if (!changed) return;
      if (appendNewMsgs(old, t)) return;
      renderChat();
    });
  }
});
hive.on('push:terminal', pushTerm);
// Keep the graph in place on live updates; never clobber a note being edited.
let brainTimer = null;
hive.on('push:brain', () => {
  if (S.view !== 'brain' || brainTimer) return;
  brainTimer = setTimeout(async () => {
    brainTimer = null;
    if (S.view !== 'brain') return;
    if (S.brainTab === 'graph' && graphCtl) {
      S.brainGraph = await call('brain:graph');
      graphCtl.setData(graphData(S.brainGraph));
    } else if (S.brainTab === 'board' || S.brainTab === 'log') renderBrain();
  }, 400);
});
hive.on('push:update', (u) => { S.update = u; renderFoot(); const el = $('#sUpd'); if (el) el.textContent = updateText(); });
hive.on('push:web', (n) => {
  const a = n && agentById(n.id);
  if (!a) return;
  if (n.signedIn) toast(`${a.name} signed in.`);
  if (n.rejected) googleBlocked(a);
});
// Google refuses sign-in inside apps on purpose. Explain it and offer the ways that work.
function googleBlocked(a) {
  const gem = a.provider === 'gemini-web';
  modal(`<h2>Google blocked this sign-in</h2>
    <p class="sub">Google does not allow signing in to a Google account inside other apps. This is Google's own security rule, so Hivemind cannot sign in to it for you.</p>
    ${gem ? `<div class="notice">Use a <b>Gemini CLI</b> account instead. It signs in through your normal browser, so Google allows it. Google AI Pro and Ultra plans give it higher limits. It chats in the same chat box and can also work on files.</div>`
      : `<div class="notice">Sign in to ChatGPT with your <b>email and password</b> instead of <b>Continue with Google</b>. If your OpenAI account only has Google sign-in, set a password first at chatgpt.com in your browser. A <b>Codex</b> account also uses your ChatGPT plan and signs in through your browser.</div>`}
    <div class="modal-actions"><button class="btn ghost" id="gbClose">Close</button>
      ${gem ? `<button class="btn primary" id="gbAlt">${icon('plus', 14)}Add Gemini CLI account</button>` : `<button class="btn primary" id="gbAlt">${icon('login', 14)}Try again</button>`}</div>`, (m) => {
    $('#gbClose', m).onclick = closeModal;
    $('#gbAlt', m).onclick = () => { closeModal(); if (gem) { go('accounts'); editAgent(null, 'gemini'); } else webSignIn(a.id); };
  });
}

// Desktop notice when a run ends while the window is in the background.
const lastStatus = {};
function maybeNotify(threadId, msg) {
  const prev = lastStatus[msg.id];
  lastStatus[msg.id] = msg.status;
  if (!setting('notifyDone') || document.hasFocus() || !prev) return;
  const live = (st) => st === 'running' || ['planning', 'reviewing'].includes(st) || (msg.role === 'team' && st === 'running');
  if (!live(prev) || live(msg.status)) return;
  const t = S.threads.find((x) => x.id === threadId);
  const who = msg.role === 'team' ? 'Team' : msg.agentName || 'Hivemind';
  const ok = msg.status === 'done';
  try {
    const n = new Notification(`${who} ${ok ? 'finished' : msg.status === 'stopped' ? 'stopped' : 'hit a problem'}`, { body: (t ? t.title + ' · ' : '') + String(ok ? (msg.summary || msg.text || '') : (msg.error || '')).replace(/\s+/g, ' ').slice(0, 140), silent: false });
    n.onclick = () => { window.focus(); openThread(threadId); };
  } catch {}
}
window.addEventListener('resize', moveNavInd);

(async function boot() {
  const st = await call('state:get');
  Object.assign(S, st);
  S.sys = (await hive.call('sys:info').catch(() => null)) || {};
  applySettings();
  prefetchModels();
  hive.call('remote:status').then((r) => { if (r && !r.error) { S.remote = r; paintRemoteDot(); } });
  if (!S.github) hive.call('github:status').then((g) => { if (g && !g.error) { S.github = g; rerenderGithub(); } });
  if (S.config.theme && S.config.theme !== document.documentElement.dataset.theme) {
    document.documentElement.dataset.theme = S.config.theme;
    localStorage.setItem('theme', S.config.theme);
  }
  render();
  const th = $('#threads');
  th.classList.add('intro');
  setTimeout(() => th.classList.remove('intro'), 1400);
})();

// ---------- motion layer: ripples, card spotlight, number roll ----------
(() => {
  const motionOff = () => REDUCED || document.documentElement.dataset.motion === 'off';
  const RIP = '.btn, .chip, .nav-item, .new-chat, .mpill, .menu-item, .seg button, .mode-seg button, .gh-tab, .theme-card, .c-plus';
  document.addEventListener('pointerdown', (e) => {
    if (motionOff() || e.button) return;
    const el = e.target.closest(RIP);
    if (!el || el.disabled) return;
    const r = el.getBoundingClientRect();
    const size = Math.max(r.width, r.height) * 2.2;
    const s = document.createElement('span');
    s.className = 'rip';
    s.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left}px;top:${e.clientY - r.top}px`;
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
    el.classList.add('rip-host');
    el.appendChild(s);
    setTimeout(() => s.remove(), 650);
  }, { passive: true });
  const SPOT = '.card, .stat, .set-card, .team-card, .gh-card';
  let last = null;
  document.addEventListener('pointermove', (e) => {
    if (motionOff()) return;
    const el = e.target.closest && e.target.closest(SPOT);
    if (last && last !== el) last.classList.remove('spot');
    last = el;
    if (!el) return;
    el.classList.add('spot');
    const r = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - r.left}px`);
    el.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });
  // Overview numbers count up when they first show.
  const roll = (el) => {
    if (el._rolled || motionOff()) return;
    el._rolled = true;
    const to = +el.dataset.count;
    if (!Number.isFinite(to) || to <= 0) return;
    const fmt = el.dataset.fmt === 'tok' ? fmtTok : el.dataset.fmt === 'pct' ? (x) => `${Math.round(x)}%` : (x) => String(Math.round(x));
    const t0 = performance.now();
    const dur = 900;
    el.classList.add('rolling');
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = fmt(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  new MutationObserver(() => { for (const el of document.querySelectorAll('[data-count]')) roll(el); }).observe(document.getElementById('main'), { childList: true, subtree: true });
  // Sent: the arrow lifts off.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('#sendBtn');
    if (b && !motionOff()) { b.classList.remove('fly'); void b.offsetWidth; b.classList.add('fly'); }
  }, true);
})();
