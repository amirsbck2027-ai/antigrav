/* global hive, md, esc */
const S = {
  config: null, providers: [], agents: [], threads: [], terminal: [], platform: '',
  view: 'dash', threadId: null, thread: null, pick: null, termFilter: null, brainTab: 'overview', brainFile: 'project.md',
};
const $ = (sel, el = document) => el.querySelector(sel);
const main = () => $('#main');
const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));
const ago = (t) => {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};
const clock = (t) => new Date(t).toTimeString().slice(0, 8);
const agentById = (id) => S.agents.find((a) => a.id === id);
const provLabel = (id) => (S.providers.find((p) => p.id === id) || {}).label || id;

function toast(text, bad) {
  const el = $('#toast');
  el.textContent = text;
  el.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.className = 'toast'), 3200);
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

// ---------------- chrome ----------------
function renderTitle() {
  const w = S.agents.filter((a) => a.state === 'working').length;
  const l = S.agents.filter((a) => a.state === 'limited').length;
  $('#titleStatus').innerHTML = `
    <span class="pill"><span class="dot working" style="${w ? '' : 'animation:none;box-shadow:none;background:var(--faint)'}"></span>${w} working</span>
    <span class="pill"><span class="dot idle"></span>${S.agents.length - w - l} ready</span>
    ${l ? `<span class="pill"><span class="dot limited"></span>${l} limited</span>` : ''}
    ${w ? '<button class="btn small danger" id="stopAll">Stop all</button>' : ''}`;
  const sa = $('#stopAll');
  if (sa) sa.onclick = () => call('agent:stopAll');
}

function renderNav() {
  for (const b of document.querySelectorAll('#nav button')) b.classList.toggle('on', S.view === b.dataset.view);
  $('#threads').innerHTML = S.threads.map((t) => `
    <button class="thread-item ${S.view === 'chat' && S.threadId === t.id ? 'on' : ''}" data-id="${t.id}">
      ${t.running ? '<span class="spinner"></span>' : '<span class="ico">#</span>'}
      <span class="t">${esc(t.title)}</span><span class="x" data-del="${t.id}" title="Delete">✕</span>
    </button>`).join('') || '<div class="sub" style="padding:6px 12px">No chats yet.</div>';
}

document.querySelector('#nav').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) go(b.dataset.view);
});
$('#threads').addEventListener('click', async (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    e.stopPropagation();
    if (!confirm('Delete this chat? The brain keeps what was learned.')) return;
    await call('thread:delete', del.dataset.del);
    if (S.threadId === del.dataset.del) go('dash');
    return;
  }
  const b = e.target.closest('.thread-item');
  if (b) openThread(b.dataset.id);
});
$('#newChat').onclick = () => newChat();

async function newChat(agentId) {
  const t = await call('thread:new', { agentId });
  await openThread(t.id);
}

function go(view) {
  S.view = view;
  if (view !== 'chat') S.threadId = null;
  render();
}

function render() {
  main().onclick = null;
  main().onchange = null;
  renderNav();
  renderTitle();
  ({ dash: renderDash, chat: renderChat, terminal: renderTerminal, brain: renderBrain, accounts: renderAccounts }[S.view] || renderDash)();
}

// ---------------- Mission Control ----------------
function usageBars(u) {
  const row = (label, w) => {
    const has = w.pct != null;
    return `<div class="bar-row"><span>${label}</span>
      <div class="bar ${has ? (w.pct > 80 ? 'hot' : '') : 'none'}"><i style="width:${has ? w.pct : 0}%"></i></div>
      <span class="mono">${fmtTok(w.tokens)}${has ? ' / ' + fmtTok(w.max) : ''}</span></div>`;
  };
  let off = '';
  const lim = u.limit;
  if (lim) {
    const resets = lim.resetsAt ? ` · resets ${new Date((lim.resetsAt > 1e12 ? lim.resetsAt : lim.resetsAt * 1000)).toLocaleString()}` : '';
    const util = lim.utilization != null ? ` · ${Math.round(lim.utilization * (lim.utilization <= 1 ? 100 : 1))}% used` : '';
    const kind = lim.rateLimitType ? ` (${String(lim.rateLimitType).replace(/_/g, ' ')})` : '';
    if (lim.status === 'rejected') off = `<div class="official">Plan limit hit${kind}${resets}${lim.message ? '<br>' + esc(lim.message) : ''}</div>`;
    else if (lim.status) off = `<div class="official ${lim.status === 'allowed' ? 'ok' : ''}">Plan: ${esc(String(lim.status).replace(/_/g, ' '))}${kind}${util}${resets}</div>`;
  }
  const cost = u.d7.cost ? ` · $${u.d7.cost.toFixed(2)} 7d` : '';
  return `${row('5 hours', u.h5)}${row('7 days', u.d7)}
    <div class="sub" style="font-size:11px">${u.h5.runs} runs in 5h${cost}</div>${off}`;
}

