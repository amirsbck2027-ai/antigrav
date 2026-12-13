/* global S, $, $$, esc, icon, call, hive, toast, avatar, agentById, colorOf, wsName, gitMenu, cloneDialog, fetchGit, refreshCtx, go, REDUCED, clock */
// The panel on the right of a chat. Terminals: every command each AI ran in this chat, plus
// terminals of your own in the chat's folder. GitHub: changes, commit and push, pull for the
// chat's project. Keeping both here keeps the main sidebar short.

S.cp = { open: localStorage.getItem('cpOpen') === '1', tab: localStorage.getItem('cpTab') || 'term', sel: {}, ut: {}, byId: {}, git: {}, w: +localStorage.getItem('cpW') || 400 };

const noAnsi = (s) => String(s == null ? '' : s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r(?!\n)/g, '\n');
const clipOut = (s, n = 20000) => { const x = noAnsi(s); return x.length > n ? `… ${x.length - n} earlier characters hidden\n${x.slice(-n)}` : x; };

function cpButtons() {
  const live = cpLive();
  return `<span class="cp-togs"><button class="icon-btn cp-tog" data-cptog="term" title="Terminals in this chat">${icon('terminal', 15)}${live ? '<i class="cp-live"></i>' : ''}</button>
    <button class="icon-btn cp-tog" data-cptog="git" title="GitHub for this project">${icon('github', 15)}</button></span>`;
}
function cpLive() {
  const t = S.thread;
  if (!t) return false;
  return t.messages.some((m) => m.status === 'running' && (m.steps || []).some((s) => s.type === 'command' && s.output == null)) || (S.cp.ut[t.id] || []).some((u) => u.running);
}
function cpWire() {
  $$('[data-cptog]').forEach((b) => { b.onclick = () => cpToggle(b.dataset.cptog); });
}
function cpToggle(tab) {
  if (S.cp.open && S.cp.tab === tab) S.cp.open = false;
  else { S.cp.open = true; S.cp.tab = tab; }
  localStorage.setItem('cpOpen', S.cp.open ? '1' : '0');
  localStorage.setItem('cpTab', S.cp.tab);
  drawPanel(true);
}

