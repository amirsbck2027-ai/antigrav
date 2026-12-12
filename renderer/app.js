/* global hive, md, esc, icon */
const S = {
  config: null, providers: [], agents: [], threads: [], terminal: [], platform: '', version: '', update: { state: 'idle' },
  view: 'overview', threadId: null, thread: null, pick: null, termFilter: '', brainTab: 'board', brainFile: 'project.md',
  shown: '', tabX: null,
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
  $('#modal').innerHTML = html;
  $('#modalBack').classList.add('show');
  if (onMount) onMount($('#modal'));
}
function closeModal() { $('#modalBack').classList.remove('show'); }
$('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') closeModal(); });

// Popover menu. items: [{ html, sub, lead, checked, disabled, run }] or 'sep' or { label }
function openMenu(anchor, items, { above } = {}) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => {
    if (it === 'sep') return '<div class="menu-sep"></div>';
    if (it.label) return `<div class="menu-label">${esc(it.label)}</div>`;
    return `<button class="menu-item" data-i="${i}" ${it.disabled ? 'disabled' : ''}>${it.lead || ''}
      <span class="txt"><div>${it.html}</div>${it.sub ? `<div class="s">${it.sub}</div>` : ''}</span>
      ${it.checked ? `<span class="ck">${icon('check')}</span>` : ''}</button>`;
  }).join('');
  m.classList.remove('show');
  void m.offsetWidth;
  m.classList.add('show');
  const r = anchor.getBoundingClientRect();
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
}
function toggleTheme() { setTheme(document.documentElement.dataset.theme === 'warm' ? 'space' : 'warm'); }

// ---------- sidebar ----------
$('#mark').innerHTML = icon('logo', 18);
$('#newChat').innerHTML = `<span class="plus">${icon('plus', 14)}</span>New chat<span class="kbd">${MOD} N</span>`;
$('#newChat').onclick = () => newChat();

function renderSide() {
  const working = S.agents.filter((a) => a.state === 'working').length;
  const nav = [
    ['overview', 'overview', 'Overview', working ? `${working} working` : '', !!working],
    ['terminal', 'terminal', 'Terminal', '', false],
    ['brain', 'brain', 'Brain', '', false],
    ['accounts', 'accounts', 'Accounts', S.agents.length ? String(S.agents.length) : '', false],
  ];
  $('#nav').innerHTML = nav.map(([v, ic, label, count, live]) =>
    `<button class="nav-item ${S.view === v ? 'on' : ''}" data-view="${v}">${icon(ic)}${label}${count ? `<span class="count ${live ? 'live' : ''}">${count}</span>` : ''}</button>`).join('');
  $('#threads').innerHTML = S.threads.map((t) => `
    <button class="thread ${S.view === 'chat' && S.threadId === t.id ? 'on' : ''}" data-id="${t.id}">
      <span class="t">${esc(t.title)}</span>${t.running ? '<span class="busy"></span>' : ''}
      <span class="del" data-del="${t.id}" title="Delete chat">${icon('x', 14)}</span></button>`).join('') ||
    '<div class="faint" style="padding:4px 10px;font-size:12.5px">Your chats will show up here.</div>';
  moveNavInd();
  renderFoot();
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
$('#threads').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    if (!confirm('Delete this chat? Anything saved to the brain stays.')) return;
    await call('thread:delete', del.dataset.del);
    if (S.threadId === del.dataset.del) go('overview');
    return;
  }
  const b = e.target.closest('.thread');
  if (b) openThread(b.dataset.id);
});