function renderDash() {
  const totals = S.agents.reduce((a, x) => (a.tok += x.usage.h5.tokens, a), { tok: 0 });
  const working = S.agents.filter((a) => a.state === 'working').length;
  const limited = S.agents.filter((a) => a.state === 'limited').length;
  if (!S.agents.length) {
    main().innerHTML = `<div class="page"><div class="empty">
      <h2>No AI accounts yet</h2>
      <p>Add your Claude Code, Codex and Gemini accounts. Add as many of each as you own.</p>
      <button class="btn primary" id="goAcc">Add first account</button></div></div>`;
    $('#goAcc').onclick = () => { go('accounts'); editAgent(); };
    return;
  }
  const feed = S.terminal.filter((e) => e.type !== 'log' && e.type !== 'output').slice(-80).reverse();
  main().innerHTML = `<div class="page">
    <div class="page-head"><h1>Mission Control</h1><span class="sub">Every agent, live.</span><span class="grow"></span>
      <button class="btn primary" id="dashNew">＋ New chat</button></div>
    <div class="tiles">
      <div class="card tile"><div class="n">${S.agents.length}</div><div class="l">Accounts</div></div>
      <div class="card tile"><div class="n" style="color:var(--accent)">${working}</div><div class="l">Working now</div></div>
      <div class="card tile"><div class="n" style="color:${limited ? 'var(--warn)' : 'inherit'}">${limited}</div><div class="l">At plan limit</div></div>
      <div class="card tile"><div class="n">${fmtTok(totals.tok)}</div><div class="l">Tokens, last 5 hours</div></div>
    </div>
    <div class="dash">
      <div class="agents">${S.agents.map((a) => `
        <div class="card agent ${a.state}" style="--c:${a.color}">
          <div class="agent-top"><span class="dot" style="background:${a.color}"></span><span class="agent-name">${esc(a.name)}</span>
            <span class="chip ${a.provider}">${esc(provLabel(a.provider))}</span>
            <span class="state"><span class="dot ${a.state}"></span>${a.state}${a.state === 'working' && a.startedAt ? ' · ' + ago(a.startedAt) : ''}</span></div>
          ${a.accountLabel ? `<div class="sub" style="margin-top:-6px">${esc(a.accountLabel)}</div>` : ''}
          <div class="task">${a.state === 'working' ? esc(a.task) : '<span class="sub">Idle — ready for work</span>'}</div>
          <div class="lastline">${esc(a.lastLine || '—')}</div>
          ${a.touched.length && a.state === 'working' ? `<div class="sub mono" style="font-size:11px">files: ${esc(a.touched.slice(-3).join(', '))}</div>` : ''}
          ${usageBars(a.usage)}
          <div class="agent-actions">
            ${a.threadId ? `<button class="btn small" data-open="${a.threadId}">Open chat</button>` : `<button class="btn small" data-chat="${a.id}">Chat</button>`}
            ${a.state === 'working' ? `<button class="btn small danger" data-stop="${a.id}">Stop</button>` : ''}
            <button class="btn small" data-usage="${a.id}" title="Open the official CLI to see real plan limits">Official usage</button>
            ${a.state === 'limited' ? `<button class="btn small" data-clear="${a.id}">Clear limit</button>` : ''}
          </div>
        </div>`).join('')}
      </div>
      <div class="card feed"><h3>Live activity</h3>${feed.map((e) => `
        <div class="feed-item"><time>${clock(e.t)}</time><span class="who" style="color:${e.color}">${esc(e.agentName)}</span>
          <span class="what">${e.type === 'command' ? '$ ' : ''}${esc(e.text.slice(0, 160))}</span></div>`).join('') || '<div class="sub" style="padding:0 16px">Nothing yet.</div>'}
      </div>
    </div></div>`;
  $('#dashNew').onclick = () => newChat();
  main().onclick = async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.open) openThread(t.dataset.open);
    if (t.dataset.chat) newChat(t.dataset.chat);
    if (t.dataset.stop) call('agent:stop', t.dataset.stop);
    if (t.dataset.clear) call('agent:clearLimit', t.dataset.clear);
    if (t.dataset.usage) consoleResult(await call('agent:usageConsole', t.dataset.usage));
  };
}

