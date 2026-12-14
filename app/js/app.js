/* global mpRender, mpClose, modelPicker, barsHtml, updChanged, updSide, wireUpdSide, whatsNew, whatsNewOnBoot, hive, icon, driftMark, Logos, md, Fx, applyTheme, THEMES, PAGES, C, P, openPanel, closePanel, memoryBox, cloneDialog, voiceToggle, projStep, drawBody, termRun, composerAgentsChanged, saveC, chatMore */
// Drift window: state, routing, sidebar, menus, dialogs and toasts.
// Views live in home.js, chat.js, preview.js, settings.js, github.js and brain.js.

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const IS_MAC = /Mac/.test(navigator.platform);
const MOD = IS_MAC ? '⌘' : 'Ctrl';
const call = async (name, arg) => {
  const r = await hive.call(name, arg);
  if (r && typeof r === 'object' && !Array.isArray(r) && r.error) throw new Error(r.error);
  return r;
};

const S = {
  config: null, providers: [], agents: [], threads: [], version: '', platform: '',
  view: 'home', threadId: null, thread: null, page: 'general',
  update: null, github: null, remote: null, skills: null,
  open: {}, // thread id -> full thread, for chats opened this session
};
const setting = (k) => (S.config && S.config.settings ? S.config.settings[k] : undefined);
const agent = (id) => S.agents.find((a) => a.id === id) || (S.config && S.config.agents.find((a) => a.id === id));
const prov = (id) => S.providers.find((p) => p.id === id) || { id, label: id };