async function newChat(agentId) {
  if (!S.agents.length) { go('accounts'); return toast('Add an account first.'); }
  const t = await call('thread:new', { agentId });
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
  ({ overview: renderOverview, chat: renderChat, terminal: renderTerminal, brain: renderBrain, accounts: renderAccounts }[S.view] || renderOverview)();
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
    const fmt = el.dataset.fmt === 'tok' ? fmtTok : (n) => String(Math.round(n));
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

function cardInner(a) {
  const now = a.state === 'working'
    ? `<div class="a1">${esc(a.task)}</div><div class="a2 typing">${esc(a.lastLine || '')}</div>`
    : a.state === 'error'
      ? `<div class="a1" style="color:var(--bad)">${esc((a.lastError || 'Last run failed').split('\n')[0])}</div>`
      : `<div class="a1 faint">${a.lastLine ? esc(a.lastLine) : 'Idle. Ready for a task.'}</div>`;
  return `<div class="card-head">${avatar(a, 'lg')}<div class="who-t"><div class="n">${esc(a.name)}</div><div class="s">${esc(provLabel(a.provider))}${a.accountLabel ? ' · ' + esc(a.accountLabel) : ''}</div></div>
      <span class="pill ${a.state}"><span class="sdot ${a.state}"></span>${STATE_LABEL[a.state] || a.state}${a.state === 'working' && a.startedAt ? ` · <span data-since="${a.startedAt}">${ago(a.startedAt)}</span>` : ''}</span></div>
    <div class="card-now">${now}</div>
    <div class="card-meters"><div>${meter('Last 5 hours', a.usage.h5)}${limitNote(a.usage.limit)}</div>
      <div>${meter('Last 7 days', a.usage.d7)}${a.usage.d7.cost ? `<div class="limit-note ok">$${a.usage.d7.cost.toFixed(2)} est.</div>` : ''}</div></div>
    <div class="card-foot">
      <span class="t">${a.usage.h5.runs} ${a.usage.h5.runs === 1 ? 'run' : 'runs'} in 5 hours</span><span class="grow"></span>
      ${a.state === 'working' ? `<button class="icon-btn" data-stop="${a.id}" title="Stop">${icon('stop', 14)}</button>` : ''}
      ${a.threadId ? `<button class="btn sm ghost" data-open="${a.threadId}">${icon('chat', 14)}Open chat</button>` : `<button class="btn sm ghost" data-chat="${a.id}">${icon('chat', 14)}New chat</button>`}
      <button class="icon-btn" data-more="${a.id}" title="More">${icon('more', 15)}</button></div>`;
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
      <button class="btn primary" id="ovNew">${icon('plus', 14)}New chat</button></div>
    <div class="stats stagger">${statsData().map((s, i) => `<div class="stat ${s.live ? 'live' : ''}" style="--i:${i}"><div class="v" data-count="${s.v}" ${s.tok ? 'data-fmt="tok"' : ''}>${s.tok ? fmtTok(s.v) : s.v}</div><div class="k">${esc(s.k)}</div></div>`).join('')}</div>
    <div class="section-title">Agents <span class="c">${S.agents.length}</span></div>
    <div class="cards stagger" id="cards">${S.agents.map((a, i) => `<div class="card ${a.state}" data-card="${a.id}" style="--i:${i + 4}">${cardInner(a)}</div>`).join('')}
      <div class="card add" id="addCard" style="--i:${S.agents.length + 4}"><span class="plus">${icon('plus', 16)}</span>Add account</div></div>
    <div class="section-title">Recent activity</div>
    <div class="panel" id="feed">${feedHtml()}</div>
  </div></div>`;
  $('#ovNew').onclick = () => newChat();
  $('#addCard').onclick = () => { go('accounts'); editAgent(); };
  main().onclick = (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.open) openThread(t.dataset.open);
    if (t.dataset.chat) newChat(t.dataset.chat);
    if (t.dataset.stop) call('agent:stop', t.dataset.stop);
    if (t.dataset.more) agentMenu(t, t.dataset.more);
  };
  if (enterIfNew('overview')) countUp(main());
}

function patchOverview() {
  const stats = statsData();
  $$('#ovRoot .stat').forEach((el, i) => {
    const s = stats[i];
    el.classList.toggle('live', !!s.live);
    $('.v', el).textContent = s.tok ? fmtTok(s.v) : s.v;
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
  openMenu(anchor, [
    { lead: icon('gauge'), html: 'Check official usage', sub: 'Opens the CLI for this account', run: async () => consoleResult(await call('agent:usageConsole', id)) },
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

const KIND = { DECISION: 'Decision', TASK: 'Task', DONE: 'Completed', NOTE: 'Note', FACT: 'Fact' };

function errHtml(m) {
  const stopped = m.error === 'Stopped by you.';
  return `<div class="err" ${stopped ? 'style="background:var(--raised);border-color:var(--line)"' : ''}>${icon(stopped ? 'stop' : 'alert', 16)}<div class="eb">
    <div class="et">${stopped ? 'Stopped' : 'Run failed'}</div>${stopped ? '' : `<div class="em">${esc(m.error)}</div>`}
    ${m.errorDetail ? `<details><summary><span class="chev">${icon('right', 12)}</span>Show full output</summary><pre>${esc(m.errorDetail)}</pre></details>` : ''}</div></div>`;
}

function msgHtml(m) {
  if (m.role === 'user') {
    return `<div class="u-wrap" data-mid="${m.id}"><div class="u-to">To ${esc(m.toName || '')}</div><div class="u-msg">${esc(m.text)}</div></div>`;
  }
  const running = m.status === 'running';
  const tok = m.usage && (m.usage.input || m.usage.output) ? `${fmtTok(m.usage.input + m.usage.output)} tokens` : '';
  const secs = m.ms ? `${Math.max(1, Math.round(m.ms / 1000))}s` : '';
  return `<div class="a-msg" data-mid="${m.id}">
    ${m.handover ? `<div class="handover">Handed over from ${esc(m.handover)}</div>` : ''}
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

function pickerHtml() {
  const a = agentById(S.pick);
  return a ? `${avatar(a, 'sm')}<span>${esc(a.name)}</span>${icon('down', 14)}` : `<span>Choose account</span>${icon('down', 14)}`;
}

function composerHtml(t) {
  const a = agentById(S.pick);
  const busyHere = a && a.state === 'working' && a.threadId === t.id;
  return `<div class="composer ${busyHere ? 'busy' : ''}">
    <textarea id="draft" rows="1" placeholder="${S.agents.length ? 'Ask ' + esc(a ? a.name : 'an account') + ' anything…' : 'Add an account to start'}"></textarea>
    <div class="composer-bar">
      <button class="picker" id="pickBtn" title="Who answers">${pickerHtml()}</button>
      <button class="ws-btn" id="wsBtn" title="Working folder: ${esc(t.workspace)}">${icon('folder', 14)}<span>${esc(t.workspace.split(/[\\/]/).filter(Boolean).pop() || t.workspace)}</span></button>
      <span class="grow"></span>
      ${busyHere ? `<button class="send stop" id="stopBtn" title="Stop">${icon('stop', 14)}</button>` : `<button class="send idle" id="sendBtn" title="Send (Enter)">${icon('up', 16)}</button>`}
    </div></div>`;
}

const CHIPS = [
  ['code', 'Explain this codebase', 'Read this project and explain how it is built: the main parts, how they connect, and where to start.'],
  ['bug', 'Find and fix a bug', 'Run the tests, find what fails, and fix it. Explain the cause.'],
  ['map', 'Plan a feature', 'Help me plan a new feature. Ask what I need, then write the plan into the brain as tasks.'],
  ['book', 'Write the project brief', 'Look at this folder and write a short project brief for project.md in the brain: goal, stack, rules.'],
];

function renderChat() {
  const t = S.thread;
  if (!t) return;
  const draft = $('#draft') ? $('#draft').value : '';
  const empty = !t.messages.length;
  setTop(empty ? `<span class="grow"></span>${searchBtn()}` : `<span class="title" id="ctitle" title="Double-click to rename">${esc(t.title)}</span><span class="grow"></span>
    ${searchBtn()}<button class="icon-btn" id="chatMore" title="Chat options">${icon('more', 15)}</button>`, !empty);
  wireTop();
  if (empty) {
    const words = 'What are we building today?'.split(' ');
    main().innerHTML = `<div class="welcome"><canvas class="sky" id="sky"></canvas><div class="col">
      <h1><span class="mark">${icon('logo', 34)}</span>${words.map((w, i) => `<span class="w" style="--i:${i}">${esc(w)}</span>`).join(' ')}</h1>
      ${composerHtml(t)}
      <div class="chips">${CHIPS.map(([ic, label], i) => `<button class="chip" data-chip="${i}" style="--i:${i}">${icon(ic, 14)}${esc(label)}</button>`).join('')}</div>
      <div class="composer-hint" style="margin-top:18px">Every account reads the shared brain first and writes back what it learns.</div></div></div>`;
    main().onclick = (e) => {
      const c = e.target.closest('[data-chip]');
      if (!c) return;
      const d = $('#draft');
      d.value = CHIPS[+c.dataset.chip][2];
      autoGrow(d);
      syncSend();
      d.focus();
    };
    startSky($('#sky'));
  } else {
    main().innerHTML = `<div class="chat"><div class="scroll" id="scroll"><div class="col"><div class="msgs">${t.messages.map(msgHtml).join('')}</div></div></div>
      <div class="composer-area"><div class="col">${composerHtml(t)}<div class="composer-hint">Switch account at any time. The next one picks up the chat and the brain.</div></div></div></div>`;
  }
  enterIfNew('chat:' + t.id + (empty ? ':w' : ''));
  wireComposer(t);
  const ct = $('#ctitle');
  if (ct) ct.ondblclick = renameThread;
  const cm = $('#chatMore');
  if (cm) cm.onclick = () => openMenu(cm, [
    { lead: icon('edit'), html: 'Rename', run: renameThread },
    { lead: icon('folder'), html: 'Open working folder', sub: esc(t.workspace), run: () => call('shell:openPath', t.workspace) },
    'sep',
    { lead: icon('trash'), html: 'Delete chat', run: async () => { if (confirm('Delete this chat?')) { await call('thread:delete', t.id); go('overview'); } } },
  ]);
  const d = $('#draft');
  d.value = draft;
  autoGrow(d);
  syncSend();
  d.focus();
  scrollBottom();
}

function syncSend() {
  const d = $('#draft');
  const b = $('#sendBtn');
  if (b && d) b.classList.toggle('idle', !d.value.trim());
}

function wireComposer(t) {
  const d = $('#draft');
  d.oninput = () => { autoGrow(d); syncSend(); };
  d.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); } };
  const sb = $('#sendBtn');
  if (sb) sb.onclick = sendMsg;
  const st = $('#stopBtn');
  if (st) st.onclick = () => call('agent:stop', S.pick);
  const pb = $('#pickBtn');
  pb.onclick = () => openMenu(pb, [{ label: 'Who should answer' }, ...S.agents.map((a) => ({
    lead: avatar(a, 'sm'),
    html: `${esc(a.name)}`,
    sub: `${esc(provLabel(a.provider))}${a.accountLabel ? ' · ' + esc(a.accountLabel) : ''} · ${STATE_LABEL[a.state]}`,
    checked: a.id === S.pick,
    run: () => { S.pick = a.id; refreshComposer(); },
  }))], { above: true });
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
  if (focused) nd.focus();
}