function consoleResult(r) {
  if (r && r.manual) modal(`<h2>Run this in a terminal</h2><p class="sub">Copy and run it to use this account's own login.</p>
    <pre class="mono" style="white-space:pre-wrap;background:#0c0f15;padding:10px;border-radius:8px;user-select:all">${esc(r.manual)}</pre>
    <div class="modal-actions"><button class="btn" id="mOk">OK</button></div>`, (m) => { $('#mOk', m).onclick = closeModal; });
}

// ---------------- Chat ----------------
async function openThread(id) {
  S.view = 'chat';
  S.threadId = id;
  S.thread = await call('thread:get', id);
  if (!S.thread) return go('dash');
  S.pick = S.thread.agentId && agentById(S.thread.agentId) ? S.thread.agentId : (S.agents.find((a) => a.state !== 'working') || S.agents[0] || {}).id;
  render();
}

function stepHtml(s) {
  const out = s.output != null ? `<pre>${esc(s.output || '(no output)')}</pre>` : '';
  if (s.type === 'command') {
    return `<details class="step ${s.isError ? 'err' : ''}"><summary><span class="k">${s.output == null ? '<span class="spinner"></span>' : '$'}</span><span class="v">${esc(s.command)}</span></summary>${out}</details>`;
  }
  return `<details class="step ${s.isError ? 'err' : ''}"><summary><span class="k">${esc(s.name)}</span><span class="v">${esc(s.detail || '')}</span></summary>${out}</details>`;
}

function msgHtml(m) {
  if (m.role === 'user') {
    return `<div class="msg-user" data-mid="${m.id}"><div class="to">→ ${esc(m.toName || '')}</div>${esc(m.text)}</div>`;
  }
  const running = m.status === 'running';
  const tok = m.usage && (m.usage.input || m.usage.output) ? ` · ${fmtTok(m.usage.input + m.usage.output)} tok` : '';
  const meta = running ? '<span class="spinner"></span> working' : `${m.ms ? Math.round(m.ms / 1000) + 's' : ''}${tok}`;
  return `<div class="msg-ai" data-mid="${m.id}">
    ${m.handover ? `<div class="handover">↪ handed over from ${esc(m.handover)} — brain + chat passed along</div>` : ''}
    <div class="msg-ai-head"><span class="dot" style="background:${m.color}"></span><b>${esc(m.agentName)}</b>
      <span class="chip ${m.provider}">${esc(provLabel(m.provider))}</span>${m.model ? `<span class="sub mono">${esc(m.model)}</span>` : ''}
      <span class="meta">${meta}</span></div>
    ${m.thinking ? `<details class="step"><summary><span class="k">thinking</span><span class="v">${esc(m.thinking.slice(0, 120))}</span></summary><pre>${esc(m.thinking)}</pre></details>` : ''}
    ${m.steps.length ? `<div class="steps">${m.steps.map(stepHtml).join('')}</div>` : ''}
    ${m.text ? `<div class="body">${md(m.text)}</div>` : running && !m.steps.length ? '<div class="sub">Reading the brain and starting…</div>' : ''}
    ${m.brain && m.brain.length ? `<div class="brain-chips">${m.brain.map((b) => `<span class="brain-chip">✦ ${esc(b.kind.toLowerCase())}: ${esc(b.text.slice(0, 90))}</span>`).join('')}</div>` : ''}
    ${m.error ? `<div class="err-box">${esc(m.error)}</div>` : ''}
  </div>`;
}