// ---------- small helpers ----------
function ago(t) {
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function dur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
function fmtN(n) {
  n = +n || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}
function untilTxt(t) {
  if (!t) return '';
  const m = Math.max(0, Math.round((t - Date.now()) / 60000));
  if (m < 60) return `${m}m`;
  if (m < 60 * 48) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.round(m / 1440)}d`;
}
const wsName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'No folder';
const logo = (p, size = '') => Logos.tile(p, size);
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---------- toasts ----------
function toast(text, opts = {}) {
  const el = document.createElement('div');
  el.className = `toast ${opts.err ? 'err' : ''}`;
  el.innerHTML = `${icon(opts.err ? 'warn' : opts.icon || 'check', 15)}<span>${esc(text)}</span>${opts.action ? `<button>${esc(opts.action)}</button>` : ''}`;
  if (opts.action) el.querySelector('button').onclick = () => { opts.onAction && opts.onAction(); gone(); };
  $('#toasts').appendChild(el);
  const gone = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  setTimeout(gone, opts.ms || (opts.err ? 5200 : 2800));
}
const fail = (e) => toast(e && e.message ? e.message : String(e), { err: true });

// ---------- menus ----------
let menuEl = null;
function closeMenu() {
  if (!menuEl) return;
  const m = menuEl;
  menuEl = null;
  document.removeEventListener('mousedown', menuAway, true);
  if (m._anchor) m._anchor.classList.remove('open');
  m.classList.add('out');
  m.style.pointerEvents = 'none';
  setTimeout(() => m.remove(), 130);
}
function menuAway(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
// items: [{ label, icon, sub, on, danger, disabled, right, fn } | 'sep' | { head }]
function openMenu(anchor, items, opts = {}) {
  closeMenu();
  const m = document.createElement('div');
  m.className = `menu ${opts.cls || ''}`;
  m.innerHTML = items.map((it, i) => {
    if (it === 'sep') return '<div class="menu-sep"></div>';
    if (it.head) return `<div class="menu-label">${esc(it.head)}</div>`;
    if (it.html) return it.html;
    return `<button class="menu-item ${it.danger ? 'danger' : ''} ${it.on ? 'on' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>
      ${it.logo ? logo(it.logo, 'xs') : it.icon ? icon(it.icon, 15) : it.bars != null ? barsHtml(it.bars) : ''}<span class="grow">${esc(it.label)}${it.sub ? `<span class="menu-sub">${esc(it.sub)}</span>` : ''}</span>
      ${it.right ? `<small>${esc(it.right)}</small>` : ''}${it.on ? `<span class="tick">${icon('check', 14)}</span>` : ''}</button>`;
  }).join('');
  document.body.appendChild(m);
  m.addEventListener('click', (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const it = items[+b.dataset.i];
    if (!it.keep) closeMenu();
    it.fn && it.fn();
  });
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth, h = m.offsetHeight;
  let x = opts.alignRight ? r.right - w : r.left;
  let y = opts.up || r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6;
  x = Math.max(8, Math.min(x, innerWidth - w - 8));
  y = Math.max(8, Math.min(y, innerHeight - h - 8));
  m.style.left = `${x}px`;
  m.style.top = `${y}px`;
  menuEl = m;
  setTimeout(() => document.addEventListener('mousedown', menuAway, true));
  return m;
}

// ---------- dialogs ----------
function modal(html, opts = {}) {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.id = 'modalBack';
  back.innerHTML = `<div class="modal ${opts.wide ? 'wide' : ''}" role="dialog">${html}</div>`;
  back.addEventListener('mousedown', (e) => { if (e.target === back && !opts.sticky) closeModal(); });
  document.body.appendChild(back);
  const first = back.querySelector('input, textarea, select');
  if (first) setTimeout(() => first.focus(), 30);
  return back.firstElementChild;
}
function closeModal() { const b = $('#modalBack'); if (b) b.remove(); }
function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise((res) => {
    const m = modal(`<h2>${esc(title)}</h2><p class="sub">${esc(text)}</p><div class="modal-acts"><button class="btn ghost" data-x="0">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-x="1">${esc(okLabel)}</button></div>`);
    m.onclick = (e) => { const b = e.target.closest('[data-x]'); if (b) { closeModal(); res(b.dataset.x === '1'); } };
  });
}
function askBox(title, label, value = '', okLabel = 'Save') {
  return new Promise((res) => {
    const m = modal(`<h2>${esc(title)}</h2><div class="form" style="margin-top:14px"><label class="field"><span>${esc(label)}</span><input class="input" id="askIn" value="${esc(value)}"></label></div>
      <div class="modal-acts"><button class="btn ghost" data-x="0">Cancel</button><button class="btn primary" data-x="1">${esc(okLabel)}</button></div>`);
    const inp = $('#askIn', m);
    inp.select();
    const done = (ok) => { const v = inp.value.trim(); closeModal(); res(ok ? v : null); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    m.onclick = (e) => { const b = e.target.closest('[data-x]'); if (b) done(b.dataset.x === '1'); };
  });
}

// Segmented control with a sliding indicator.
function seg(items, value, cls = '') {
  return `<div class="seg ${cls}" data-seg>${items.map(([v, label, ic]) => `<button data-v="${esc(v)}" class="${v === value ? 'on' : ''}">${ic ? icon(ic, 14) : ''}<span>${esc(label)}</span></button>`).join('')}<i class="ind"></i></div>`;
}
function segInd(root = document) {
  $$('[data-seg]', root).forEach((s) => {
    const on = $('button.on', s);
    const ind = $('.ind', s);
    if (!on || !ind) { if (ind) ind.style.width = '0'; return; }
    ind.style.left = `${on.offsetLeft}px`;
    ind.style.width = `${on.offsetWidth}px`;
  });
}
function wireSeg(el, fn) {
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seg] button');
    if (!b) return;
    $$('button', b.parentElement).forEach((x) => x.classList.toggle('on', x === b));
    segInd(b.parentElement.parentElement);
    fn(b.dataset.v, b.parentElement);
  });
}

// ---------- look ----------
function applyLook() {
  const st = (S.config && S.config.settings) || {};
  const r = document.documentElement;
  r.dataset.accent = st.accent || 'mono';
  r.dataset.radius = st.radius || 'balanced';
  r.dataset.horizon = st.horizon || 'balanced';
  r.dataset.motion = st.motion || 'standard';
  r.dataset.contrast = st.contrast || 'default';
  r.dataset.font = st.font || 'google';
  r.dataset.density = st.density || 'comfortable';
  r.dataset.mascots = st.mascots === false ? 'off' : 'on';
  r.style.setProperty('--glow', String((st.glow == null ? 100 : st.glow) / 100));
  r.style.setProperty('--fs', `${st.fontSize || 13.5}px`);
  applyTheme(st.theme || null);
  const cv = $('#glyphs');
  if (!S.fx) S.fx = {};
  if (S.fx.key !== `${st.glyphs !== false}|${st.motion}`) {
    S.fx.key = `${st.glyphs !== false}|${st.motion}`;
    S.fx.g = Fx.glyphs(cv, { on: st.glyphs !== false, motion: st.motion || 'standard' });
  }
}
async function saveSettings(patch) {
  try {
    S.config = await call('config:set', { settings: patch });
    applyLook();
  } catch (e) { fail(e); }
}

// ---------- sidebar ----------
const NAV = [['brain', 'Brain', 'brain']];
function renderSide() {
  $('#brandMark').innerHTML = driftMark(22);
  $('#sideClose').innerHTML = icon('sidebar', 17);
  $('#sideOpen').innerHTML = icon('sidebar', 17);
  $('#newChat').innerHTML = `${icon('compose', 16)}<span>New chat</span><kbd>${MOD} N</kbd>`;
  $('#searchBtn').innerHTML = icon('search', 16);
  renderNav();
  renderThreads();
  renderFoot();
}
function renderNav() {
  $('#nav').innerHTML = NAV.map(([v, label, ic]) => `<button class="nav-item ${S.view === v ? 'on' : ''}" data-nav="${v}">${icon(ic, 17)}<span>${label}</span></button>`).join('');
}
function groupOf(t) {
  if (t.pinned) return 'Pinned';
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const day = d.getTime();
  if (t.updated >= day) return 'Today';
  if (t.updated >= day - 864e5) return 'Yesterday';
  if (t.updated >= day - 7 * 864e5) return 'Previous 7 days';
  if (t.updated >= day - 30 * 864e5) return 'Previous 30 days';
  return 'Older';
}
let lastThreadsHtml = '';
function renderThreads() {
  const list = S.threads.filter((t) => !t.empty || t.id === S.threadId);
  const byProject = setting('sideGroup') === 'project';
  const groups = {};
  const order = byProject ? ['Pinned'] : ['Pinned', 'Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older'];
  const wsOf = {};
  for (const t of list) {
    const g = t.pinned ? 'Pinned' : byProject ? `p:${t.workspace || ''}` : groupOf(t);
    if (!groups[g]) { groups[g] = []; if (byProject && g !== 'Pinned') { order.push(g); wsOf[g] = t.workspace || ''; } }
    groups[g].push(t);
  }
  let html = `<div class="t-head"><span>Chats</span><button class="icon-btn sm ${byProject ? 'on' : ''}" id="grpBtn" title="${byProject ? 'Group by date' : 'Group by project'}">${icon(byProject ? 'folder' : 'clock', 14)}</button></div>`;
  for (const g of order) {
    if (!groups[g]) continue;
    html += byProject && g !== 'Pinned'
      ? `<div class="t-group proj" title="${esc(wsOf[g])}">${icon('folder', 12)}<span class="grow">${esc(wsName(wsOf[g]))}</span><button class="t-new" data-tnew="${esc(wsOf[g])}" title="New chat in this project">${icon('plus', 13)}</button></div>`
      : `<div class="t-group">${g}</div>`;
    for (const t of groups[g]) {
      html += `<div class="t-item ${t.id === S.threadId && S.view === 'chat' ? 'on' : ''}" data-t="${t.id}" role="button" tabindex="0">
        <span class="t-name">${esc(t.title || 'New chat')}</span>${t.running ? '<i class="live"></i>' : t.team ? `<span class="t-team" title="Team chat">${icon('team', 13)}</span>` : ''}
        <button class="t-more" data-tmore="${t.id}" title="More">${icon('more', 15)}</button></div>`;
    }
  }
  if (!list.length) html += '<div class="t-empty">Your chats show up here.</div>';
  if (html === lastThreadsHtml) return;
  lastThreadsHtml = html;
  $('#threads').innerHTML = html;
}
function renderFoot() {
  const accs = S.agents.slice(0, 8).map((a) => `<button class="acc-dot" data-acc="${a.id}" title="${esc(a.name)} · ${esc(a.state)}">${logo(a.provider, 'sm')}<i class="st ${esc(a.state)}"></i></button>`).join('');
  const html = `<div class="acc-dots">${accs}${S.agents.length ? '' : '<button class="acc-add" data-go="settings:accounts" title="Add an account">' + icon('plus', 14) + '</button>'}</div>
    <button class="icon-btn ${S.view === 'settings' ? 'on' : ''}" data-go="settings" title="Settings">${icon('settings', 17)}</button>`;
  if ($('#sideFoot')._h === html) return;
  $('#sideFoot')._h = html;
  $('#sideFoot').innerHTML = html;
}
function threadMenu(id, anchor) {
  const t = S.threads.find((x) => x.id === id);
  if (!t) return;
  openMenu(anchor, [
    { label: 'Rename', icon: 'edit', fn: async () => { const v = await askBox('Rename chat', 'Name', t.title); if (v) call('thread:update', { id, patch: { title: v } }).catch(fail); } },
    { label: t.pinned ? 'Unpin' : 'Pin', icon: 'pin', fn: () => call('thread:update', { id, patch: { pinned: !t.pinned } }).catch(fail) },
    { label: 'Duplicate', icon: 'copy', fn: () => call('thread:duplicate', id).then((n) => openThread(n.id)).catch(fail) },
    'sep',
    { label: 'Delete', icon: 'trash', danger: true, fn: async () => {
      if (!(await confirmBox('Delete this chat?', 'Its messages are removed from Drift. Files in the folder stay.', 'Delete', true))) return;
      await call('thread:delete', id).catch(fail);
      delete S.open[id];
      if (S.threadId === id) go('home');
    } },
  ], { alignRight: true });
}
function sideOpen(on) {
  const app = $('#app');
  if (innerWidth <= 900) {
    app.classList.toggle('side-drawer', on);
    let sc = $('.scrim');
    if (on && !sc) { sc = document.createElement('div'); sc.className = 'scrim'; sc.onclick = () => sideOpen(false); document.body.appendChild(sc); }
    if (!on && sc) sc.remove();
  } else {
    app.classList.toggle('side-closed', !on);
    saveSettings({ sideOpen: on });
  }
  syncTitleBtn();
}
function syncTitleBtn() {
  const narrow = innerWidth <= 900;
  const closed = narrow ? !$('#app').classList.contains('side-drawer') : $('#app').classList.contains('side-closed');
  $('#sideOpen').style.display = closed ? '' : 'none';
}

// ---------- routing ----------
function setTitle(html, acts = '') {
  $('#tTitle').innerHTML = html;
  $('#tActs').innerHTML = acts;
}
// Page changes glide: the old page fades and drifts out while the new one rises in.
// Only the main area moves; sidebar and title bar switch at once. Falls back to a plain fade.
const VT_ORDER = { home: 0, chat: 1, brain: 2, settings: 3 };
function swapView(kind, render) {
  const root = document.documentElement;
  const still = root.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const main = $('#main');
  if (!document.startViewTransition || still || document.hidden) {
    main.classList.remove('view-enter');
    void main.offsetWidth;
    if (kind && !still) main.classList.add('view-enter');
    return render();
  }
  if (!kind) return render();
  root.dataset.vt = kind;
  const t = document.startViewTransition(() => render());
  t.finished.finally(() => { if (root.dataset.vt === kind) delete root.dataset.vt; });
  return t.updateCallbackDone;
}
async function go(view, arg) {
  if (view.startsWith('settings:')) { arg = view.split(':')[1]; view = 'settings'; }
  closeMenu();
  if (innerWidth <= 900) sideOpen(false);
  const prev = S.view;
  S.view = view;
  if (view !== 'chat') { S.threadId = null; S.thread = null; }
  renderNav();
  renderThreads();
  renderFoot();
  mpClose();
  mpRender();
  if (view === 'github') return go('settings:github');
  const kind = prev === view ? '' : (VT_ORDER[view] ?? 0) >= (VT_ORDER[prev] ?? 0) ? 'fwd' : 'back';
  if (view === 'home') return swapView(kind, renderHome);
  if (view === 'settings') { if (arg) S.page = arg; return swapView(kind, renderSettings); }
  if (view === 'brain') return swapView(kind, renderBrain);
}
async function openThread(id) {
  if (innerWidth <= 900) sideOpen(false);
  closeMenu();
  const t = S.open[id] || (await call('thread:get', id).catch(() => null));
  if (!t) { toast('That chat is gone.', { err: true }); return go('home'); }
  S.open[id] = t;
  const same = S.view === 'chat' && S.threadId === id;
  S.view = 'chat';
  S.threadId = id;
  S.thread = t;
  renderNav();
  renderThreads();
  renderFoot();
  swapView(same ? '' : 'swap', () => renderChat(t));
}
// A fresh chat page. The thread is made when the first message goes out.
function newChat() { go('home'); setTimeout(() => { const d = $('#draft'); if (d) d.focus(); }, 40); }

// ---------- command palette ----------
// One box for everything: chats, pages and actions. Type to filter; "> command" runs in the terminal.
function score(q, text) {
  if (!q) return 1;
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) return 100 - at + (at === 0 || t[at - 1] === ' ' ? 30 : 0);
  let i = 0, s = 0, last = -2;
  for (let k = 0; k < t.length && i < q.length; k++) {
    if (t[k] === q[i]) { s += k === last + 1 ? 3 : (k === 0 || t[k - 1] === ' ' ? 4 : 1); last = k; i++; }
  }
  return i === q.length ? s : 0;
}
function paletteItems(q) {
  const inChat = S.view === 'chat' && S.thread;
  const t = S.thread;
  const A = [];
  const add = (label, ic, fn, kbd = '', group = 'Actions', keys = '') => A.push({ label, icon: ic, fn, kbd, group, keys });
  if (inChat) {
    add('Show changes', 'diff', () => openPanel('changes'), '', 'This chat', 'diff git');
    add('Phone preview', 'device', () => openPanel('preview'), '', 'This chat', 'iphone android viewer');
    add('GitHub for this project', 'github', () => openPanel('github'), '', 'This chat', 'pull request issue actions release');
    add('Terminal', 'terminal', () => openPanel('term'), `${MOD} \``, 'This chat', 'shell console');
    add('Project memory', 'bookmark', () => memoryBox(t.workspace), '', 'This chat', 'notes remember');
    add('Rename chat', 'edit', () => askBox('Rename chat', 'Name', t.title).then((v) => { if (v) call('thread:update', { id: t.id, patch: { title: v } }).catch(fail); }), '', 'This chat');
    add(t.pinned ? 'Unpin chat' : 'Pin chat', 'pin', () => call('thread:update', { id: t.id, patch: { pinned: !t.pinned } }).catch(fail), '', 'This chat');
    add('Open folder', 'folder', () => hive.openPath(t.workspace), '', 'This chat', 'explorer finder');
    if (P.open) add('Close side panel', 'x', closePanel, '', 'This chat');
  }
  add('New chat', 'compose', newChat, `${MOD} N`);
  add('New team chat', 'team', () => { C.mode = 'team'; saveC(); newChat(); }, '', 'Actions', 'agents group');
  add('Speak a message', 'mic', () => voiceToggle(), `${MOD} M`, 'Actions', 'voice dictate microphone');
  add('Clone a repo', 'download', cloneDialog, '', 'Actions', 'github');
  add('Open a folder', 'folder', async () => { const p = await hive.pickFolder('Pick the working folder'); if (p) { C.ws = p; go('home'); } }, '', 'Actions', 'project workspace');
  add('Toggle sidebar', 'sidebar', () => $('#sideOpen').style.display === 'none' ? sideOpen(false) : sideOpen(true), `${MOD} B`);
  add('Group chats by project', 'folder', () => saveSettings({ sideGroup: setting('sideGroup') === 'project' ? 'date' : 'project' }).then(renderThreads), '', 'Actions', 'sidebar date');
  add('Stop everything', 'stop', () => call('agent:stopAll').then(() => toast('Stopped.')).catch(fail), '', 'Actions', 'cancel kill');
  add('Brain', 'brain', () => go('brain'), '', 'Pages', 'notes graph tasks');
  for (const [id, label, ic] of PAGES) add(id === 'general' ? 'Settings' : `Settings: ${label}`, ic, () => go(`settings:${id}`), id === 'general' ? `${MOD} ,` : '', 'Pages');
  for (const a of S.agents) add(`Use ${a.name}`, null, () => { C.agentId = a.id; C.mode = 'solo'; saveC(); if (t) { t.agentId = a.id; call('thread:update', { id: t.id, patch: { agentId: a.id } }).catch(() => {}); } composerAgentsChanged(); }, '', 'Accounts', `${a.provider} account switch`), (A[A.length - 1].logo = a.provider);
  for (const th of [...THEMES, ...(setting('themes') || [])]) add(`Theme: ${th.name}`, 'palette', () => saveSettings({ theme: th.theme }), '', 'Look', 'colour color');
  add('Check for updates', 'download', () => go('settings:about').then(() => call('update:check')).catch(fail), '', 'Actions');
  add('What is new in Drift', 'spark', () => whatsNew(S.version, true), '', 'Actions');
  const chats = S.threads.filter((x) => !x.empty).map((x) => ({ label: x.title || 'New chat', icon: x.team ? 'team' : 'compose', sub: `${wsName(x.workspace)} · ${ago(x.updated)}`, fn: () => openThread(x.id), group: 'Chats', keys: x.workspace || '' }));
  if (q.startsWith('>')) {
    const cmd = q.slice(1).trim();
    if (!inChat) return [{ label: 'Open a chat to use its terminal', icon: 'terminal', fn: () => {}, group: 'Terminal' }];
    return [{ label: cmd ? `Run: ${cmd}` : 'Type a command to run', icon: 'terminal', sub: wsName(t.workspace), fn: () => { if (cmd) { openPanel('term'); termRun(cmd); } }, group: 'Terminal' }];
  }
  if (!q) return [...A.filter((x) => x.group === 'This chat').slice(0, 4), ...chats.slice(0, 6).map((c) => ({ ...c, group: 'Recent chats' })), ...A.filter((x) => x.group === 'Actions').slice(0, 4)];
  return [...A, ...chats].map((x) => ({ x, s: Math.max(score(q, x.label), score(q, `${x.keys || ''}`) * 0.6) })).filter((r) => r.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((r) => r.x);
}
function openSearch() {
  closeMenu();
  const old = $('.searchbox');
  if (old) { old.remove(); $('#palBack') && $('#palBack').remove(); return; }
  const box = document.createElement('div');
  box.className = 'searchbox';
  box.innerHTML = `<span class="s-ic">${icon('search', 18)}</span><input placeholder="Search chats, run actions… ( > runs a command )" id="sIn" spellcheck="false" autocomplete="off"><div class="res" id="sRes"></div>
    <div class="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>&gt;</kbd> terminal</span><span><kbd>esc</kbd> close</span></div>`;
  const back = document.createElement('div');
  back.className = 'modal-back pal-back';
  back.id = 'palBack';
  const close = () => { box.remove(); back.remove(); };
  back.onclick = close;
  document.body.appendChild(back);
  document.body.appendChild(box);
  const inp = $('#sIn');
  let sel = 0, items = [];
  const draw = () => {
    const q = inp.value.trim().toLowerCase();
    items = paletteItems(q);
    sel = Math.min(sel, Math.max(0, items.length - 1));
    let g = '';
    $('#sRes').innerHTML = items.map((it, i) => {
      const head = it.group !== g ? `<div class="menu-label">${esc((g = it.group))}</div>` : '';
      return `${head}<button class="menu-item ${i === sel ? 'kb' : ''}" data-i="${i}">${it.logo ? logo(it.logo, 'xs') : icon(it.icon || 'right', 15)}<span class="grow">${esc(it.label)}${it.sub ? `<span class="menu-sub">${esc(it.sub)}</span>` : ''}</span>${it.kbd ? `<kbd>${esc(it.kbd)}</kbd>` : ''}</button>`;
    }).join('') || '<div class="t-empty">Nothing found.</div>';
    const on = $('#sRes .kb');
    if (on) on.scrollIntoView({ block: 'nearest' });
  };
  const pick = (i) => { const it = items[i]; close(); if (it) it.fn(); };
  inp.oninput = () => { sel = 0; draw(); };
  inp.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); draw(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
  };
  $('#sRes').onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) pick(+b.dataset.i); };
  draw();
  inp.focus();
}