// ---------- panel frame ----------
function drawPanel(anim) {
  const el = $('#cpanel');
  $$('[data-cptog]').forEach((b) => b.classList.toggle('on', S.cp.open && b.dataset.cptog === S.cp.tab));
  if (!el || !S.thread) return;
  const sp = el.closest('.chat-split');
  if (sp) { sp.classList.toggle('cp-on', S.cp.open); sp.style.setProperty('--cpw', `${S.cp.w}px`); }
  if (!S.cp.open) { el.innerHTML = ''; return; }
  const tab = S.cp.tab;
  el.innerHTML = `<div class="cp-grip" id="cpGrip" title="Drag to resize"></div>
    <div class="cp-head"><div class="cp-tabs"><button class="cp-tab ${tab === 'term' ? 'on' : ''}" data-cptab="term">${icon('terminal', 13)}Terminals</button>
      <button class="cp-tab ${tab === 'git' ? 'on' : ''}" data-cptab="git">${icon('github', 13)}GitHub</button></div>
      <span class="grow"></span><button class="icon-btn" data-cpclose title="Close panel">${icon('x', 14)}</button></div>
    <div class="cp-body" id="cpBody"></div>`;
  if (anim && !REDUCED) el.animate([{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  el.onclick = cpClick;
  el.onkeydown = cpKey;
  cpGrip();
  if (tab === 'term') drawTerms(); else drawGit();
}

function cpGrip() {
  const g = $('#cpGrip');
  if (!g) return;
  g.onpointerdown = (e) => {
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = S.cp.w;
    const sp = g.closest('.chat-split');
    g.onpointermove = (ev) => { S.cp.w = Math.max(300, Math.min(760, w0 + (x0 - ev.clientX))); sp.style.setProperty('--cpw', `${S.cp.w}px`); };
    g.onpointerup = () => { g.onpointermove = null; localStorage.setItem('cpW', String(S.cp.w)); };
  };
}

// ---------- terminals ----------
function aiSessions(t) {
  const by = new Map();
  for (const m of t.messages) {
    if (m.role === 'user' || m.role === 'team' || !m.agentId) continue;
    const cmds = (m.steps || []).filter((s) => s.type === 'command');
    if (!cmds.length) continue;
    let s = by.get(m.agentId);
    if (!s) {
      const a = agentById(m.agentId) || { name: m.agentName, color: m.color };
      s = { key: `ai:${m.agentId}`, agent: { ...a, name: a.name || m.agentName, color: a.color || m.color || colorOf(m.agentId) }, cmds: [], running: false };
      by.set(m.agentId, s);
    }
    for (const c of cmds) {
      const running = m.status === 'running' && c.output == null;
      if (running) s.running = true;
      s.cmds.push({ cmd: c.command || '', out: c.output, err: c.isError, running, t: m.t });
    }
  }
  return [...by.values()];
}
const userTerms = (t) => (S.cp.ut[t.id] = S.cp.ut[t.id] || []);

function cpSel(t, ai, ut) {
  const keys = [...ai.map((s) => s.key), ...ut.map((u) => `u:${u.id}`)];
  let sel = S.cp.sel[t.id];
  if (!keys.includes(sel)) sel = (ai.find((s) => s.running) || ai[ai.length - 1] || {}).key || (ut[0] ? `u:${ut[0].id}` : '');
  S.cp.sel[t.id] = sel;
  return sel;
}

function drawTerms(focus) {
  const body = $('#cpBody');
  const t = S.thread;
  if (!body || !t) return;
  const ai = aiSessions(t);
  const ut = userTerms(t);
  const sel = cpSel(t, ai, ut);
  const chips = ai.map((s) => `<button class="cp-chip ${sel === s.key ? 'on' : ''} ${s.running ? 'live' : ''}" data-cpsel="${s.key}" style="--ac:${s.agent.color}">${avatar(s.agent, 'xs')}<span class="nm">${esc(s.agent.name)}</span><i class="n">${s.cmds.length}</i></button>`)
    .concat(ut.map((u) => `<button class="cp-chip mine ${sel === `u:${u.id}` ? 'on' : ''} ${u.running ? 'live' : ''}" data-cpsel="u:${u.id}"><span class="ti">${icon('terminal', 12)}</span><span class="nm">${esc(u.name)}</span><span class="cp-x" data-cpdel="${u.id}" title="Close terminal">${icon('x', 11)}</span></button>`))
    .join('');
  const s = ai.find((x) => x.key === sel);
  const u = sel.startsWith('u:') ? S.cp.byId[sel.slice(2)] : null;
  let view;
  if (s) view = `<div class="cp-term ro" id="cpTerm" style="--ac:${s.agent.color}">${aiLogHtml(s)}</div>`;
  else if (u) view = `<div class="cp-term" id="cpTerm">${u.blocks.map(blockHtml).join('')}</div>${inRowHtml(u)}`;
  else {
    view = `<div class="cp-empty"><div class="cp-orb">${icon('terminal', 22)}</div><b>No terminals yet</b><span>When an AI runs a command in this chat, its terminal shows up here live. You can also open your own in ${esc(wsName(t.workspace))}.</span>
      <button class="btn primary" data-cpnew>${icon('plus', 14)}New terminal</button></div>`;
  }
  body.innerHTML = `<div class="cp-chips">${chips}<button class="cp-chip add" data-cpnew title="New terminal in ${esc(t.workspace)}">${icon('plus', 12)}<span class="nm">New</span></button></div>${view}`;
  const tm = $('#cpTerm');
  if (tm) tm.scrollTop = tm.scrollHeight;
  const inp = $('#cpIn');
  if (inp && focus) inp.focus();
}

function aiLogHtml(s) {
  return `<div class="cl-note">${avatar(s.agent, 'xs')}<span>${esc(s.agent.name)}'s commands in this chat. Read only.</span></div>` + s.cmds.map((c) => `
    <div class="cl-cmd ${c.err ? 'bad' : ''}"><span class="pr">❯</span><code>${esc(c.cmd)}</code>${c.running ? '<span class="mini-spin"></span>' : c.err ? '<span class="cl-st">failed</span>' : ''}</div>
    ${c.out ? `<pre class="cl-out">${esc(clipOut(c.out))}</pre>` : c.running ? '<pre class="cl-out dim">running…</pre>' : ''}`).join('');
}

function blockHtml(b) {
  if (b.k === 'in') return `<div class="cl-cmd"><span class="cwd">${esc(wsName(b.cwd))}</span><span class="pr">❯</span><code>${esc(b.x)}</code></div>`;
  if (b.k === 'sys') return `<div class="cl-sys ${b.bad ? 'bad' : ''}">${esc(b.x)}</div>`;
  return `<pre class="cl-out">${b.parts.map((p) => `<span${p.err ? ' class="e"' : ''}>${esc(noAnsi(p.x))}</span>`).join('')}</pre>`;
}
function inRowHtml(u) {
  return `<div class="cp-in ${u.running ? 'busy' : ''}" id="cpInRow"><span class="cwd" title="${esc(u.cwd)}">${icon('folder', 12)}${esc(wsName(u.cwd))}</span><span class="pr">❯</span>
    <input id="cpIn" spellcheck="false" autocomplete="off" placeholder="${u.running ? 'Running. Ctrl+C stops it' : 'Type a command, press Enter'}">
    ${u.running ? `<button class="btn sm" data-cpstop>${icon('stop', 12)}Stop</button>` : ''}</div>`;
}

let cpN = 0;
function newTerm() {
  const t = S.thread;
  const list = userTerms(t);
  const id = `${t.id}-${Date.now().toString(36)}${++cpN}`;
  const n = list.length ? Math.max(...list.map((x) => x.n)) + 1 : 1;
  const u = { id, n, threadId: t.id, name: `Terminal ${n}`, cwd: t.workspace, blocks: [{ k: 'sys', x: `Opened in ${t.workspace}` }], running: false, hist: [], hi: 0, size: 0 };
  list.push(u);
  S.cp.byId[id] = u;
  S.cp.sel[t.id] = `u:${id}`;
  drawTerms(true);
  return u;
}
// The phone pressed Start on a command: show that terminal in its chat like one of your own.
hive.on('push:termNew', ({ id, threadId, cwd, command }) => {
  if (!id || !threadId || S.cp.byId[id]) return;
  const list = (S.cp.ut[threadId] = S.cp.ut[threadId] || []);
  const n = list.length ? Math.max(...list.map((x) => x.n)) + 1 : 1;
  const u = { id, n, threadId, name: `Terminal ${n}`, cwd, blocks: [{ k: 'sys', x: 'Started from your phone' }, { k: 'in', x: command, cwd }], running: true, hist: [command], hi: 1, size: 0 };
  list.push(u);
  S.cp.byId[id] = u;
  if (S.thread && S.thread.id === threadId && S.view === 'chat') { cpRefreshTogs(); if (S.cp.open && S.cp.tab === 'term') drawTerms(); }
});
function closeTerm(id) {
  const u = S.cp.byId[id];
  if (!u) return;
  hive.call('term:close', id);
  delete S.cp.byId[id];
  for (const k of Object.keys(S.cp.ut)) S.cp.ut[k] = S.cp.ut[k].filter((x) => x.id !== id);
  drawTerms();
}

async function runLine(u, line) {
  if (u.running) return toast('Still running. Press Stop first.');
  if (line) { u.hist.push(line); if (u.hist.length > 100) u.hist.shift(); }
  u.hi = u.hist.length;
  if (/^(clear|cls)$/i.test(line)) { u.blocks = []; u.size = 0; return drawTerms(true); }
  u.blocks.push({ k: 'in', x: line, cwd: u.cwd });
  if (!line) return drawTerms(true);
  u.running = true;
  drawTerms(true);
  const r = await hive.call('term:run', { id: u.id, cwd: u.cwd, command: line, threadId: u.threadId || (S.thread && S.thread.id) }).catch((e) => ({ error: e.message }));
  if (r && r.error) { u.running = false; u.blocks.push({ k: 'sys', x: r.error, bad: true }); drawTerms(true); }
  else if (r && !r.running) { u.running = false; if (r.cwd) u.cwd = r.cwd; }
}

const cpVisible = (u) => S.view === 'chat' && S.cp.open && S.cp.tab === 'term' && S.thread && S.cp.sel[S.thread.id] === `u:${u.id}`;

hive.on('push:termOut', ({ id, data, err }) => {
  const u = S.cp.byId[id];
  if (!u) return;
  let b = u.blocks[u.blocks.length - 1];
  const fresh = !b || b.k !== 'out';
  if (fresh) { b = { k: 'out', parts: [] }; u.blocks.push(b); }
  const last = b.parts[b.parts.length - 1];
  if (last && last.err === !!err) last.x += data; else b.parts.push({ x: data, err: !!err });
  u.size += data.length;
  while (u.size > 400000 && u.blocks.length > 2) { const x = u.blocks.shift(); u.size -= x.k === 'out' ? x.parts.reduce((n, p) => n + p.x.length, 0) : 0; }
  if (!cpVisible(u)) return;
  const tm = $('#cpTerm');
  if (!tm) return;
  const near = tm.scrollHeight - tm.scrollTop - tm.clientHeight < 60;
  let pre = tm.lastElementChild;
  if (fresh || !pre || !pre.classList.contains('cl-out')) { tm.insertAdjacentHTML('beforeend', '<pre class="cl-out"></pre>'); pre = tm.lastElementChild; }
  pre.insertAdjacentHTML('beforeend', `<span${err ? ' class="e"' : ''}>${esc(noAnsi(data))}</span>`);
  if (near) tm.scrollTop = tm.scrollHeight;
});
hive.on('push:termExit', ({ id, code, cwd }) => {
  const u = S.cp.byId[id];
  if (!u) return;
  u.running = false;
  if (cwd) u.cwd = cwd;
  if (code) u.blocks.push({ k: 'sys', x: code === -1 ? 'Stopped' : `Exited with code ${code}`, bad: true });
  if (cpVisible(u)) {
    const tm = $('#cpTerm');
    if (code && tm) { tm.insertAdjacentHTML('beforeend', blockHtml(u.blocks[u.blocks.length - 1])); tm.scrollTop = tm.scrollHeight; }
    const row = $('#cpInRow');
    if (row) { const had = document.activeElement && document.activeElement.id === 'cpIn'; row.outerHTML = inRowHtml(u); const inp = $('#cpIn'); if (inp && had) inp.focus(); }
    $$('.cp-chip.on').forEach((c) => c.classList.remove('live'));
  }
  cpRefreshTogs();
});

// A message in this chat changed: keep the AI terminal live without rebuilding everything.
let cpTimer = 0;
function cpOnMsg(threadId) {
  if (!S.thread || S.thread.id !== threadId || S.view !== 'chat') return;
  cpRefreshTogs();
  if (!S.cp.open || S.cp.tab !== 'term' || cpTimer) return;
  cpTimer = setTimeout(() => {
    cpTimer = 0;
    const t = S.thread;
    if (!t || !S.cp.open || S.cp.tab !== 'term' || !$('#cpBody')) return;
    const sel = S.cp.sel[t.id] || '';
    if (sel.startsWith('u:')) return; // your own terminal is in use; the chips update next time
    const tm = $('#cpTerm');
    const keep = tm ? tm.scrollTop : 0;
    const near = !tm || tm.scrollHeight - tm.scrollTop - tm.clientHeight < 80;
    drawTerms();
    const tm2 = $('#cpTerm');
    if (tm2 && !near) tm2.scrollTop = keep;
  }, 250);
}
function cpRefreshTogs() {
  const b = $('[data-cptog="term"]');
  if (!b) return;
  const live = cpLive();
  const dot = b.querySelector('.cp-live');
  if (live && !dot) b.insertAdjacentHTML('beforeend', '<i class="cp-live"></i>');
  else if (!live && dot) dot.remove();
}

// ---------- GitHub for this chat's folder ----------
async function drawGit(force) {
  const t = S.thread;
  const body = $('#cpBody');
  if (!t || !body) return;
  const ws = t.workspace;
  const c = S.cp.git[ws];
  paintGit(ws);
  if (c && !force && Date.now() - c.t < 8000) return;
  if (c) c.loading = true;
  const info = await hive.call('git:info', ws).catch(() => null);
  let ch = null;
  if (info && info.repo) ch = await hive.call('gh:changes', { cwd: ws }).catch(() => null);
  S.cp.git[ws] = { t: Date.now(), info: info && !info.error ? info : { repo: false }, ch: ch && !ch.error ? ch : null };
  S.git[ws] = { t: Date.now(), info: S.cp.git[ws].info };
  if (S.thread && S.thread.workspace === ws) { paintGit(ws); if (typeof refreshCtx === 'function') refreshCtx(); }
}

function paintGit(ws) {
  const body = $('#cpBody');
  if (!body || S.cp.tab !== 'git') return;
  const msg = ($('#cpMsg') || {}).value || '';
  body.innerHTML = gitHtml(ws, S.cp.git[ws]);
  const m = $('#cpMsg');
  if (m && msg) m.value = msg;
}

function gitHtml(ws, c) {
  if (!c) return `<div class="cpg"><div class="cpg-card sk"><span class="sk" style="width:60%"></span><span class="sk" style="width:35%"></span></div><div class="cpg-card sk"><span class="sk" style="width:80%"></span><span class="sk" style="width:70%"></span><span class="sk" style="width:50%"></span></div></div>`;
  const g = c.info || {};
  const gh = S.github || {};
  if (!g.repo) {
    return `<div class="cp-empty"><div class="cp-orb">${icon('branch', 22)}</div><b>${g.noGit ? 'Git is not installed' : 'Not a Git project yet'}</b>
      <span>${g.noGit ? 'Install Git to commit and push from here.' : `${esc(wsName(ws))} has no Git history. Start one here, or clone a repository from GitHub.`}</span>
      ${g.noGit ? '' : `<div class="row"><button class="btn primary" data-cpg="init">${icon('branch', 14)}Start Git here</button><button class="btn" data-cpg="clone">${icon('github', 14)}${gh.signedIn ? 'Clone' : 'Connect GitHub'}</button></div>`}</div>`;
  }
  const ch = c.ch || { files: [], commits: [] };
  const files = ch.files || [];
  const sep = String(g.root || ws).includes('\\') ? '\\' : '/';
  const sync = !g.github && !ch.upstream ? '<span class="cpg-pill warn">Not on GitHub yet</span>'
    : !ch.upstream ? '<span class="cpg-pill warn">Branch not pushed yet</span>'
      : ch.ahead || ch.behind ? `${ch.ahead ? `<span class="cpg-pill up">${icon('up', 11)}${ch.ahead} to push</span>` : ''}${ch.behind ? `<span class="cpg-pill down">${icon('down', 11)}${ch.behind} to pull</span>` : ''}`
        : `<span class="cpg-pill ok">${icon('check', 11)}Up to date</span>`;
  const ST = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '??': 'New', U: 'Conflict', C: 'Copied' };
  return `<div class="cpg">
    <div class="cpg-card cpg-repo">
      <div class="cpg-top"><span class="cpg-ic">${icon(g.github ? 'github' : 'branch', 18)}</span><div class="cpg-name"><b title="${esc(g.root || ws)}">${esc(g.github || wsName(g.root || ws))}</b>
        <button class="cpg-br" data-cpg="branch" title="Switch branch">${icon('branch', 12)}${esc(g.branch || 'detached')}${icon('down', 11)}</button></div>
        <button class="icon-btn" data-cpg="refresh" title="Refresh">${icon('refresh', 14)}</button></div>
      <div class="cpg-sync">${sync}</div>
      <div class="cpg-acts">
        <button class="btn sm" data-cpg="pull" ${ch.upstream ? '' : 'disabled'}>${icon('down', 13)}Pull</button>
        ${ch.ahead && !files.length ? `<button class="btn sm primary" data-cpg="push">${icon('up', 13)}Push</button>` : ''}
        ${g.github ? `<button class="btn sm" data-cpg="open">${icon('external', 13)}Open on GitHub</button>` : ''}
        <button class="btn sm ghost" data-cpg="full" title="Pull requests, issues, releases and Actions">${icon('actions', 13)}More</button></div></div>
    <div class="cpg-card">
      <div class="cpg-h">${icon('commit', 13)}Changes<span class="c">${files.length || ''}</span></div>
      <div class="cpg-files">${files.length ? files.slice(0, 200).map((f) => `<button class="cpg-file" data-cpfile="${esc((g.root || ws) + sep + f.path.replace(/^"|"$/g, '').split(' -> ').pop().replace(/[\\/]/g, sep))}" title="${esc(ST[f.st] || f.st)}: ${esc(f.path)}"><span class="fs s-${esc(f.st.replace(/\?/g, 'N'))}">${esc(f.st === '??' ? 'N' : f.st[0])}</span><span class="fp">${esc(f.path)}</span></button>`).join('') : `<div class="cpg-none">${icon('check', 14)}Nothing to commit</div>`}</div>
      ${files.length ? `<div class="cpg-commit"><textarea id="cpMsg" rows="2" placeholder="What changed? (commit message)"></textarea>
        <button class="btn primary" data-cpg="commit">${icon('upload', 14)}Commit and push</button></div>` : ''}</div>
    ${ch.commits && ch.commits.length ? `<div class="cpg-card"><div class="cpg-h">${icon('clock', 13)}Recent commits</div>
      <div class="cpg-log">${ch.commits.slice(0, 6).map((x, i) => `<div class="cpg-c" style="--i:${i}"><i></i><span class="m">${esc(x.msg)}</span><span class="w">${esc(x.sha)} · ${esc(x.who)}</span></div>`).join('')}</div></div>` : ''}
  </div>`;
}

async function cpGitAct(btn, k) {
  const t = S.thread;
  const ws = t.workspace;
  const c = S.cp.git[ws] || {};
  const g = c.info || {};
  const busy = async (fn) => {
    btn.disabled = true; btn.classList.add('busy');
    try { await fn(); } catch {} finally { if (btn.isConnected) { btn.disabled = false; btn.classList.remove('busy'); } }
    drawGit(true);
  };
  if (k === 'refresh') { btn.classList.add('spinning'); return drawGit(true); }
  if (k === 'branch') return gitMenu(btn);
  if (k === 'clone') return (S.github || {}).signedIn ? cloneDialog() : go('settings');
  if (k === 'open') return call('shell:openExternal', `https://github.com/${g.github}/tree/${encodeURIComponent(g.branch || '')}`);
  if (k === 'full') {
    if (!S.gh.extra.includes(ws)) { S.gh.extra.push(ws); localStorage.setItem('ghExtra', JSON.stringify(S.gh.extra)); }
    S.gh.cwd = ws; localStorage.setItem('ghCwd', ws);
    return go('github');
  }
  if (k === 'init') return busy(async () => { await call('git:init', ws); toast('Git started in this folder.'); });
  if (k === 'pull') return busy(async () => { const r = await call('gh:pull', { cwd: ws }); toast(r.text || 'Pulled.'); });
  if (k === 'push') return busy(async () => { const r = await call('gh:commitPush', { cwd: ws, push: true }); toast(`Pushed ${r.branch}.`); });
  if (k === 'commit') {
    const m = $('#cpMsg');
    const msg = (m && m.value.trim()) || '';
    if (!msg) { if (m) { m.focus(); m.classList.remove('shake'); void m.offsetWidth; m.classList.add('shake'); } return toast('Write a commit message first.'); }
    return busy(async () => { const r = await call('gh:commitPush', { cwd: ws, message: msg, push: true }); if (m) m.value = ''; toast(`Committed and pushed to ${r.branch}.`); });
  }
}

// ---------- events ----------
function cpClick(e) {
  const x = e.target;
  if (x.closest('[data-cpclose]')) return cpToggle(S.cp.tab);
  const tb = x.closest('[data-cptab]');
  if (tb) { S.cp.tab = tb.dataset.cptab; localStorage.setItem('cpTab', S.cp.tab); return drawPanel(); }
  const del = x.closest('[data-cpdel]');
  if (del) { e.stopPropagation(); return closeTerm(del.dataset.cpdel); }
  if (x.closest('[data-cpnew]')) return newTerm();
  const sl = x.closest('[data-cpsel]');
  if (sl) { S.cp.sel[S.thread.id] = sl.dataset.cpsel; return drawTerms(true); }
  if (x.closest('[data-cpstop]')) { const u = cpCurrent(); if (u) hive.call('term:kill', u.id); return; }
  const f = x.closest('[data-cpfile]');
  if (f) return call('shell:openPath', f.dataset.cpfile);
  const g = x.closest('[data-cpg]');
  if (g) return cpGitAct(g, g.dataset.cpg);
  const tm = x.closest('#cpTerm');
  if (tm && !window.getSelection().toString()) { const inp = $('#cpIn'); if (inp) inp.focus(); }
}
function cpCurrent() {
  const sel = S.thread && S.cp.sel[S.thread.id];
  return sel && sel.startsWith('u:') ? S.cp.byId[sel.slice(2)] : null;
}
function cpKey(e) {
  if (e.target.id === 'cpMsg' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { const b = $('[data-cpg="commit"]'); if (b) b.click(); return; }
  if (e.target.id !== 'cpIn') return;
  const u = cpCurrent();
  if (!u) return;
  const inp = e.target;
  if (e.key === 'Enter') { e.preventDefault(); const v = inp.value; inp.value = ''; runLine(u, v.trim()); }
  else if (e.key === 'c' && e.ctrlKey && u.running && !inp.selectionEnd) { e.preventDefault(); hive.call('term:kill', u.id); }
  else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); u.blocks = []; u.size = 0; drawTerms(true); }
  else if (e.key === 'ArrowUp' && u.hist.length) { e.preventDefault(); u.hi = Math.max(0, u.hi - 1); inp.value = u.hist[u.hi] || ''; }
  else if (e.key === 'ArrowDown' && u.hist.length) { e.preventDefault(); u.hi = Math.min(u.hist.length, u.hi + 1); inp.value = u.hist[u.hi] || ''; }
}