async function renameThread() {
  const title = prompt('Rename chat', S.thread.title);
  if (title && title.trim()) {
    await call('thread:update', { id: S.thread.id, patch: { title: title.trim() } });
    S.thread.title = title.trim();
    renderChat();
  }
}

function autoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(280, el.scrollHeight) + 'px'; }
function scrollBottom(smooth) { const m = $('#scroll'); if (m) m.scrollTo({ top: m.scrollHeight, behavior: smooth && !REDUCED ? 'smooth' : 'auto' }); }

async function sendMsg() {
  const d = $('#draft');
  const text = d.value.trim();
  if (!text) return;
  if (!S.pick) return toast('Choose an account first.', true);
  const a = agentById(S.pick);
  if (a && a.state === 'working') return toast(`${a.name} is busy. Choose another account or wait.`, true);
  d.value = '';
  try {
    await call('chat:send', { threadId: S.threadId, agentId: S.pick, text });
    S.thread = await call('thread:get', S.threadId);
    renderChat();
    $$('.msgs > *').slice(-2).forEach((el, i) => { el.classList.add('pop-in'); el.style.animationDelay = `${i * 90}ms`; });
  } catch { d.value = text; }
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
  el.outerHTML = msgHtml(msg);
  const nel = document.querySelector(`[data-mid="${msg.id}"]`);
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

async function renderBrain() {
  const b = await call('brain:summary');
  if (S.view !== 'brain') return;
  setTop(`<span class="grow"></span>${searchBtn()}`);
  wireTop();
  const tabs = [['board', 'Board'], ['files', 'Files'], ['log', 'Activity log']];
  let body = '';
  if (S.brainTab === 'board') {
    const open = b.tasks.filter((l) => /^- \[ \]/.test(l)).length;
    body = `<div class="cols stagger">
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
        <div class="explain">Before each reply, an account receives the project file, decisions, open tasks, notes, what the other accounts are doing right now, and recent activity.<br><br>
        When it finishes, lines such as <code>BRAIN:DECISION</code>, <code>BRAIN:TASK</code>, <code>BRAIN:DONE</code>, <code>BRAIN:NOTE</code> and <code>BRAIN:FACT</code> in its reply are saved here.<br><br>
        Everything is plain Markdown, so you can open the folder as an Obsidian vault.</div></div>
    </div>`;
  } else if (S.brainTab === 'files') {
    const files = ['project.md', 'decisions.md', 'tasks.md', 'notes.md', 'README.md'];
    const f = await call('brain:read', S.brainFile);
    body = `<div style="display:flex;gap:10px;margin-bottom:12px;align-items:center">
        <select class="filter" id="bfile">${files.map((x) => `<option ${x === S.brainFile ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <span class="faint" style="font-size:12.5px">${S.brainFile === 'project.md' ? 'Read by every account before each reply. Describe the project, stack and rules.' : ''}</span>
        <span class="grow"></span><button class="btn primary sm" id="bsave">Save</button></div>
      <textarea class="editor" id="btext" spellcheck="false"></textarea>`;
    setTimeout(() => { const t = $('#btext'); if (t) t.value = f.text; }, 0);
  } else {
    body = `<div class="panel">${b.activity.slice().reverse().map((l) => {
      const m = /^(\S+) (\d\d:\d\d) \*\*(.+?)\*\* (.*)$/.exec(l);
      return m ? `<div class="feed-row"><time>${esc(m[2])}</time><span class="by">${esc(m[3])}</span><span class="what">${esc(m[4])}</span></div>` : `<div class="feed-row"><span></span><span></span><span class="what">${esc(l)}</span></div>`;
    }).join('') || '<div class="explain">No activity yet.</div>'}</div>`;
  }
  main().innerHTML = `<div class="page"><div class="page-in">
    <div class="page-head"><div><h1>Brain</h1><p>Shared memory every account reads before it works.</p></div><span class="grow"></span>
      <button class="btn ghost" id="bmove" title="Point the brain at another folder, like an Obsidian vault">Change folder</button>
      <button class="btn" id="bopen">${icon('external', 14)}Open folder</button></div>
    <div class="path" style="margin:-12px 0 20px" title="${esc(b.dir)}">${esc(b.dir)}</div>
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${S.brainTab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}<span class="tab-ind" id="tabInd"></span></div>
    <div id="bbody">${body}</div></div></div>`;
  moveTabInd();
  if (!enterIfNew('brain')) {
    const bb = $('#bbody');
    if (bb && !REDUCED) bb.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  }
  $('.tabs').onclick = (e) => { const x = e.target.closest('[data-tab]'); if (x && S.brainTab !== x.dataset.tab) { S.brainTab = x.dataset.tab; renderBrain(); } };
  $('#bopen').onclick = () => call('brain:openFolder');
  $('#bmove').onclick = async () => { const r = await call('brain:chooseFolder'); if (r && r.dir) { toast('Brain folder changed.'); renderBrain(); } };
  const add = $('#addTask');
  if (add) {
    const doAdd = async () => { const v = $('#newTask').value.trim(); if (v) { await call('brain:addTask', v); renderBrain(); } };
    add.onclick = doAdd;
    $('#newTask').onkeydown = (e) => { if (e.key === 'Enter') doAdd(); };
    main().onclick = async (e) => { const c = e.target.closest('[data-task]'); if (c) { await call('brain:toggleTask', c.dataset.task); renderBrain(); } };
  }
  const bs = $('#bsave');
  if (bs) {
    $('#bfile').onchange = (e) => { S.brainFile = e.target.value; renderBrain(); };
    bs.onclick = async () => { await call('brain:write', { name: S.brainFile, text: $('#btext').value }); toast('Saved. Accounts will see it on their next reply.'); };
  }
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
    <div class="notice">Hivemind runs the official command-line tools that come with your plans: <b>Claude Code</b>, <b>Codex CLI</b> and <b>Antigravity CLI</b>.
      Every account keeps its own sign-in folder, so two accounts of the same kind never share a login.
      Your Google AI Pro or Ultra plan connects through <b>Antigravity CLI</b>. Google switched off Gemini CLI for personal plans, so use Gemini CLI only with a paid API key.</div>
    ${S.agents.length ? `<div class="panel"><table class="table">
      <thead><tr><th>Account</th><th>Type</th><th>Permissions</th><th>Status</th><th></th></tr></thead>
      <tbody>${S.agents.map((a) => {
        const c = cfgAgent(a.id) || {};
        return `<tr>
        <td><div class="who">${avatar(a)}<div style="min-width:0"><div class="n">${esc(a.name)}</div><div class="s">${esc(a.accountLabel || 'No label')}</div></div></div></td>
        <td class="muted">${esc(provLabel(a.provider))}</td>
        <td class="muted">${{ safe: 'Read only', auto_edit: 'Edit files', full: 'Full access' }[c.approval] || 'Edit files'}</td>
        <td>${statusHtml(a.state)}</td>
        <td><div class="row-actions">
          <button class="btn sm ghost" data-check="${a.id}">Test</button>
          ${a.provider !== 'custom' ? `<button class="btn sm" data-login="${a.id}">${icon('login', 14)}Sign in</button>` : ''}
          <button class="icon-btn" data-edit="${a.id}" title="Edit">${icon('edit', 14)}</button>
          <button class="icon-btn" data-del="${a.id}" title="Remove">${icon('trash', 14)}</button></div></td></tr>`;
      }).join('')}</tbody></table></div>` : '<div class="panel"><div class="empty-state"><h2>No accounts yet</h2><p>Add one to get started.</p></div></div>'}
    <div class="section-title">Default working folder</div>
    <div class="panel" style="display:flex;align-items:center;gap:12px;padding:12px 16px">
      ${icon('folder')}<span class="path grow" style="max-width:none">${esc(S.config.defaultWorkspace)}</span>
      <button class="btn sm" id="setWs">Change</button></div>
    <div class="section-title">Appearance</div>
    <div class="themes">${THEMES.map((t) => `<button class="theme-card ${theme === t.id ? 'on' : ''}" data-theme-pick="${t.id}">
      <div class="sw" style="background:${t.bg}"><span class="bar" style="background:${t.side}"></span><i></i><u></u><b style="background:${t.accent}"></b></div>
      <div class="nm">${t.name}</div><div class="ds">${t.desc}</div></button>`).join('')}</div>
  </div></div>`;
  enterIfNew('accounts');
  $('#addAgent').onclick = () => editAgent();
  $('#setWs').onclick = async () => {
    const p = await call('dialog:pickFolder', 'Default working folder');
    if (p) { S.config = await call('config:set', { defaultWorkspace: p }); renderAccounts(); }
  };
  main().onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.themePick) setTheme(b.dataset.themePick);
    if (b.dataset.edit) editAgent(cfgAgent(b.dataset.edit));
    if (b.dataset.del && confirm('Remove this account from Hivemind? Its sign-in folder stays on disk.')) {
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
  antigravity: 'Install on Windows: open PowerShell and run <code>irm https://antigravity.google/cli/install.ps1 | iex</code>. Then choose <b>Sign in</b> and pick Google with the account that has your AI Pro or Ultra plan.<br>Your first Google account should use the sign-in already on this PC. Extra Google accounts get their own folder, but Antigravity may keep sign-ins in Windows Credential Manager, so test that each one shows the right plan.',
  gemini: 'Google switched off Gemini CLI for personal Google plans. Use <b>Antigravity CLI</b> for AI Pro or Ultra. Gemini CLI still works with a paid Gemini API key (set <code>GEMINI_API_KEY</code>) or a Code Assist Standard or Enterprise license.',
  custom: 'Any command-line tool that reads a prompt from standard input and prints a reply.',
};

function editAgent(a) {
  const isNew = !a;
  a = a || { provider: 'claude', approval: 'auto_edit', limits: {} };
  let approval = a.approval || 'auto_edit';
  const count = (p) => S.config.agents.filter((x) => x.provider === p).length;
  modal(`<h2>${isNew ? 'Add account' : 'Edit account'}</h2><p class="sub">${isNew ? 'Connect one subscription login.' : esc(a.name)}</p>
    <div class="form">
      <label class="field">Type<select id="f_provider">${S.providers.map((p) => `<option value="${p.id}" ${p.id === a.provider ? 'selected' : ''}>${p.label}</option>`).join('')}</select></label>
      <label class="field">Name<input id="f_name" value="${esc(a.name || '')}"></label>
      <label class="field">Label<input id="f_label" value="${esc(a.accountLabel || '')}" placeholder="Work, Personal, Max plan…"></label>
      <label class="field">Model<input id="f_model" value="${esc(a.model || '')}" placeholder="Default"></label>
      <div class="field full">Permissions
        <div class="seg" id="f_seg"><span class="seg-ind"></span>
          <button data-v="safe">Read only</button><button data-v="auto_edit">Edit files</button><button data-v="full">Full access</button></div>
        <span class="help" id="f_seg_help"></span></div>
      <label class="field">5-hour token budget<input id="f_l5" type="number" min="0" value="${(a.limits || {}).tokens5h || ''}" placeholder="Optional"><span class="help">Shows a usage bar on Overview.</span></label>
      <label class="field">Weekly token budget<input id="f_lw" type="number" min="0" value="${(a.limits || {}).tokensWeek || ''}" placeholder="Optional"></label>
      <label class="field full">CLI location<input id="f_cli" value="${esc(a.cliPath || '')}" placeholder="Found automatically"></label>
      <label class="field full" id="f_extra_wrap">Arguments<input id="f_extra" value="${esc(a.extraArgs || '')}" placeholder="The prompt is sent on standard input"></label>
      <label class="check full"><input type="checkbox" id="f_default" ${a.useDefaultLogin ? 'checked' : ''}><span>Use the sign-in already on this PC<span class="help">For one account per type that you signed into before installing Hivemind.</span></span></label>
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
      $('#f_extra_wrap', m).style.display = p === 'custom' ? '' : 'none';
      $('#f_plain_wrap', m).style.display = p === 'gemini' ? '' : 'none';
      if (isNew && !$('#f_name', m).dataset.touched) $('#f_name', m).value = `${provLabel(p).split(' ')[0]} ${count(p) + 1}`;
      if (isNew) $('#f_default', m).checked = p === 'antigravity' && count(p) === 0;
      $('#f_note', m).innerHTML = SETUP[p];
    };
    $('#f_name', m).oninput = (e) => (e.target.dataset.touched = 1);
    $('#f_provider', m).onchange = sync;
    sync();
    if (!isNew) $('#f_name', m).dataset.touched = 1;
    $('#f_cancel', m).onclick = closeModal;
    $('#f_save', m).onclick = async () => {
      const saved = await call('agent:save', {
        id: a.id, color: a.color,
        provider: $('#f_provider', m).value, name: $('#f_name', m).value, accountLabel: $('#f_label', m).value,
        model: $('#f_model', m).value, approval, cliPath: $('#f_cli', m).value,
        extraArgs: $('#f_extra', m).value, useDefaultLogin: $('#f_default', m).checked, plainOutput: $('#f_plain', m).checked,
        limits: { tokens5h: $('#f_l5', m).value, tokensWeek: $('#f_lw', m).value },
      });
      const i = S.config.agents.findIndex((x) => x.id === saved.id);
      if (i >= 0) S.config.agents[i] = saved; else S.config.agents.push(saved);
      closeModal();
      toast(isNew ? `${saved.name} added. Choose Sign in to connect it.` : 'Saved.');
      render();
    };
  });
}

// ---------- command palette ----------
const PAL = { items: [], sel: 0 };
function paletteItems() {
  const items = [
    { g: 'Actions', ic: 'plus', t: 'New chat', k: `${MOD} N`, run: () => newChat() },
    { g: 'Actions', ic: 'accounts', t: 'Add account', run: () => { go('accounts'); editAgent(); } },
    { g: 'Actions', ic: 'theme', t: 'Switch theme', run: toggleTheme },
    { g: 'Actions', ic: 'refresh', t: 'Check for updates', run: checkUpdates },
    ...(S.agents.some((a) => a.state === 'working') ? [{ g: 'Actions', ic: 'stop', t: 'Stop all accounts', run: () => call('agent:stopAll') }] : []),
    { g: 'Go to', ic: 'overview', t: 'Overview', k: `${MOD} 1`, run: () => go('overview') },
    { g: 'Go to', ic: 'terminal', t: 'Terminal', k: `${MOD} 2`, run: () => go('terminal') },
    { g: 'Go to', ic: 'brain', t: 'Brain', k: `${MOD} 3`, run: () => go('brain') },
    { g: 'Go to', ic: 'accounts', t: 'Accounts', k: `${MOD} 4`, run: () => go('accounts') },
    ...S.agents.map((a) => ({ g: 'Chat with', ic: 'chat', t: a.name, hint: `${provLabel(a.provider)} · ${STATE_LABEL[a.state]}`, run: () => newChat(a.id) })),
    ...S.threads.map((t) => ({ g: 'Chats', ic: 'chat', t: t.title, hint: ago(t.updated), run: () => openThread(t.id) })),
  ];
  return items;
}
function openPalette() {
  closeMenu();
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
  else if (k === 'n') { e.preventDefault(); newChat(); }
  else if (['1', '2', '3', '4'].includes(k)) { e.preventDefault(); go(['overview', 'terminal', 'brain', 'accounts'][+k - 1]); }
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
});
hive.on('push:msg', ({ threadId, msg }) => patchMsg(threadId, msg));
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
hive.on('push:brain', () => { if (S.view === 'brain' && S.brainTab !== 'files') renderBrain(); });
hive.on('push:update', (u) => { S.update = u; renderFoot(); });
window.addEventListener('resize', moveNavInd);

(async function boot() {
  const st = await call('state:get');
  Object.assign(S, st);
  if (S.config.theme && S.config.theme !== document.documentElement.dataset.theme) {
    document.documentElement.dataset.theme = S.config.theme;
    localStorage.setItem('theme', S.config.theme);
  }
  render();
})();