function agentPicker() {
  return S.agents.map((a) => `<button class="agent-opt ${S.pick === a.id ? 'on' : ''}" style="--c:${a.color}" data-pick="${a.id}" title="${esc(provLabel(a.provider))}${a.accountLabel ? ' · ' + esc(a.accountLabel) : ''}">
    <span class="dot ${a.state === 'working' ? 'working' : ''}" style="background:${a.color}"></span>${esc(a.name)}${a.state === 'limited' ? ' ⚠' : ''}</button>`).join('');
}

function renderChat() {
  const t = S.thread;
  if (!t) return;
  const nearBottom = (() => { const m = $('.msgs'); return !m || m.scrollHeight - m.scrollTop - m.clientHeight < 120; })();
  const draft = $('#draft') ? $('#draft').value : '';
  main().innerHTML = `
    <div class="chat-head"><span class="chat-title" id="ctitle" title="Double-click to rename">${esc(t.title)}</span>
      <span class="chip mono ws" id="cws" title="Working folder for agents in this chat. Click to change.">📁 ${esc(t.workspace)}</span>
      <span class="grow"></span><span class="sub">${t.messages.filter((m) => m.role === 'assistant').length} replies</span></div>
    <div class="msgs"><div class="msgs-inner" id="msgList">${t.messages.map(msgHtml).join('') ||
      `<div class="empty"><h2>What should the hive build?</h2><p>Pick an agent below. Switch agent any time — the next one gets the chat and the shared brain.</p></div>`}</div></div>
    <div class="composer-wrap"><div class="composer">
      <textarea id="draft" placeholder="${S.agents.length ? 'Ask anything. @ the brain is automatic.' : 'Add an account first (Accounts tab).'}"></textarea>
      <div class="composer-bar"><div class="agent-pick" id="pick">${agentPicker()}</div>
        <button class="btn primary" id="sendBtn">Send ↵</button></div>
    </div><div class="hint">Enter to send · Shift+Enter new line · Each agent reads the shared brain before it starts and writes back after.</div></div>`;
  const d = $('#draft');
  d.value = draft;
  d.focus();
  autoGrow(d);
  d.oninput = () => autoGrow(d);
  d.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg(); } };
  $('#sendBtn').onclick = sendMsg;
  $('#pick').onclick = (e) => { const b = e.target.closest('[data-pick]'); if (b) { S.pick = b.dataset.pick; $('#pick').innerHTML = agentPicker(); } };
  $('#ctitle').ondblclick = async () => {
    const title = prompt('Rename chat', t.title);
    if (title) { await call('thread:update', { id: t.id, patch: { title } }); t.title = title; renderChat(); }
  };
  $('#cws').onclick = async () => {
    const p = await call('dialog:pickFolder', 'Working folder for this chat');
    if (p) { await call('thread:update', { id: t.id, patch: { workspace: p } }); t.workspace = p; renderChat(); }
  };
  if (nearBottom) scrollBottom();
}

function autoGrow(el) { el.style.height = 'auto'; el.style.height = Math.min(260, el.scrollHeight) + 'px'; }
function scrollBottom() { const m = $('.msgs'); if (m) m.scrollTop = m.scrollHeight; }

async function sendMsg() {
  const d = $('#draft');
  const text = d.value.trim();
  if (!text) return;
  if (!S.pick) return toast('Pick an agent first.', true);
  const a = agentById(S.pick);
  if (a && a.state === 'working') return toast(`${a.name} is busy. Pick another agent or wait.`, true);
  d.value = '';
  try {
    await call('chat:send', { threadId: S.threadId, agentId: S.pick, text });
    S.thread = await call('thread:get', S.threadId);
    renderChat();
    scrollBottom();
  } catch { d.value = text; }
}