// ---------- push events ----------
function wirePush() {
  hive.on('push:threads', (list) => {
    S.threads = list || [];
    renderThreads();
    // Keep the open chat's title in step (it gets a name after the first message).
    const cur = S.thread && S.threads.find((t) => t.id === S.thread.id);
    if (cur && cur.title && cur.title !== S.thread.title) {
      S.thread.title = cur.title;
      const n = $('#tName');
      if (n) n.textContent = cur.title;
    }
  });
  hive.on('push:agents', (list) => {
    S.agents = list || [];
    renderFoot();
    if (S.view === 'chat' && typeof chatAgentsChanged === 'function') chatAgentsChanged();
    if (S.view === 'home' && typeof homeAgentsChanged === 'function') homeAgentsChanged();
    if (S.view === 'settings' && S.page === 'accounts' && typeof settingsAgentsChanged === 'function') settingsAgentsChanged();
    const mb = $('#mascots');
    if (mb) mb.classList.toggle('busy', S.agents.some((a) => a.state === 'working'));
  });
  hive.on('push:msg', ({ threadId, msg }) => {
    const t = S.open[threadId];
    if (!t || !msg) return;
    const i = t.messages.findIndex((m) => m.id === msg.id);
    const wasRunning = i >= 0 && t.messages[i].status === 'running';
    if (i >= 0) t.messages[i] = msg; else t.messages.push(msg);
    if (S.view === 'chat' && S.threadId === threadId) { chatMsg(msg); projStep(msg); }
    if (wasRunning && msg.status && msg.status !== 'running' && msg.role === 'assistant' && setting('notifyDone') !== false) {
      hive.notify(`${msg.agentName || 'Drift'} finished`, (msg.text || msg.error || '').slice(0, 140));
      if (Math.random() < 0.6) Fx.heart(Math.random() < 0.5 ? 'ember' : 'iris');
    }
  });
  hive.on('push:expo', ({ threadId, expo }) => { const t = S.open[threadId]; if (t) { t.expo = expo; if (S.threadId === threadId) chatLinks(); } });
  hive.on('push:preview', ({ threadId, preview }) => { const t = S.open[threadId]; if (t) { t.preview = preview; if (S.threadId === threadId) chatLinks(true); } });
  hive.on('push:termOut', (e) => termOut(e));
  hive.on('push:termExit', (e) => termExit(e));
  hive.on('push:termNew', (e) => termNew(e));
  hive.on('push:update', (u) => updChanged(u || {}));
  hive.on('push:github', (g) => { S.github = g; if (S.view === 'settings' && S.page === 'github') renderSettings(); if (S.view === 'chat' && P.open && P.tab === 'github') drawBody(); });
  hive.on('push:remote', (r) => { S.remote = r; if (S.view === 'settings' && S.page === 'phone') settingsRemoteChanged(); });
  hive.on('push:colab', (c) => { S.colab = c; if (S.view === 'settings' && S.page === 'phone') settingsRemoteChanged(); });
  hive.on('push:brain', () => { if (S.view === 'brain') brainChanged(); });
  hive.on('push:skills', (l) => { S.skills = l; if (S.view === 'settings' && S.page === 'skills') renderSettings(); });
}

