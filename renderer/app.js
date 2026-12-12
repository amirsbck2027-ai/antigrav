/* global hive, md, esc, icon */
const S = {
  config: null, providers: [], agents: [], threads: [], terminal: [], platform: '', version: '', update: { state: 'idle' },
  view: 'overview', threadId: null, thread: null, pick: null, termFilter: '', brainTab: 'graph', note: null, noteEdit: false, gq: '',
  gopt: { agents: true, activity: false, ghosts: true }, brainGraph: null,
  shown: '', tabX: null,
  teamMode: {}, teamSel: {}, attach: [], modelSel: {}, caps: {}, modalClose: null,
};
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const main = () => $('#main');
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

document.documentElement.dataset.theme = localStorage.getItem('theme') || 'space';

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
function avatar(a, size) {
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
  m.classList.remove('show');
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
function toggleTheme() { setTheme(document.documentElement.dataset.theme === 'warm' ? 'space' : 'warm'); }

// ---------- sidebar ----------
$('#mark').innerHTML = icon('logo', 18);
$('#newChat').innerHTML = `<span class="plus">${icon('plus', 14)}</span>New chat<span class="kbd">${MOD} N</span>`;
$('#newChat').onclick = () => newChat();

function renderSide() {
  const working = S.agents.filter((a) => a.state === 'working').length;
  const webCount = S.agents.filter((a) => isWeb(a)).length;
  const nav = [
    ['overview', 'overview', 'Overview', working ? `${working} working` : '', !!working],
    ['terminal', 'terminal', 'Terminal', '', false],
    ['brain', 'brain', 'Brain', '', false],
    ['web', 'globe', 'Web apps', webCount ? String(webCount) : '', false],
    ['accounts', 'accounts', 'Accounts', S.agents.length ? String(S.agents.length) : '', false],
    ['settings', 'gear', 'Settings', '', false],
  ];
  $('#nav').innerHTML = nav.map(([v, ic, label, count, live]) =>
    `<button class="nav-item ${S.view === v ? 'on' : ''}" data-view="${v}">${icon(ic)}${label}${count ? `<span class="count ${live ? 'live' : ''}">${count}</span>` : ''}</button>`).join('');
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
    const g = t.pinned ? 0 : t.updated >= t0 ? 1 : t.updated >= t0 - 864e5 ? 2 : t.updated >= t0 - 7 * 864e5 ? 3 : 4;
    groups[g][1].push(t);
  }
  groups[0][1].sort((a, b) => b.updated - a.updated);
  return groups.filter((g) => g[1].length);
}
function threadRow(t) {
  const who = t.team ? `<span class="t-ic" title="Team chat">${icon('team', 13)}</span>` : '';
  return `<div class="thread ${S.view === 'chat' && S.threadId === t.id ? 'on' : ''} ${t.pinned ? 'pinned' : ''}" data-id="${t.id}" role="button" tabindex="0">
      ${who}<span class="t">${esc(t.title)}</span>${t.running ? '<span class="busy"></span>' : t.pinned ? `<span class="pin-ic">${icon('pin', 12)}</span>` : ''}
      <button class="t-more" data-tmore="${t.id}" title="Chat options">${icon('more', 14)}</button></div>`;
}
function threadsHtml() {
  if (!S.threads.length) return '<div class="side-empty">Your chats will show up here.</div>';
  return threadGroups().map(([label, list]) => `<div class="side-label">${label}</div>${list.map(threadRow).join('')}`).join('');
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
  $('#sideFoot').innerHTML = `<span>Hivemind ${esc(S.version || '')}</span><span class="grow"></span>
    <button class="icon-btn" id="palBtn" title="Search and commands (${MOD} K)">${icon('search', 14)}</button>
    <button class="icon-btn" id="themeBtn" title="Switch theme">${icon('theme', 14)}</button>${right}`;
  const d = $('#doUpdate');
  if (d) d.onclick = () => call('update:install');
  const c = $('#checkUpdate');
  if (c) c.onclick = checkUpdates;
  $('#palBtn').onclick = openPalette;
  $('#themeBtn').onclick = toggleTheme;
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
  const t = await call('thread:new', { agentId });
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
  renderSide();
  ({ overview: renderOverview, chat: renderChat, terminal: renderTerminal, brain: renderBrain, accounts: renderAccounts, web: renderWeb, settings: renderSettings }[S.view] || renderOverview)();
  webSync();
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

const PROV_SHORT = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Google', gemini: 'Google', 'gemini-web': 'Gemini', 'chatgpt-web': 'ChatGPT' };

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
      <span class="t">${isWeb(a) ? `${provLabel(a.provider)} · web chat` : `${a.usage.h5.runs} ${a.usage.h5.runs === 1 ? 'run' : 'runs'} · ${fmtTok(a.usage.h5.tokens)} tokens in 5h`}</span><span class="grow"></span>
      ${isWeb(a) ? `<button class="icon-btn" data-webopen="${a.id}" title="Open the ${esc(provLabel(a.provider))} page">${icon('globe', 14)}</button>` : ''}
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
  return feed.map((e) => `<div class="feed-row ${e.type}"><time>${clock(e.t)}</time><span class="by"><i style="background:${colorOf(e.agentId)}"></i>${esc(e.agentName)}</span><span class="what">${feedText(e)}</span></div>`).join('') ||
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
    <div class="stats stagger">${statsData().map((s, i) => `<div class="stat ${s.live ? 'live' : ''}" style="--i:${i}"><div class="v" data-count="${s.v}" ${s.tok ? 'data-fmt="tok"' : s.pct ? 'data-fmt="pct"' : ''}>${s.tok ? fmtTok(s.v) : s.pct ? s.v + '%' : s.v}</div><div class="k">${esc(s.k)}</div></div>`).join('')}</div>
    <div class="section-title">Agents <span class="c">${S.agents.length}</span></div>
    <div class="cards stagger" id="cards">${S.agents.map((a, i) => `<div class="card ${a.state}" data-card="${a.id}" style="--i:${i + 5}">${cardInner(a)}</div>`).join('')}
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
    if (t.dataset.webopen) openWeb(t.dataset.webopen);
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
      { lead: icon('globe'), html: `Open ${esc(provLabel(a.provider))}`, sub: 'Sign in or chat in the real page', run: () => openWeb(id) },
      ...(a.state === 'limited' ? [{ lead: icon('refresh'), html: 'Clear limit flag', run: () => call('agent:clearLimit', id) }] : []),
      'sep',
      { lead: icon('edit'), html: 'Edit account', run: () => editAgent(cfgAgent(id)) },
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

function stepHtml(s, live) {
  const running = live && s.output == null;
  const verb = s.type === 'command' ? 'Ran' : VERBS[s.name] || s.name;
  const obj = s.type === 'command' ? s.command : s.detail || '';
  const st = running ? '<span class="st"><span class="mini-spin"></span></span>' : s.isError ? '<span class="st faint">failed</span>' : '';
  return `<details class="step ${s.isError ? 'err' : ''}"><summary><span class="chev">${icon('right', 12)}</span><span class="verb">${esc(verb)}</span><span class="obj">${esc(obj)}</span>${st}</summary>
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
  if (m.team.phase === 'review') return `<div class="team-tag lead">${icon('crown', 12)}Lead · Final review</div>`;
  return `<div class="team-tag">${icon('team', 12)}Task #${esc(m.team.taskId)} · ${esc(m.team.taskTitle || '')}</div>`;
}

const TASK_ICON = { pending: 'clock', done: 'check', error: 'alert', stopped: 'stop' };
const TEAM_TEXT = { planning: 'The lead is planning', running: 'Members are working', reviewing: 'The lead is checking the work', done: 'Finished', stopped: 'Stopped', error: 'Failed' };
const teamLive = (m) => ['planning', 'running', 'reviewing'].includes(m.status);
const dur = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

function teamHtml(m) {
  const tasks = m.tasks || [];
  const fin = tasks.filter((t) => ['done', 'error', 'stopped'].includes(t.status)).length;
  const pct = m.status === 'done' ? 100 : m.status === 'planning' ? 6 : m.status === 'reviewing' ? 92 : tasks.length ? 10 + (fin / tasks.length) * 78 : 10;
  const live = teamLive(m);
  const sub = m.status === 'running' ? `${fin} of ${tasks.length} tasks done` : TEAM_TEXT[m.status] || m.status;
  const rows = m.status === 'planning' && !tasks.length
    ? [0, 1, 2].map((i) => `<div class="tc-task ghost" style="--i:${i}"><span class="ts"></span><span class="sk" style="width:${[62, 48, 55][i]}%"></span></div>`).join('')
    : tasks.map((t, i) => {
      const a = { name: t.agentName, color: t.color };
      const el = t.startedAt ? (t.endedAt ? dur(t.endedAt - t.startedAt) : `<span data-since="${t.startedAt}">${ago(t.startedAt)}</span>`) : '';
      return `<div class="tc-task ${t.status}" data-tid="${esc(t.id)}" data-st="${t.status}" style="--i:${i}" ${t.msgId ? `data-goto="${t.msgId}"` : ''}>
        <span class="ts">${t.status === 'running' ? '<span class="mini-spin"></span>' : icon(TASK_ICON[t.status] || 'clock', 13)}</span>
        <span class="tid">#${esc(t.id)}</span>
        <span class="tt">${esc(t.title)}${t.after && t.after.length ? `<span class="after">after #${t.after.map(esc).join(', #')}</span>` : ''}${t.rerouted ? `<span class="after">taken over from ${esc(t.rerouted)}</span>` : ''}</span>
        <span class="tw">${avatar(a, 'xs')}${esc(t.agentName)}</span><span class="te">${el}</span></div>`;
    }).join('');
  const faces = (m.members || []).map((x, i) => `<span class="face ${x.id === m.leadId ? 'lead' : ''}" style="--i:${i}" title="${esc(x.name)}${x.id === m.leadId ? ' (lead)' : ''}">${avatar(x, 'sm')}</span>`).join('');
  return `<div class="team-card ${m.status}" data-mid="${m.id}">
    <div class="tc-head"><span class="tc-orb">${icon('team', 16)}</span><div class="tc-tt"><div class="t">Team run <span class="faint">· lead ${esc(m.leadName)}</span></div>
      <div class="s">${live ? '<span class="shimmer">' : '<span>'}${esc(sub)}</span>${live ? ` · <span data-since="${m.t}">${ago(m.t)}</span>` : m.ended ? ` · ${dur(m.ended - m.t)}` : ''}</div></div>
      <span class="grow"></span><div class="faces">${faces}</div></div>
    <div class="tc-bar ${live ? 'live' : ''}"><span style="width:${pct}%"></span></div>
    <div class="tc-tasks">${rows}</div>
    ${m.error ? `<div class="tc-err">${icon('alert', 14)}${esc(m.error)}</div>` : ''}
    ${m.note && !live ? `<div class="tc-foot"><button class="btn sm ghost" data-note="${esc(m.note)}">${icon('note', 14)}Open team note</button></div>` : ''}
  </div>`;
}

function msgHtml(m) {
  if (m.role === 'team') return teamHtml(m);
  if (m.role === 'user') {
    return `<div class="u-wrap" data-mid="${m.id}"><div class="u-to">${m.team ? icon('team', 12) : ''}To ${esc(m.toName || '')}</div>
      <div class="u-msg">${m.command ? `<span class="cmd-badge">${icon('slash', 11)}${esc(m.command.slice(1))}</span>${esc(m.text.replace(/^\/\S+\s*/, ''))}` : esc(m.text)}</div>
      ${m.attachments && m.attachments.length ? `<div class="u-files">${m.attachments.map((f) => `<span class="file-chip" title="${esc(f)}">${icon('clip', 12)}${esc(baseName(f))}</span>`).join('')}</div>` : ''}</div>`;
  }
  const running = m.status === 'running';
  const tok = m.usage && (m.usage.input || m.usage.output) ? `${fmtTok(m.usage.input + m.usage.output)} tokens` : '';
  const secs = m.ms ? `${Math.max(1, Math.round(m.ms / 1000))}s` : '';
  return `<div class="a-msg ${m.team ? 'in-team' : ''}" data-mid="${m.id}">
    ${m.handover ? `<div class="handover">Handed over from ${esc(m.handover)}</div>` : ''}
    ${teamTag(m)}
    <div class="a-head">${avatar(m, 'sm')}<span class="n">${esc(m.agentName)}</span><span class="m">${esc(provLabel(m.provider))}${m.model ? ' · ' + esc(m.model) : ''}</span></div>
    ${m.thinking ? `<div class="steps"><details class="step"><summary><span class="chev">${icon('right', 12)}</span><span class="verb">Thought</span><span class="obj">${esc(m.thinking.slice(0, 140))}</span></summary><pre>${esc(m.thinking)}</pre></details></div>` : ''}
    ${m.steps.length ? `<div class="steps">${m.steps.map((s) => stepHtml(s, running)).join('')}</div>` : ''}
    ${m.text ? `<div class="body ${running ? 'streaming' : ''}">${md(m.text)}</div>` : ''}
    ${running ? `<div class="working-line"><span class="orb"></span><span class="shimmer">${m.text ? 'Writing' : m.steps.length ? 'Working' : 'Reading the brain'}</span><span class="secs" data-since="${m.t}">${ago(m.t)}</span></div>` : ''}
    ${m.brain && m.brain.length ? `<div class="saved">${m.brain.map((b) => `<div class="s">${icon('brain', 14)}<span><b>${KIND[b.kind] || b.kind}</b> saved to brain · ${esc(b.text.slice(0, 120))}</span></div>`).join('')}</div>` : ''}
    ${m.error ? errHtml(m) : ''}
    ${!running && !m.error && (secs || tok) ? `<div class="a-foot">${[secs, tok].filter(Boolean).join(' · ')}</div>` : ''}
  </div>`;
}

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
  const k = `${S.threadId}:${S.pick}`;
  return (S.modelSel[k] = S.modelSel[k] || { model: '', effort: '' });
}

function pickerHtml() {
  const a = agentById(S.pick);
  return a ? `${avatar(a, 'sm')}<span>${esc(a.name)}</span>${icon('down', 14)}` : `<span>Choose account</span>${icon('down', 14)}`;
}

// One-line progress for a running team, kept in view above the input.
function teamStrip(t) {
  const m = t.messages.filter((x) => x.role === 'team' && teamLive(x)).pop();
  if (!m) return '';
  const tasks = m.tasks || [];
  const fin = tasks.filter((x) => ['done', 'error', 'stopped'].includes(x.status)).length;
  const runningNow = tasks.filter((x) => x.status === 'running').map((x) => x.agentName);
  const what = m.status === 'running' ? `${fin} of ${tasks.length} done${runningNow.length ? ` · ${runningNow.join(', ')} working` : ''}` : TEAM_TEXT[m.status];
  return `<button class="team-strip" data-goto="${m.id}">${icon('team', 13)}<span class="shimmer">${esc(what)}</span><span class="grow"></span>
    <span class="dots">${tasks.map((x) => `<i class="${x.status}"></i>`).join('')}</span></button>`;
}

function teamBtnHtml(t) {
  const sel = teamSel(t);
  const faces = sel.ids.slice(0, 4).map((id, i) => `<span class="face ${id === sel.lead ? 'lead' : ''}" style="--i:${i}">${avatar(agentById(id), 'xs')}</span>`).join('');
  return `<span class="faces tight">${faces}</span><span>${sel.ids.length} accounts</span>${icon('down', 14)}`;
}

function modelLabel() {
  const a = cfgAgent(S.pick) || {};
  const m = modelSel();
  if (isWeb(a)) return `${icon('globe', 14)}<span>${esc(provLabel(a.provider))}</span>`;
  const name = m.model || a.model || 'Default model';
  const eff = m.effort ? ` · ${m.effort === 'high' && a.provider === 'claude' ? 'think hard' : m.effort}` : '';
  return `${icon('cpu', 14)}<span>${esc(name)}${esc(eff)}</span>`;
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
  return `<button class="u-line" id="uLine" title="Plan usage. Click for details."><span class="u-who"><i style="background:${a.color}"></i>${esc(a.name)}</span>${body}${reset}</button>`;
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

function composerHtml(t) {
  const a = agentById(S.pick);
  const team = isTeam(t);
  const busyHere = team ? teamRunning(t) : a && a.state === 'working' && a.threadId === t.id;
  const ph = !S.agents.length ? 'Add an account to start' : team ? 'Describe what the team should build…' : isWeb(a) ? `Ask ${a.name} anything. It answers in the real ${provLabel(a.provider)}.` : `Ask ${a ? a.name : 'an account'} anything. Type / for skills and commands.`;
  return `<div class="composer ${busyHere ? 'busy' : ''} ${team ? 'team' : ''}" id="composer">
    <span class="c-sweep"></span><div class="slash-pop" id="slashPop"></div>
    ${team && busyHere ? teamStrip(t) : ''}
    ${S.attach.length ? `<div class="attach-row">${S.attach.map((f, i) => `<span class="file-chip" title="${esc(f)}">${icon('clip', 12)}${esc(baseName(f))}<button data-unattach="${i}" title="Remove">${icon('x', 11)}</button></span>`).join('')}</div>` : ''}
    <textarea id="draft" rows="1" placeholder="${esc(ph)}"></textarea>
    <div class="composer-bar">
      <div class="mode-sw" id="modeSw"><span class="ms-ind"></span><button data-mode="solo" class="${team ? '' : 'on'}">Solo</button><button data-mode="team" class="${team ? 'on' : ''}">${icon('team', 13)}Team</button></div>
      ${team ? `<button class="picker" id="teamBtn" title="Who works on this">${teamBtnHtml(t)}</button>`
        : `<button class="picker" id="pickBtn" title="Who answers">${pickerHtml()}</button><button class="ws-btn" id="modelBtn" title="Model for this chat">${modelLabel()}</button>`}
      <button class="ws-btn" id="wsBtn" title="Working folder: ${esc(t.workspace)}">${icon('folder', 14)}<span>${esc(t.workspace.split(/[\\/]/).filter(Boolean).pop() || t.workspace)}</span></button>
      <span class="grow"></span>
      <button class="icon-btn" id="attachBtn" title="Attach files or images">${icon('clip', 15)}</button>
      ${busyHere ? `<button class="send stop" id="stopBtn" title="Stop">${icon('stop', 14)}</button>` : `<button class="send idle" id="sendBtn" title="Send (Enter)">${icon('up', 16)}</button>`}
    </div></div>`;
}

const CHIPS = [
  ['code', 'Explain this codebase', 'Read this project and explain how it is built: the main parts, how they connect, and where to start.'],
  ['bug', 'Find and fix a bug', 'Run the tests, find what fails, and fix it. Explain the cause.'],
  ['map', 'Plan a feature', 'Help me plan a new feature. Ask what I need, then write the plan into the brain as tasks.'],
  ['book', 'Write the project brief', 'Look at this folder and write a short project brief for project.md in the brain: goal, stack, rules.'],
];
const TEAM_CHIPS = [
  ['code', 'Build a feature together', 'Build this feature end to end: backend, frontend and tests. Split it so each member owns a part.'],
  ['bug', 'Fix everything that fails', 'Run every test and the build. Split the failures between members, fix them, and make sure it all passes.'],
  ['map', 'Review the whole codebase', 'Review this codebase. Each member takes different folders, finds bugs and risks, and fixes the small ones.'],
  ['book', 'Write docs and tests', 'One member writes docs, one adds tests for untested code, one cleans up code smells.'],
];

function renderChat() {
  const t = S.thread;
  if (!t) return;
  const draft = $('#draft') ? $('#draft').value : '';
  const empty = !t.messages.length;
  const team = isTeam(t);
  setTop(empty ? `<span class="grow"></span>${searchBtn()}` : `<span class="title" id="ctitle" title="Double-click to rename">${esc(t.title)}</span><span class="grow"></span>
    ${searchBtn()}<button class="icon-btn" id="chatMore" title="Chat options">${icon('more', 15)}</button>`, !empty);
  wireTop();
  if (empty) {
    const words = (team ? 'What should the team build?' : 'What are we building today?').split(' ');
    const chips = team ? TEAM_CHIPS : CHIPS;
    main().innerHTML = `<div class="welcome ${team ? 'team' : ''}"><canvas class="sky" id="sky"></canvas><div class="col">
      <h1><span class="mark">${icon(team ? 'team' : 'logo', 34)}</span>${words.map((w, i) => `<span class="w" style="--i:${i}">${esc(w)}</span>`).join(' ')}</h1>
      ${composerHtml(t)}
      <div class="status-line" id="usageLine"></div>
      <div class="chips">${chips.map(([ic, label], i) => `<button class="chip" data-chip="${i}" style="--i:${i}">${icon(ic, 14)}${esc(label)}</button>`).join('')}</div>
      <div class="composer-hint" style="margin-top:18px">${team ? 'The lead splits the work, members build at the same time, then the lead checks it all fits.' : 'Every account reads the shared brain first and writes back what it learns.'}</div></div></div>`;
    main().onclick = (e) => {
      const c = e.target.closest('[data-chip]');
      if (!c) return;
      const d = $('#draft');
      d.value = chips[+c.dataset.chip][2];
      autoGrow(d);
      syncSend();
      d.focus();
    };
    startSky($('#sky'));
  } else {
    main().innerHTML = `<div class="chat"><div class="scroll" id="scroll"><div class="col"><div class="msgs">${t.messages.map(msgHtml).join('')}</div></div></div>
      <div class="composer-area"><div class="col">${composerHtml(t)}<div class="status-line" id="usageLine"></div></div></div></div>`;
    main().onclick = (e) => {
      const g = e.target.closest('[data-goto]');
      if (g) { const el = document.querySelector(`[data-mid="${g.dataset.goto}"]`); if (el) { el.scrollIntoView({ behavior: REDUCED ? 'auto' : 'smooth', block: 'start' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } return; }
      const n = e.target.closest('[data-note]');
      if (n) { openNote(n.dataset.note); return; }
      const w = e.target.closest('[data-wiki]');
      if (w) openNote(w.dataset.wiki);
    };
  }
  enterIfNew('chat:' + t.id + (empty ? ':w' : ''));
  wireComposer(t);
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
  moveModeInd(true);
  refreshUsageLine();
  scrollBottom();
}

function syncSend() {
  const d = $('#draft');
  const b = $('#sendBtn');
  if (b && d) b.classList.toggle('idle', !d.value.trim());
}

function moveModeInd(instant) {
  const sw = $('#modeSw');
  if (!sw) return;
  const on = $('button.on', sw);
  const ind = $('.ms-ind', sw);
  if (!on || !ind) return;
  if (instant) ind.style.transition = 'none';
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
  if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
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

S.models = {};
async function modelMenu(btn) {
  const a = cfgAgent(S.pick);
  if (!a) return;
  if (isWeb(a)) return openWeb(a.id);
  const p = S.providers.find((x) => x.id === a.provider) || {};
  const m = modelSel();
  let list = p.models || [];
  if (a.provider === 'antigravity') {
    if (!S.models[a.id]) { btn.classList.add('loading'); S.models[a.id] = await hive.call('models:list', a.id).catch(() => null); btn.classList.remove('loading'); }
    if (S.models[a.id] && S.models[a.id].models) list = S.models[a.id].models;
  }
  const pick = (x) => ({ html: esc(x), checked: m.model === x, run: () => { m.model = x; refreshComposer(); } });
  let modelItems;
  if (a.provider === 'antigravity') {
    const plan = (agentById(a.id) || {}).usage.plan;
    const pools = poolsOf(plan) || {};
    const head = (k) => {
      const ws = pools[k] || [];
      const peak = ws.length ? Math.max(...ws.map(liveUsed)) : null;
      return { label: `${POOL_NAME[k]} models${peak != null ? ` · ${peak}% used` : ''}` };
    };
    const g = list.filter((x) => (poolOf(x) || 'gemini') === 'gemini');
    const o = list.filter((x) => poolOf(x) === 'other');
    modelItems = [...(g.length ? [head('gemini'), ...g.map(pick)] : []), ...(o.length ? [head('other'), ...o.map(pick)] : [])];
  } else modelItems = list.map(pick);
  const items = [
    { label: 'Model' },
    { html: `Account default${a.model ? ` (${esc(a.model)})` : ''}`, checked: !m.model, run: () => { m.model = ''; refreshComposer(); } },
    ...modelItems,
    { lead: icon('edit'), html: 'Other model…', sub: 'Type any model name the CLI accepts', run: async () => { const v = await askBox('Model name', m.model || a.model || '', a.provider === 'antigravity' ? 'Run agy models to see the exact names' : 'For example gpt-5-codex or opus'); if (v != null) { m.model = v.trim(); refreshComposer(); } } },
  ];
  if ((p.efforts || []).length) {
    items.push('sep', { label: a.provider === 'claude' ? 'Thinking' : 'Reasoning effort' },
      { html: 'Default', checked: !m.effort, run: () => { m.effort = ''; refreshComposer(); } },
      ...p.efforts.map((e) => ({ html: a.provider === 'claude' && e === 'high' ? 'Think hard (ultrathink)' : esc(e), checked: m.effort === e, run: () => { m.effort = e; refreshComposer(); } })));
  }
  openMenu(btn, items, { above: true });
}

function wireComposer(t) {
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
  if (st) st.onclick = () => (isTeam(t) ? call('team:stop', t.id) : call('agent:stop', S.pick));
  $('#attachBtn').onclick = async () => addAttach(await call('attach:pick'));
  $('#modeSw').onclick = (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    const team = b.dataset.mode === 'team';
    if (team === isTeam(t)) return;
    if (team && S.agents.length < 2) { toast('Team mode needs at least two accounts.', true); return; }
    S.teamMode[t.id] = team;
    $$('#modeSw button').forEach((x) => x.classList.toggle('on', x === b));
    moveModeInd();
    setTimeout(() => (t.messages.length ? refreshComposer() : renderChat()), 200);
  };
  const pb = $('#pickBtn');
  if (pb) pb.onclick = () => openMenu(pb, [{ label: 'Who should answer' }, ...S.agents.map((a) => ({
    lead: avatar(a, 'sm'),
    html: `${esc(a.name)}`,
    sub: `${esc(provLabel(a.provider))}${a.accountLabel ? ' · ' + esc(a.accountLabel) : ''} · ${STATE_LABEL[a.state]}${planShort(a)}`,
    checked: a.id === S.pick,
    run: () => { S.pick = a.id; refreshComposer(); },
  }))], { above: true });
  const tb = $('#teamBtn');
  if (tb) tb.onclick = () => teamMenu(tb, t);
  const mb = $('#modelBtn');
  if (mb) mb.onclick = () => modelMenu(mb);
  $('#wsBtn').onclick = async () => {
    const p = await call('dialog:pickFolder', 'Working folder for this chat');
    if (p) { await call('thread:update', { id: t.id, patch: { workspace: p } }); t.workspace = p; refreshComposer(); }
  };
}

function refreshComposer() {
  const c = $('.composer');
  if (!c || !S.thread) return;
  const d = $('#draft');
  const val = d ? d.value : '';
  const focused = document.activeElement === d;
  c.outerHTML = composerHtml(S.thread);
  const nc = $('.composer');
  nc.style.animation = 'none';
  wireComposer(S.thread);
  const nd = $('#draft');
  nd.value = val;
  autoGrow(nd);
  syncSend();
  moveModeInd(true);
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

function autoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(280, el.scrollHeight) + 'px'; }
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
      await call('team:send', { threadId: S.threadId, agentIds: sel.ids, leadId: sel.lead, text });
    } catch { d.value = text; S.attach = files; refreshComposer(); return; }
  } else {
    if (!S.pick) return toast('Choose an account first.', true);
    const a = agentById(S.pick);
    if (a && a.state === 'working') return toast(`${a.name} is busy. Choose another account or wait.`, true);
    const m = modelSel();
    d.value = '';
    S.attach = [];
    try {
      await call('chat:send', { threadId: S.threadId, agentId: S.pick, text, attachments: files, model: m.model, effort: m.effort });
    } catch { d.value = text; S.attach = files; refreshComposer(); return; }
  }
  S.thread = await call('thread:get', S.threadId);
  renderChat();
  $$('.msgs > *').slice(-2).forEach((el, i) => { el.classList.add('pop-in'); el.style.animationDelay = `${i * 90}ms`; });
}

function patchMsg(threadId, msg) {
  if (S.view !== 'chat' || S.threadId !== threadId || !S.thread) return;
  const i = S.thread.messages.findIndex((m) => m.id === msg.id);
  if (i < 0) return;
  S.thread.messages[i] = msg;
  const el = document.querySelector(`[data-mid="${msg.id}"]`);
  if (!el) return;
  const sc = $('#scroll');
  const near = sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 160;
  const open = $$('details', el).map((x) => x.open);
  const before = $$('details.step', el).length;
  const prevSt = Object.fromEntries($$('.tc-task[data-tid]', el).map((x) => [x.dataset.tid, x.dataset.st]));
  const hadTasks = Object.keys(prevSt).length > 0;
  el.outerHTML = msgHtml(msg);
  const nel = document.querySelector(`[data-mid="${msg.id}"]`);
  if (msg.role === 'team') {
    if (hadTasks) nel.classList.add('settled');
    for (const x of $$('.tc-task[data-tid]', nel)) if (hadTasks && prevSt[x.dataset.tid] !== x.dataset.st) x.classList.add('bump');
    refreshComposer();
  }
  $$('details', nel).forEach((x, k) => { if (open[k]) x.open = true; });
  $$('details.step', nel).slice(before).forEach((x) => { if (before) x.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' }); });
  if (msg.status !== 'running') {
    for (const x of $$('.saved .s, .err', nel)) x.classList.add('pop-in');
  }
  if (near) scrollBottom();
}

// Live "12s" counters for running work.
setInterval(() => { for (const el of $$('[data-since]')) el.textContent = ago(+el.dataset.since); }, 1000);

// ---------- welcome sky: a slow constellation, one node per thought ----------
let skyRun = 0;
function startSky(cv) {
  if (!cv) return;
  const run = ++skyRun;
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#8ab4f8';
  let w = 0;
  let h = 0;
  const size = () => { w = cv.clientWidth; h = cv.clientHeight; cv.width = w * dpr; cv.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  const N = Math.round(Math.min(70, (w * h) / 16000));
  const pts = Array.from({ length: N }, () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 0.18, vy: (Math.random() - 0.5) * 0.18, r: Math.random() * 1.3 + 0.5, p: Math.random() * 6.28 }));
  const mouse = { x: -999, y: -999 };
  cv.parentElement.addEventListener('mousemove', (e) => { const r = cv.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; });
  window.addEventListener('resize', size);
  const frame = () => {
    if (run !== skyRun || !cv.isConnected) { window.removeEventListener('resize', size); return; }
    ctx.clearRect(0, 0, w, h);
    for (const p of pts) {
      p.x += p.vx; p.y += p.vy; p.p += 0.02;
      if (p.x < -20) p.x = w + 20; if (p.x > w + 20) p.x = -20;
      if (p.y < -20) p.y = h + 20; if (p.y > h + 20) p.y = -20;
    }
    ctx.strokeStyle = accent;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i];
        const b = pts[j];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < 130) { ctx.globalAlpha = (1 - d / 130) * 0.16; ctx.lineWidth = 0.7; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      }
      const a = pts[i];
      const md2 = Math.hypot(a.x - mouse.x, a.y - mouse.y);
      if (md2 < 170) { ctx.globalAlpha = (1 - md2 / 170) * 0.35; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke(); }
    }
    ctx.fillStyle = accent;
    for (const p of pts) { ctx.globalAlpha = 0.35 + Math.sin(p.p) * 0.2; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29); ctx.fill(); }
    ctx.globalAlpha = 1;
    if (!REDUCED) requestAnimationFrame(frame);
  };
  frame();
  requestAnimationFrame(() => cv.classList.add('on'));
}
function restartSky() { const cv = $('#sky'); if (cv) startSky(cv); }

// ---------- terminal ----------
function termLine(e, fresh) {
  return `<div class="tl ${e.type} ${fresh ? 'new' : ''}"><time>${clock(e.t)}</time><span class="by"><i style="background:${colorOf(e.agentId)}"></i>${esc(e.agentName)}</span><pre>${esc(e.text)}</pre></div>`;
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
    <div class="notice">Coding accounts run the official tools that come with your plans: <b>Claude Code</b>, <b>Codex CLI</b> and <b>Antigravity CLI</b>.
      <b>Gemini app</b> and <b>ChatGPT app</b> accounts use the normal web chats, signed in inside Hivemind.
      Every account keeps its own sign-in, so two accounts of the same kind never share a login.</div>
    ${S.agents.length ? `<div class="panel"><table class="table">
      <thead><tr><th>Account</th><th>Type</th><th>Permissions</th><th>Status</th><th></th></tr></thead>
      <tbody>${S.agents.map((a) => {
        const c = cfgAgent(a.id) || {};
        return `<tr>
        <td><div class="who">${avatar(a)}<div style="min-width:0"><div class="n">${esc(a.name)}</div><div class="s">${esc(a.accountLabel || 'No label')}</div></div></div></td>
        <td class="muted">${esc(provLabel(a.provider))}</td>
        <td class="muted">${isWeb(a) ? 'Chat only' : { safe: 'Read only', auto_edit: 'Edit files', full: 'Full access' }[c.approval] || 'Edit files'}</td>
        <td>${statusHtml(a.state)}</td>
        <td><div class="row-actions">
          <button class="btn sm ghost" data-check="${a.id}">Test</button>
          ${a.provider !== 'custom' && !isWeb(a) ? `<button class="btn sm ghost" data-abil="${a.id}" title="Skills, commands, MCP servers">${icon('sparkle', 13)}Skills</button>` : ''}
          ${isWeb(a) ? `<button class="btn sm" data-webopen="${a.id}">${icon('globe', 14)}Open</button>` : a.provider !== 'custom' ? `<button class="btn sm" data-login="${a.id}">${icon('login', 14)}Sign in</button>` : ''}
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
    if (b.dataset.themePick) setTheme(b.dataset.themePick);
    if (b.dataset.abil) showAbilities(b.dataset.abil);
    if (b.dataset.webopen) openWeb(b.dataset.webopen);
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
      <label class="field">Type<select id="f_provider">${S.providers.map((p) => `<option value="${p.id}" ${p.id === a.provider ? 'selected' : ''}>${p.label}</option>`).join('')}</select></label>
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
      toast(isNew ? (web ? `${saved.name} added. Sign in on the page.` : `${saved.name} added. Choose Sign in to connect it.`) : 'Saved.');
      if (isNew && web) { await new Promise((r) => setTimeout(r, 150)); return openWeb(saved.id); }
      render();
    };
  });
}

// ---------- web apps (Gemini app, ChatGPT app) ----------
// The real page is a native view laid over #webFrame by the main process. Menus and dialogs
// are drawn by this page, so the view hides while one is open.
S.webId = null; S.webNav = {}; S.webShown = false;
function overlayOpen() {
  return $('#menu').classList.contains('show') || $('#modalBack').classList.contains('show') || $('#palBack').classList.contains('show');
}
function webSync() {
  const f = $('#webFrame');
  const want = S.view === 'web' && S.webId && f && !overlayOpen();
  if (want) {
    const r = f.getBoundingClientRect();
    const key = `${S.webId}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (S.webShown === key) return;
    S.webShown = key;
    hive.call('web:show', { id: S.webId, bounds: { x: r.x, y: r.y, width: r.width, height: r.height } }).then((n) => { if (n && n.id) setWebNav(n); });
  } else if (S.webShown) {
    S.webShown = false;
    hive.call('web:hide');
  }
}
new MutationObserver(() => webSync()).observe($('#menu'), { attributes: true, attributeFilter: ['class'] });
new MutationObserver(() => webSync()).observe($('#modalBack'), { attributes: true, attributeFilter: ['class'] });
new MutationObserver(() => webSync()).observe($('#palBack'), { attributes: true, attributeFilter: ['class'] });
window.addEventListener('resize', () => webSync());

function openWeb(id) {
  S.webId = id;
  go('web');
}
function setWebNav(n) {
  S.webNav[n.id] = n;
  if (S.view !== 'web' || n.id !== S.webId) return;
  const b = $('#wBack'); const f = $('#wFwd'); const u = $('#wUrl'); const fr = $('#webFrame');
  if (b) b.disabled = !n.canBack;
  if (f) f.disabled = !n.canForward;
  if (u) u.textContent = (n.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (fr) fr.classList.toggle('loading', !!n.loading);
}

const WEB_KINDS = [
  { id: 'gemini-web', name: 'Gemini app', desc: 'gemini.google.com with your Google One AI plan. Uses the chat limits of the Gemini app, not Antigravity.', color: '#8ab4f8' },
  { id: 'chatgpt-web', name: 'ChatGPT app', desc: 'chatgpt.com with your ChatGPT plan. Normal chat messages, separate from Codex usage.', color: '#8fb996' },
];
function addWebAccount(kind) {
  go('accounts');
  editAgent(null, kind);
}

function renderWeb() {
  const list = S.agents.filter(isWeb);
  setTop(`<span class="title">Web apps</span><span class="grow"></span>${searchBtn()}`, true);
  wireTop();
  if (!list.length) {
    main().innerHTML = `<div class="page"><div class="page-in narrow">
      <div class="page-head"><div><h1>Web apps</h1><p>Use the normal Gemini and ChatGPT chats with the plans you already have. They join chats and teams like any other account.</p></div></div>
      <div class="web-kinds stagger">${WEB_KINDS.map((k, i) => `<button class="web-kind" data-addweb="${k.id}" style="--i:${i}"><span class="wk-ic" style="color:${k.color};background:color-mix(in srgb, ${k.color} 14%, transparent)">${icon('globe', 20)}</span>
        <span class="wk-t"><b>${k.name}</b><span>${k.desc}</span></span><span class="btn sm">${icon('plus', 13)}Add</span></button>`).join('')}</div>
      <div class="notice">Each web account keeps its own sign-in, so you can add several Google or OpenAI accounts. Hivemind types into the real page for you and reads the answer back, so the plan limits are the same as in your browser. Web chats cannot open or change files, so in a team they get writing, research and review work.</div>
    </div></div>`;
    main().onclick = (e) => { const b = e.target.closest('[data-addweb]'); if (b) addWebAccount(b.dataset.addweb); };
    enterIfNew('web-empty');
    return;
  }
  if (!list.some((a) => a.id === S.webId)) S.webId = list[0].id;
  const a = agentById(S.webId);
  const n = S.webNav[a.id] || {};
  main().innerHTML = `<div class="web">
    <div class="web-bar">
      <div class="web-tabs">${list.map((x) => `<button class="web-tab ${x.id === a.id ? 'on' : ''}" data-wtab="${x.id}">${avatar(x, 'xs')}<span>${esc(x.name)}</span>${x.state === 'working' ? '<span class="busy"></span>' : ''}</button>`).join('')}
        <button class="web-tab add" id="wAdd" title="Add a web account">${icon('plus', 13)}</button></div>
      <span class="grow"></span>
    </div>
    <div class="web-tools">
      <button class="icon-btn" id="wBack" title="Back" ${n.canBack ? '' : 'disabled'}>${icon('back', 15)}</button>
      <button class="icon-btn" id="wFwd" title="Forward" ${n.canForward ? '' : 'disabled'}>${icon('forward', 15)}</button>
      <button class="icon-btn" id="wReload" title="Reload">${icon('refresh', 14)}</button>
      <button class="icon-btn" id="wHome" title="New chat on this site">${icon('home', 14)}</button>
      <div class="web-url"><span class="lock">${icon('shield', 12)}</span><span id="wUrl">${esc((n.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '') || 'loading…')}</span></div>
      <button class="btn sm ghost" id="wBrain" title="Put the shared brain into the message box, then type your question">${icon('brain', 14)}Add brain context</button>
      <button class="btn sm ghost" id="wSave" title="Save the last answer on the page as a brain note">${icon('save', 14)}Save reply</button>
      <button class="icon-btn" id="wMore" title="More">${icon('more', 15)}</button>
    </div>
    <div class="web-frame ${n.loading !== false ? 'loading' : ''}" id="webFrame"><div class="wf-hint"><span class="mini-spin"></span>Loading ${esc(provLabel(a.provider))}…</div></div>
  </div>`;
  enterIfNew('web');
  const id = a.id;
  const navTo = (action) => hive.call('web:nav', { id, action }).then((r) => r && r.id && setWebNav(r));
  $('#wBack').onclick = () => navTo('back');
  $('#wFwd').onclick = () => navTo('forward');
  $('#wReload').onclick = () => navTo('reload');
  $('#wHome').onclick = () => navTo('home');
  $('#wAdd').onclick = () => openMenu($('#wAdd'), WEB_KINDS.map((k) => ({ lead: icon('globe'), html: `Add ${k.name}`, run: () => addWebAccount(k.id) })));
  $('#wBrain').onclick = async () => { await call('web:pasteBrain', id); toast('Brain context added. Type your question and send.'); };
  $('#wSave').onclick = async () => { const r = await call('web:saveReply', id); toast('Saved to the brain.'); S.lastSaved = r.name; };
  $('#wMore').onclick = () => openMenu($('#wMore'), [
    { lead: icon('external'), html: 'Open in browser', run: () => navTo('external') },
    { lead: icon('chat'), html: 'New Hivemind chat with this account', run: () => newChat(id) },
    { lead: icon('edit'), html: 'Edit account', sub: 'Name, daily prompt limit', run: () => editAgent(cfgAgent(id)) },
    'sep',
    { lead: icon('login'), html: '<span class="bad-t">Sign out</span>', sub: 'Clears this account\'s cookies', run: async () => { if (await confirmBox('Sign out of this web account?', 'Its cookies and saved site data are removed from Hivemind.', 'Sign out')) { await call('web:signOut', id); S.webShown = false; renderWeb(); } } },
  ]);
  main().onclick = (e) => { const t = e.target.closest('[data-wtab]'); if (t && t.dataset.wtab !== S.webId) { S.webId = t.dataset.wtab; S.webShown = false; renderWeb(); } };
  S.webShown = false;
  requestAnimationFrame(webSync);
  if (S.webRO) S.webRO.disconnect();
  S.webRO = new ResizeObserver(() => webSync());
  S.webRO.observe($('#webFrame'));
}

// ---------- settings ----------
const SET_SECTIONS = [['general', 'General', 'gear'], ['appearance', 'Appearance', 'theme'], ['usage', 'Usage and limits', 'gauge'], ['team', 'Team mode', 'team'], ['accounts', 'New accounts', 'accounts'], ['brain', 'Brain', 'brain'], ['updates', 'Updates', 'download'], ['data', 'Data', 'inbox'], ['keys', 'Shortcuts', 'keyboard']];
function segCtl(key, opts) {
  const v = setting(key);
  return `<div class="seg sm" data-set="${key}"><span class="seg-ind"></span>${opts.map(([val, label]) => `<button data-v='${JSON.stringify(val)}' class="${v === val ? 'on' : ''}">${esc(label)}</button>`).join('')}</div>`;
}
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
  const keys = [['New chat', `${MOD} N`], ['New team chat', `${MOD} ⇧ N`], ['Search and commands', `${MOD} K`], ['Overview, Terminal, Brain, Web apps, Accounts', `${MOD} 1 – 5`], ['Settings', `${MOD} ,`], ['Send message', setting('sendKey') === 'mod-enter' ? `${MOD} Enter` : 'Enter'], ['New line', setting('sendKey') === 'mod-enter' ? 'Enter' : '⇧ Enter'], ['Close a dialog', 'Esc']];
  main().innerHTML = `<div class="page settings"><div class="page-in">
    <div class="page-head"><div><h1>Settings</h1><p>How Hivemind looks, behaves and watches your plans.</p></div></div>
    <div class="set-wrap">
      <nav class="set-nav" id="setNav">${SET_SECTIONS.map(([id, label, ic], i) => `<button data-sec="${id}" class="${i ? '' : 'on'}">${icon(ic, 15)}${label}</button>`).join('')}</nav>
      <div class="set-body" id="setBody">
        <section id="sec-general"><h3>General</h3><div class="set-card">
          ${setRow('Default working folder', esc(S.config.defaultWorkspace), '<button class="btn sm" id="sWs">Change</button>')}
          ${setRow('Send messages with', 'The other key adds a new line.', segCtl('sendKey', [['enter', 'Enter'], ['mod-enter', `${MOD} Enter`]]))}
          ${setRow('Notify me when work finishes', 'A desktop notice when a chat or team run ends while Hivemind is in the background.', toggleCtl('notifyDone'))}
        </div></section>
        <section id="sec-appearance"><h3>Appearance</h3><div class="set-card">
          <div class="set-row col"><div class="set-t"><div class="n">Theme</div></div>
            <div class="themes">${THEMES.map((t) => `<button class="theme-card ${theme === t.id ? 'on' : ''}" data-theme-pick="${t.id}">
              <div class="sw" style="background:${t.bg}"><span class="bar" style="background:${t.side}"></span><i></i><u></u><b style="background:${t.accent}"></b></div>
              <div class="nm">${t.name}</div><div class="ds">${t.desc}</div></button>`).join('')}</div></div>
          ${setRow('Density', 'Compact fits more on screen.', segCtl('density', [['comfortable', 'Comfortable'], ['compact', 'Compact']]))}
          ${setRow('Text size', '', segCtl('fontSize', [[12.5, 'Small'], [13.5, 'Default'], [14.5, 'Large'], [15.5, 'Larger']]))}
          ${setRow('Reduce motion', 'Turns off most animations.', toggleCtl('reduceMotion'))}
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
  requestAnimationFrame(() => $$('.settings .seg').forEach(moveSeg));
  hive.call('brain:summary').then((b) => { if (b && b.dir) { S.brainDir = b.dir; const el = $('#sBrainDir'); if (el) el.textContent = b.dir; } });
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
    if (b.id === 'sWs') { const p = await call('dialog:pickFolder', 'Default working folder'); if (p) { S.config = await call('config:set', { defaultWorkspace: p }); renderSettings(); } }
    if (b.id === 'sRefresh') { b.classList.add('spinning'); try { await call('usage:refresh'); toast('Plan limits updated.'); } finally { b.classList.remove('spinning'); } }
    if (b.id === 'sAcc') go('accounts');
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
  r.classList.toggle('calm', !!st.reduceMotion);
}

// ---------- command palette ----------
const PAL = { items: [], sel: 0 };
function paletteItems() {
  const items = [
    { g: 'Actions', ic: 'plus', t: 'New chat', k: `${MOD} N`, run: () => newChat() },
    { g: 'Actions', ic: 'team', t: 'New team chat', hint: 'Several accounts on one task', k: `${MOD} ⇧ N`, run: () => newChat(null, true) },
    { g: 'Actions', ic: 'note', t: 'New brain note', run: newNote },
    { g: 'Actions', ic: 'refresh', t: 'Refresh plan limits', run: async () => { await call('usage:refresh'); toast('Plan limits updated.'); } },
    { g: 'Actions', ic: 'accounts', t: 'Add account', run: () => { go('accounts'); editAgent(); } },
    { g: 'Actions', ic: 'theme', t: 'Switch theme', run: toggleTheme },
    { g: 'Actions', ic: 'refresh', t: 'Check for updates', run: checkUpdates },
    ...(S.agents.some((a) => a.state === 'working') ? [{ g: 'Actions', ic: 'stop', t: 'Stop all accounts', run: () => call('agent:stopAll') }] : []),
    { g: 'Go to', ic: 'overview', t: 'Overview', k: `${MOD} 1`, run: () => go('overview') },
    { g: 'Go to', ic: 'terminal', t: 'Terminal', k: `${MOD} 2`, run: () => go('terminal') },
    { g: 'Go to', ic: 'brain', t: 'Brain', k: `${MOD} 3`, run: () => go('brain') },
    { g: 'Go to', ic: 'globe', t: 'Web apps', hint: 'Gemini and ChatGPT chats', k: `${MOD} 4`, run: () => go('web') },
    { g: 'Go to', ic: 'accounts', t: 'Accounts', k: `${MOD} 5`, run: () => go('accounts') },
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
  else if (['1', '2', '3', '4', '5'].includes(k)) { e.preventDefault(); go(['overview', 'terminal', 'brain', 'web', 'accounts'][+k - 1]); }
  else if (k === ',') { e.preventDefault(); go('settings'); }
});

// ---------- live updates ----------
let ovTimer = null;
function scheduleOverview() {
  if (ovTimer) return;
  ovTimer = setTimeout(() => { ovTimer = null; if (S.view === 'overview') renderOverview(); }, 300);
}

hive.on('push:agents', (agents) => {
  S.agents = agents;
  renderSide();
  if (S.view === 'overview') scheduleOverview();
  if (S.view === 'chat') refreshComposer();
  if (S.view === 'accounts' && !$('#modalBack').classList.contains('show')) renderAccounts();
  if (S.view === 'web') {
    const ids = agents.filter(isWeb).map((a) => a.id + a.state + a.name).join();
    if (ids !== S.webIds) { S.webIds = ids; if (!overlayOpen()) renderWeb(); }
  }
});
hive.on('push:msg', ({ threadId, msg }) => { maybeNotify(threadId, msg); patchMsg(threadId, msg); });
hive.on('push:threads', (threads) => {
  S.threads = threads;
  renderSide();
  if (S.view === 'chat' && S.threadId) {
    call('thread:get', S.threadId).then((t) => {
      if (!t || S.threadId !== t.id) return;
      const changed = !S.thread || t.messages.length !== S.thread.messages.length || t.title !== S.thread.title;
      S.thread = t;
      if (changed) renderChat();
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
hive.on('push:web', (n) => setWebNav(n));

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
  applySettings();
  if (S.config.theme && S.config.theme !== document.documentElement.dataset.theme) {
    document.documentElement.dataset.theme = S.config.theme;
    localStorage.setItem('theme', S.config.theme);
  }
  render();
})();