function patchMsg(threadId, msg) {
  if (S.view !== 'chat' || S.threadId !== threadId || !S.thread) return;
  const i = S.thread.messages.findIndex((m) => m.id === msg.id);
  if (i < 0) return;
  S.thread.messages[i] = msg;
  const el = document.querySelector(`[data-mid="${msg.id}"]`);
  if (!el) return;
  const m = $('.msgs');
  const near = m.scrollHeight - m.scrollTop - m.clientHeight < 140;
  const open = [...el.querySelectorAll('details')].map((x) => x.open);
  el.outerHTML = msgHtml(msg);
  const nel = document.querySelector(`[data-mid="${msg.id}"]`);
  [...nel.querySelectorAll('details')].forEach((x, k) => { if (open[k]) x.open = true; });
  if (near) scrollBottom();
}

// ---------------- Terminal ----------------
function termLine(e) {
  return `<div class="term-line ${e.type}"><time>${clock(e.t)}</time><span class="who" style="color:${e.color}">${esc(e.agentName)}</span><pre>${esc(e.text)}</pre></div>`;
}

function renderTerminal() {
  const lines = S.terminal.filter((e) => !S.termFilter || e.agentId === S.termFilter);
  main().innerHTML = `
    <div class="term-bar"><b>Shared terminal</b><span class="sub">Every command any agent runs shows here.</span><span class="grow"></span>
      <button class="agent-opt ${!S.termFilter ? 'on' : ''}" data-f="">All</button>
      ${S.agents.map((a) => `<button class="agent-opt ${S.termFilter === a.id ? 'on' : ''}" style="--c:${a.color}" data-f="${a.id}"><span class="dot" style="background:${a.color}"></span>${esc(a.name)}</button>`).join('')}
    </div>
    <div class="term" id="term">${lines.map(termLine).join('') || '<div class="sub">No commands yet.</div>'}</div>`;
  $('.term-bar').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { S.termFilter = b.dataset.f || null; renderTerminal(); } };
  const t = $('#term');
  t.scrollTop = t.scrollHeight;
}

function pushTerm(e) {
  S.terminal.push(e);
  if (S.terminal.length > 800) S.terminal.shift();
  if (S.view === 'terminal' && (!S.termFilter || S.termFilter === e.agentId)) {
    const t = $('#term');
    if (!t) return;
    const near = t.scrollHeight - t.scrollTop - t.clientHeight < 80;
    if (t.firstElementChild && t.firstElementChild.classList.contains('sub')) t.innerHTML = '';
    t.insertAdjacentHTML('beforeend', termLine(e));
    if (near) t.scrollTop = t.scrollHeight;
  }
  if (S.view === 'dash' && e.type !== 'log' && e.type !== 'output') scheduleDash();
}