// ---------- window chrome ----------
function renderWinCtl() {
  const w = $('#winctl');
  if (!hive.tauri || IS_MAC) { document.body.classList.add('no-winctl'); return; }
  w.innerHTML = `<button data-w="min" title="Minimize">${icon('minus', 16)}</button><button data-w="max" title="Maximize">${icon('square', 14)}</button><button data-w="close" class="close" title="Close">${icon('x', 16)}</button>`;
  w.onclick = (e) => { const b = e.target.closest('[data-w]'); if (b) hive.win[b.dataset.w](); };
  const sync = async () => { const m = await hive.win.isMax(); const b = $('[data-w="max"]', w); if (b) b.innerHTML = icon(m ? 'restore' : 'square', 14); };
  hive.win.onResize(debounce(sync, 120));
  sync();
  $('#titlebar').addEventListener('dblclick', (e) => { if (e.target.hasAttribute('data-tauri-drag-region')) hive.win.max(); });
}

function wireGlobal() {
  $('#newChat').onclick = newChat;
  $('#searchBtn').onclick = openSearch;
  $('#sideClose').onclick = () => sideOpen(false);
  $('#sideOpen').onclick = () => sideOpen(true);
  $('#nav').onclick = (e) => { const b = e.target.closest('[data-nav]'); if (b) go(b.dataset.nav); };
  $('#mpSlot').onclick = (e) => { const b = e.target.closest('#mpBtn'); if (b) return modelPicker(b); const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); };
  $('#threads').onclick = (e) => {
    if (e.target.closest('#grpBtn')) return saveSettings({ sideGroup: setting('sideGroup') === 'project' ? 'date' : 'project' }).then(renderThreads);
    const tn = e.target.closest('[data-tnew]');
    if (tn) { C.ws = tn.dataset.tnew || null; return newChat(); }
    const more = e.target.closest('[data-tmore]');
    if (more) { e.stopPropagation(); return threadMenu(more.dataset.tmore, more); }
    const t = e.target.closest('[data-t]');
    if (t) openThread(t.dataset.t);
  };
  $('#threads').oncontextmenu = (e) => { const t = e.target.closest('[data-t]'); if (t) { e.preventDefault(); threadMenu(t.dataset.t, t); } };
  $('#sideFoot').onclick = (e) => {
    const g = e.target.closest('[data-go]');
    if (g) return go(g.dataset.go);
    const a = e.target.closest('[data-acc]');
    if (a) go('settings:accounts');
  };
  document.addEventListener('keydown', (e) => {
    const mod = IS_MAC ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
    else if (mod && (e.key.toLowerCase() === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p'))) { e.preventDefault(); openSearch(); }
    else if (mod && e.shiftKey && e.key.toLowerCase() === 'm') { e.preventDefault(); const b = $('#mpBtn'); if (b) modelPicker(b); }
    else if (mod && e.key.toLowerCase() === 'm' && $('#draft')) { e.preventDefault(); voiceToggle(); }
    else if (mod && e.key === '`' && S.view === 'chat') { e.preventDefault(); openPanel('term', true); }
    else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); const narrow = innerWidth <= 900; sideOpen(narrow ? !$('#app').classList.contains('side-drawer') : $('#app').classList.contains('side-closed')); }
    else if (mod && e.key === ',') { e.preventDefault(); go('settings'); }
    else if (e.key === 'Escape') { if ($('#modalBack')) closeModal(); else closeMenu(); }
  });
  // Links in messages open in the browser; files open in their app.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a && /^https?:/.test(a.getAttribute('href'))) { e.preventDefault(); hive.openUrl(a.href); }
  });
  window.addEventListener('resize', debounce(() => { syncTitleBtn(); segInd(); if (typeof previewFit === 'function') previewFit(); }, 60));
}

async function boot() {
  renderWinCtl();
  wireGlobal();
  let st;
  try { st = await call('state:get'); } catch (e) { document.body.innerHTML = `<div class="empty" style="height:100vh;justify-content:center"><h3>Drift could not start</h3><p>${esc(e.message)}</p></div>`; return; }
  Object.assign(S, { config: st.config, providers: st.providers, agents: st.agents, threads: st.threads, version: st.version, platform: st.platform, update: st.update, github: st.github });
  applyLook();
  if (setting('sideOpen') === false || innerWidth <= 900) $('#app').classList.add('side-closed');
  renderSide();
  syncTitleBtn();
  wirePush();
  wireUpdSide();
  updSide();
  go('home');
  whatsNewOnBoot();
  requestAnimationFrame(() => hive.win.show());
}