// ---------------- Brain ----------------
async function renderBrain() {
  const b = await call('brain:summary');
  if (S.view !== 'brain') return;
  const tabs = ['overview', 'edit', 'activity'];
  let body = '';
  if (S.brainTab === 'overview') {
    body = `<div class="brain-grid">
      <div class="card brain-box"><h3>Tasks <span class="grow"></span></h3>
        <div style="display:flex;gap:6px;margin-bottom:10px"><input id="newTask" class="grow" placeholder="Add a task for any agent…"><button class="btn" id="addTask">Add</button></div>
        <div class="brain-list">${b.tasks.map((l) => {
          const done = /^- \[x\]/.test(l);
          const id = (/\bT\d+\b/.exec(l) || [''])[0];
          return `<div class="li task-li ${done ? 'done' : ''}"><input type="checkbox" ${done ? 'checked disabled' : ''} data-task="${id}">${md(l.replace(/^- \[[ x]\]\s*/, '')).replace(/^<p>|<\/p>$/g, '')}</div>`;
        }).join('') || '<div class="sub">No tasks.</div>'}</div></div>
      <div class="card brain-box"><h3>Decisions</h3><div class="brain-list">${b.decisions.slice().reverse().map((l) => `<div class="li">${md(l.slice(2)).replace(/^<p>|<\/p>$/g, '')}</div>`).join('') || '<div class="sub">No decisions yet. Agents add them with BRAIN:DECISION.</div>'}</div></div>
      <div class="card brain-box"><h3>Notes between agents</h3><div class="brain-list">${b.notes.slice().reverse().map((l) => `<div class="li">${md(l.slice(2)).replace(/^<p>|<\/p>$/g, '')}</div>`).join('') || '<div class="sub">No notes yet.</div>'}</div></div>
      <div class="card brain-box"><h3>How it works</h3><div class="sub" style="font-size:12.5px">
        Before every turn, the agent gets: project facts, decisions, open tasks, notes, what other agents are doing right now, and recent activity.<br><br>
        After the turn, any <code>BRAIN:DECISION</code>, <code>BRAIN:TASK</code>, <code>BRAIN:DONE</code>, <code>BRAIN:NOTE</code>, <code>BRAIN:FACT</code> lines in its answer are saved here.<br><br>
        It is plain markdown. Open the folder in Obsidian to browse links and graph.</div></div>
    </div>`;
  } else if (S.brainTab === 'edit') {
    const files = ['project.md', 'decisions.md', 'tasks.md', 'notes.md', 'README.md'];
    const f = await call('brain:read', S.brainFile);
    body = `<div style="display:flex;gap:8px;margin-bottom:10px;align-items:center">
        <select id="bfile">${files.map((x) => `<option ${x === S.brainFile ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <span class="sub">Every agent reads project.md before each turn. Put goals, stack, rules here.</span><span class="grow"></span>
        <button class="btn primary" id="bsave">Save</button></div>
      <textarea class="editor" id="btext"></textarea>`;
    setTimeout(() => { const t = $('#btext'); if (t) t.value = f.text; }, 0);
  } else {
    body = `<div class="card" style="padding:6px 0">${b.activity.slice().reverse().map((l) => `<div class="feed-item"><span class="what">${md(l).replace(/^<p>|<\/p>$/g, '')}</span></div>`).join('') || '<div class="sub" style="padding:10px 16px">No activity yet.</div>'}</div>`;
  }
  main().innerHTML = `<div class="page">
    <div class="page-head"><h1>Brain</h1><span class="chip mono" title="${esc(b.dir)}">${esc(b.dir)}</span><span class="grow"></span>
      <button class="btn" id="bopen">Open folder</button><button class="btn" id="bmove">Use Obsidian vault…</button></div>
    <div class="tabs">${tabs.map((x) => `<button class="tab ${S.brainTab === x ? 'on' : ''}" data-tab="${x}">${{ overview: 'Overview', edit: 'Edit files', activity: 'Activity log' }[x]}</button>`).join('')}</div>
    ${body}</div>`;
  $('.tabs').onclick = (e) => { const x = e.target.closest('[data-tab]'); if (x) { S.brainTab = x.dataset.tab; renderBrain(); } };
  $('#bopen').onclick = () => call('brain:openFolder');
  $('#bmove').onclick = async () => { const r = await call('brain:chooseFolder'); if (r && r.dir) toast('Brain moved to ' + r.dir); };
  const add = $('#addTask');
  if (add) {
    const doAdd = async () => { const v = $('#newTask').value.trim(); if (v) { await call('brain:addTask', v); renderBrain(); } };
    add.onclick = doAdd;
    $('#newTask').onkeydown = (e) => { if (e.key === 'Enter') doAdd(); };
    main().onchange = async (e) => { if (e.target.dataset.task) { await call('brain:toggleTask', e.target.dataset.task); renderBrain(); } };
  }
  const bs = $('#bsave');
  if (bs) {
    $('#bfile').onchange = (e) => { S.brainFile = e.target.value; renderBrain(); };
    bs.onclick = async () => { await call('brain:write', { name: S.brainFile, text: $('#btext').value }); toast('Saved. Every agent sees it next turn.'); };
  }
}

// ---------------- Accounts ----------------
function renderAccounts() {
  main().innerHTML = `<div class="page">
    <div class="page-head"><h1>Accounts</h1><span class="sub">One row per subscription login. Add many of the same kind.</span><span class="grow"></span>
      <button class="btn primary" id="addAgent">＋ Add account</button></div>
    <div class="note" style="margin-bottom:14px">
      <b>How it works:</b> Hivemind drives the official CLIs (<code>claude</code>, <code>codex</code>, <code>gemini</code>) that come with your plans.
      Each account gets its own private login folder, so two Claude accounts never mix. Click <b>Sign in</b> once per account.
      Your Google AI plan (the one Antigravity uses) works through <b>Gemini CLI</b> with the same Google login.
    </div>
    <div class="acc-list">${S.agents.map((a) => `
      <div class="card acc"><span class="dot ${a.state}" style="background:${a.color}"></span>
        <div class="info"><div><b>${esc(a.name)}</b> <span class="chip ${a.provider}">${esc(provLabel(a.provider))}</span></div>
          <div class="sub">${esc(a.accountLabel || 'no label')} · ${a.state}</div></div>
        <button class="btn small" data-check="${a.id}">Test</button>
        ${a.provider !== 'custom' ? `<button class="btn small" data-login="${a.id}">Sign in</button>` : ''}
        <button class="btn small" data-edit="${a.id}">Edit</button>
        <button class="btn small danger" data-del="${a.id}">Remove</button>
      </div>`).join('') || '<div class="empty">No accounts yet.</div>'}
    </div>
    <div class="card" style="margin-top:20px;padding:14px 16px">
      <b>Default working folder</b><div class="sub" style="margin:4px 0 8px">New chats start here. Change per chat from the chat header.</div>
      <span class="chip mono">${esc(S.config.defaultWorkspace)}</span> <button class="btn small" id="setWs">Change</button>
    </div></div>`;
  $('#addAgent').onclick = () => editAgent();
  $('#setWs').onclick = async () => {
    const p = await call('dialog:pickFolder', 'Default working folder');
    if (p) { S.config = await call('config:set', { defaultWorkspace: p }); renderAccounts(); }
  };
  main().onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.edit) editAgent(S.config.agents.find((x) => x.id === b.dataset.edit));
    if (b.dataset.del && confirm('Remove this account from Hivemind? (Its login folder stays on disk.)')) {
      await call('agent:delete', b.dataset.del);
      S.config.agents = S.config.agents.filter((x) => x.id !== b.dataset.del);
    }
    if (b.dataset.login) {
      const a = S.config.agents.find((x) => x.id === b.dataset.login);
      const p = S.providers.find((x) => x.id === a.provider);
      const r = await call('agent:login', a.id);
      if (r.manual) consoleResult(r); else toast(p.loginHint);
    }
    if (b.dataset.check) {
      b.textContent = '…';
      const r = await call('agent:check', b.dataset.check);
      b.textContent = 'Test';
      toast(r.ok ? `OK: ${r.text}` : r.text, !r.ok);
    }
  };
}

function editAgent(a) {
  const isNew = !a;
  a = a || { provider: 'claude', approval: 'auto_edit', limits: {} };
  const count = (p) => S.config.agents.filter((x) => x.provider === p).length;
  modal(`<h2>${isNew ? 'Add account' : 'Edit ' + esc(a.name)}</h2>
    <div class="form">
      <label>Type<select id="f_provider">${S.providers.map((p) => `<option value="${p.id}" ${p.id === a.provider ? 'selected' : ''}>${p.label}</option>`).join('')}</select></label>
      <label>Name<input id="f_name" value="${esc(a.name || '')}" placeholder="e.g. Claude #1"></label>
      <label>Account label<input id="f_label" value="${esc(a.accountLabel || '')}" placeholder="e.g. work Max plan"></label>
      <label>Model (optional)<input id="f_model" value="${esc(a.model || '')}" placeholder="CLI default"></label>
      <label>Permissions<select id="f_approval">
        <option value="safe" ${a.approval === 'safe' ? 'selected' : ''}>Read only — can look, cannot change</option>
        <option value="auto_edit" ${a.approval === 'auto_edit' ? 'selected' : ''}>Auto edit — edits files in the working folder</option>
        <option value="full" ${a.approval === 'full' ? 'selected' : ''}>Full auto — any command, no sandbox (careful)</option></select></label>
      <label>CLI path (optional)<input id="f_cli" value="${esc(a.cliPath || '')}" placeholder="on PATH by default"></label>
      <label>Token budget per 5 hours (optional)<input id="f_l5" type="number" min="0" value="${(a.limits || {}).tokens5h || ''}" placeholder="for the % bar"></label>
      <label>Token budget per week (optional)<input id="f_lw" type="number" min="0" value="${(a.limits || {}).tokensWeek || ''}" placeholder="for the % bar"></label>
      <label class="full" id="f_extra_wrap">Extra args (custom CLI)<input id="f_extra" value="${esc(a.extraArgs || '')}" placeholder="args; prompt is sent on stdin"></label>
      <label class="check full"><input type="checkbox" id="f_default" ${a.useDefaultLogin ? 'checked' : ''}> Use this PC's normal login for this CLI (pick for one account per type, if you already signed in)</label>
      <label class="check full" id="f_plain_wrap"><input type="checkbox" id="f_plain" ${a.plainOutput ? 'checked' : ''}> Plain text output (turn on only if your Gemini CLI is old and fails with JSON)</label>
    </div>
    <div class="note" style="margin-top:14px" id="f_note"></div>
    <div class="modal-actions"><button class="btn" id="f_cancel">Cancel</button><button class="btn primary" id="f_save">${isNew ? 'Add' : 'Save'}</button></div>`, (m) => {
    const sync = () => {
      const p = $('#f_provider', m).value;
      $('#f_extra_wrap', m).style.display = p === 'custom' ? '' : 'none';
      $('#f_plain_wrap', m).style.display = p === 'gemini' ? '' : 'none';
      if (isNew && !$('#f_name', m).dataset.touched) $('#f_name', m).value = `${provLabel(p).split(' ')[0]} #${count(p) + 1}`;
      $('#f_note', m).innerHTML = {
        claude: 'Needs <b>Claude Code</b>: <code>npm i -g @anthropic-ai/claude-code</code>. Works with Pro / Max plans. After adding, click <b>Sign in</b> and type <code>/login</code>.',
        codex: 'Needs <b>Codex CLI</b>: <code>npm i -g @openai/codex</code>. Works with ChatGPT Plus / Pro plans. After adding, click <b>Sign in</b>.',
        gemini: 'Needs <b>Gemini CLI</b>: <code>npm i -g @google/gemini-cli</code>. Sign in with the Google account that has your AI Pro / Ultra plan (same plan as Antigravity).',
        custom: 'Any command line tool that reads a prompt on stdin and prints an answer.',
      }[p];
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
        model: $('#f_model', m).value, approval: $('#f_approval', m).value, cliPath: $('#f_cli', m).value,
        extraArgs: $('#f_extra', m).value, useDefaultLogin: $('#f_default', m).checked, plainOutput: $('#f_plain', m).checked,
        limits: { tokens5h: $('#f_l5', m).value, tokensWeek: $('#f_lw', m).value },
      });
      const i = S.config.agents.findIndex((x) => x.id === saved.id);
      if (i >= 0) S.config.agents[i] = saved; else S.config.agents.push(saved);
      closeModal();
      toast(isNew ? `Added ${saved.name}. Now click Sign in.` : 'Saved.');
      render();
    };
  });
}

// ---------------- live updates ----------------
let dashTimer = null;
function scheduleDash() {
  if (dashTimer) return;
  dashTimer = setTimeout(() => { dashTimer = null; if (S.view === 'dash') renderDash(); }, 400);
}

hive.on('push:agents', (agents) => {
  S.agents = agents;
  renderTitle();
  if (S.view === 'dash') scheduleDash();
  if (S.view === 'chat' && $('#pick')) $('#pick').innerHTML = agentPicker();
  if (S.view === 'accounts') renderAccounts();
});
hive.on('push:msg', ({ threadId, msg }) => patchMsg(threadId, msg));
hive.on('push:threads', (threads) => {
  S.threads = threads;
  renderNav();
  // A reply finished: pull the final copy of the thread.
  if (S.view === 'chat' && S.threadId) {
    call('thread:get', S.threadId).then((t) => {
      if (!t || S.threadId !== t.id) return;
      const changed = !S.thread || t.messages.length !== S.thread.messages.length;
      S.thread = t;
      if (changed) renderChat();
    });
  }
});
hive.on('push:terminal', pushTerm);
hive.on('push:brain', () => { if (S.view === 'brain' && S.brainTab !== 'edit') renderBrain(); });

(async function boot() {
  const st = await call('state:get');
  Object.assign(S, st);
  render();
})();
