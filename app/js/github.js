/* global S, C, P, $, $$, esc, icon, call, fail, toast, hive, seg, segInd, wireSeg, ago, wsName, modal, closeModal, askBox, confirmBox, openMenu, go, md, debounce, drawBody, openPanel, gitRefresh, setDraft, setting */
// The project side of a chat: what changed in its folder (a live diff), and its GitHub.
// Everything here works on the open chat's folder, so each project keeps its own repo view.

const G = { tab: 'prs', data: {}, open: {}, at: {}, diff: null, info: null };
const projCwd = () => (S.thread && S.thread.workspace) || '';

// ---------- changes: a live diff ----------
function parsePatch(text) {
  const files = [];
  let f = null, h = null;
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      f = { path: m ? m[2] : line.slice(11), st: 'M', add: 0, del: 0, hunks: [], bin: false };
      files.push(f);
      h = null;
      continue;
    }
    if (!f) continue;
    if (!h) {
      if (line.startsWith('new file')) f.st = 'A';
      else if (line.startsWith('deleted file')) f.st = 'D';
      else if (line.startsWith('rename from')) f.st = 'R';
      else if (line.startsWith('Binary') || line === 'Binary or large file') f.bin = true;
    }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
      h = { a: m ? +m[1] : 0, b: m ? +m[2] : 0, ctx: m ? m[3] : '', lines: [] };
      f.hunks.push(h);
      continue;
    }
    if (!h) continue;
    const c = line[0];
    if (c === '+') { h.lines.push(['+', line.slice(1)]); f.add++; }
    else if (c === '-') { h.lines.push(['-', line.slice(1)]); f.del++; }
    else if (c === ' ' || line === '') h.lines.push([' ', line.slice(1)]);
  }
  return files;
}

function hunkHtml(hk) {
  let a = hk.a, b = hk.b;
  const rows = hk.lines.map(([k, t]) => {
    const l = k === '+' ? '' : a++;
    const r = k === '-' ? '' : b++;
    return `<tr class="${k === '+' ? 'ad' : k === '-' ? 'dl' : ''}"><td class="ln">${l}</td><td class="ln">${r}</td><td class="cd"><i>${k === ' ' ? '' : k}</i>${esc(t)}</td></tr>`;
  }).join('');
  return `<tr class="hk"><td colspan="3">@@ ${esc(hk.ctx || '')}</td></tr>${rows}`;
}
function fileHtml(f, i) {
  const open = G.open[f.path] != null ? G.open[f.path] : f.add + f.del <= 400;
  const name = f.path.split('/').pop();
  const dir = f.path.slice(0, f.path.length - name.length);
  const body = !open ? '' : f.bin ? '<div class="df-note">Binary or large file</div>' : `<div class="df-body"><table>${f.hunks.map(hunkHtml).join('')}</table></div>`;
  return `<div class="df ${open ? 'open' : ''}" data-df="${i}">
    <div class="df-h" data-dfh="${i}">${icon('right', 12, 'chev')}<span class="fst ${({ A: 'add', D: 'del', R: 'ren' })[f.st] || 'mod'}">${f.st}</span>
      <span class="df-p" title="${esc(f.path)}"><span class="faint">${esc(dir)}</span>${esc(name)}</span>
      <span class="df-n"><b class="ad">+${f.add}</b><b class="dl">−${f.del}</b></span>
      <span class="df-acts"><button class="icon-btn sm" data-dfopen="${esc(f.path)}" title="Open file">${icon('external', 13)}</button><button class="icon-btn sm" data-dfundo="${esc(f.path)}" title="Undo changes to this file">${icon('undo', 14)}</button></span></div>${body}</div>`;
}

async function drawChanges(b, quiet) {
  const cwd = projCwd();
  if (!quiet) b.innerHTML = '<div class="gh-skel" style="padding:14px"><i></i><i></i><i></i></div>';
  const info = await call('git:info', cwd).catch(() => ({ repo: false }));
  if (P.tab !== 'changes' || !$('#pBody')) return;
  G.info = info;
  if (!info.repo) {
    b.innerHTML = `<div class="pv-stage"><div class="pv-empty"><div class="e-ic">${icon('branch', 26)}</div><b>No git in this folder</b><span>Start git to see every change the AI makes, file by file, and undo any of it.</span>
      <button class="btn sm primary" id="dfInit">${icon('branch', 14)}Start git here</button></div></div>`;
    $('#dfInit').onclick = () => call('git:init', cwd).then(() => drawChanges(b)).catch(fail);
    return;
  }
  const [d, ch] = await Promise.all([call('gh:diff', { cwd }).catch((e) => ({ error: e.message })), call('gh:changes', { cwd }).catch(() => ({}))]);
  if (P.tab !== 'changes' || !$('#pBody')) return;
  if (d.error) { b.innerHTML = `<div class="m-err" style="margin:14px">${icon('warn', 15)}<div>${esc(d.error)}</div></div>`; return; }
  const files = parsePatch(d.patch);
  G.diff = files;
  const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0);
  const sync = ch.upstream ? [ch.ahead ? `${ch.ahead} to push` : '', ch.behind ? `${ch.behind} to pull` : ''].filter(Boolean).join(' · ') || 'in sync' : info.github ? 'no upstream' : 'local only';
  const keep = $('#dfList');
  const scroll = keep ? keep.scrollTop : 0;
  b.innerHTML = `<div class="df-wrap">
    <div class="df-top"><span class="pick" style="pointer-events:none">${icon('branch', 13)}<b>${esc(info.branch || 'detached')}</b></span>
      <span class="df-sum">${files.length ? `${files.length} file${files.length > 1 ? 's' : ''} <b class="ad">+${add}</b> <b class="dl">−${del}</b>` : 'No changes'}</span><span class="grow"></span>
      <span class="faint df-sync">${esc(sync)}</span>
      ${ch.behind ? `<button class="btn sm ghost" id="dfPull">${icon('download', 13)}Pull</button>` : ''}
      <button class="icon-btn sm" id="dfAll" title="${files.every((f) => G.open[f.path] === false) ? 'Expand all' : 'Collapse all'}">${icon('layers', 14)}</button>
      <button class="icon-btn sm" id="dfRe" title="Refresh">${icon('refresh', 14)}</button></div>
    <div class="df-list" id="dfList">${files.length ? files.map(fileHtml).join('') : `<div class="pv-empty" style="margin:40px auto">${icon('check', 22)}<b>Clean</b><span>Nothing changed since the last commit. Edits show up here live while the AI works.</span></div>`}
      ${d.truncated ? '<div class="df-note">Too many changes to show them all.</div>' : ''}</div>
    ${files.length ? `<div class="df-commit"><textarea class="input" id="dfMsg" rows="1" placeholder="Commit message"></textarea>
      <div class="df-cacts"><button class="btn sm ghost" id="dfReview" title="Ask this chat to review the changes">${icon('eye', 13)}Review</button><span class="grow"></span>
        ${info.github ? `<button class="btn sm ghost" id="dfCommit">Commit</button><button class="btn sm primary" id="dfPush">${icon('upload', 13)}Commit and push</button>` : `<button class="btn sm primary" id="dfCommit">${icon('commit', 13)}Commit</button>`}</div></div>` : ''}
  </div>`;
  $('#dfList').scrollTop = scroll;
  const again = () => drawChanges(b, true);
  $('#dfRe').onclick = () => drawChanges(b);
  $('#dfAll').onclick = () => { const close = !files.every((f) => G.open[f.path] === false); files.forEach((f) => { G.open[f.path] = !close; }); again(); };
  const pl = $('#dfPull');
  if (pl) pl.onclick = () => call('gh:pull', { cwd }).then((r) => { toast(r.text || 'Pulled.'); again(); }).catch(fail);
  $('#dfList').onclick = async (e) => {
    const t = e.target;
    const op = t.closest('[data-dfopen]');
    if (op) { e.stopPropagation(); const r = await call('file:preview', { path: op.dataset.dfopen, cwd }).catch(() => null); if (r && r.path && !r.missing) hive.openPath(r.path); else toast('That file is not there.', { err: true }); return; }
    const un = t.closest('[data-dfundo]');
    if (un) {
      e.stopPropagation();
      const f = un.dataset.dfundo;
      if (!(await confirmBox('Undo this file?', `${f} goes back to the last commit. New files are deleted.`, 'Undo', true))) return;
      return call('gh:revert', { cwd, path: f }).then(() => { toast('Undone.'); again(); gitRefresh(); }).catch(fail);
    }
    const h = t.closest('[data-dfh]');
    if (h) { const f = files[+h.dataset.dfh]; G.open[f.path] = !h.parentElement.classList.contains('open'); again(); }
  };
  const msg = $('#dfMsg');
  if (!msg) return;
  msg.oninput = () => { msg.style.height = 'auto'; msg.style.height = `${Math.min(msg.scrollHeight, 140)}px`; };
  const commit = (push) => async () => {
    const m = msg.value.trim();
    if (!m) { msg.focus(); return toast('Write a short commit message first.', { err: true }); }
    try { await call('gh:commitPush', { cwd, message: m, push: push && !!info.github }); toast(push && info.github ? 'Pushed.' : 'Committed.'); drawChanges(b); gitRefresh(); } catch (er) { fail(er); }
  };
  $('#dfCommit').onclick = commit(false);
  const dp = $('#dfPush');
  if (dp) dp.onclick = commit(true);
  $('#dfReview').onclick = () => setDraft('Review the uncommitted changes in this folder (run git diff). List real bugs and risky spots only, with file and line. Do not edit anything.');
}

// Called on every streamed update of the open chat: redraw the diff while files change.
const diffSoon = debounce(() => { const b = $('#pBody'); if (P.open && P.tab === 'changes' && b) drawChanges(b, true); }, 1200);
function projStep(msg) {
  if (!msg || msg.role !== 'assistant') return;
  const sig = `${(msg.steps || []).length}|${msg.status}`;
  if (G.at[msg.id] === sig) return;
  G.at[msg.id] = sig;
  diffSoon();
  if (msg.status !== 'running') gitRefresh();
}

// ---------- GitHub for this project ----------
async function drawGithubTab(b) {
  const g = S.github || {};
  const cwd = projCwd();
  if (!g.signedIn) {
    b.innerHTML = `<div class="pv-stage"><div class="pv-empty"><div class="e-ic">${icon('github', 26)}</div><b>${g.installed === false ? 'Install the GitHub CLI' : 'Sign in to GitHub'}</b>
      <span>${g.installed === false ? 'Drift uses the free GitHub CLI. Install it, then come back.' : 'Pull requests, issues, actions and releases for this project show up here.'}</span>
      ${g.installed === false ? `<button class="btn sm primary" id="ghGet">${icon('external', 13)}Get GitHub CLI</button>` : `<button class="btn sm primary" id="ghIn">${icon('github', 14)}Sign in</button>`}</div></div>`;
    const a = $('#ghGet'); if (a) a.onclick = () => hive.openUrl('https://cli.github.com');
    const c = $('#ghIn'); if (c) c.onclick = () => call('github:login').then(() => toast('Finish sign-in in the window that opened.')).catch(fail);
    return;
  }
  b.innerHTML = '<div class="gh-skel" style="padding:14px"><i></i><i></i><i></i></div>';
  const info = await call('git:info', cwd).catch(() => ({ repo: false }));
  if (P.tab !== 'github' || !$('#pBody')) return;
  if (!info.repo || !info.github) {
    b.innerHTML = `<div class="pv-stage"><div class="pv-empty"><div class="e-ic">${icon('github', 26)}</div><b>${info.repo ? 'Not on GitHub yet' : 'No git in this folder'}</b>
      <span>${info.repo ? 'Publish it as a private repo. You can make it public later on github.com.' : 'Start git first, then publish it.'}</span>
      <button class="btn sm primary" id="ghPub">${icon(info.repo ? 'upload' : 'branch', 13)}${info.repo ? 'Publish private repo' : 'Start git here'}</button></div></div>`;
    $('#ghPub').onclick = async () => {
      if (!info.repo) return call('git:init', cwd).then(() => drawGithubTab(b)).catch(fail);
      const n = await askBox('Publish to GitHub', 'Repo name', wsName(cwd), 'Publish');
      if (n) call('gh:publish', { cwd, name: n, isPrivate: true }).then((r) => { toast('Published.'); if (r.url) hive.openUrl(r.url); drawGithubTab(b); }).catch(fail);
    };
    return;
  }
  b.innerHTML = `<div class="gh-p">
    <div class="gh-ptop"><button class="link" id="ghOpen">${icon('github', 13)}${esc(info.github)}</button><span class="grow"></span><button class="icon-btn sm" id="ghRe" title="Refresh">${icon('refresh', 14)}</button></div>
    <div class="gh-ptabs">${seg([['prs', 'Pulls', 'pr'], ['issues', 'Issues', 'issue'], ['actions', 'Actions', 'actions'], ['releases', 'Releases', 'tag']], G.tab, 'sm')}</div>
    <div class="gh-pbody" id="ghBody"></div></div>`;
  $('#ghOpen').onclick = () => hive.openUrl(`https://github.com/${info.github}`);
  $('#ghRe').onclick = () => { G.data = {}; ghTab(info); };
  wireSeg($('.gh-ptabs', b), (v) => { G.tab = v; ghTab(info); });
  requestAnimationFrame(() => segInd(b));
  ghTab(info);
}

async function ghTab(info) {
  const body = $('#ghBody');
  if (!body) return;
  const cwd = projCwd();
  const tab = G.tab;
  const key = `${tab}|${cwd}`;
  if (!G.data[key]) body.innerHTML = '<div class="gh-skel"><i></i><i></i><i></i></div>';
  const fn = { prs: 'gh:prs', issues: 'gh:issues', actions: 'gh:workflows', releases: 'gh:releases' }[tab];
  try { G.data[key] = await call(fn, { cwd }); } catch (e) { if (G.tab === tab && $('#ghBody')) body.innerHTML = `<div class="m-err">${icon('warn', 15)}<div>${esc(e.message)}</div></div>`; return; }
  if (G.tab !== tab || !$('#ghBody')) return;
  const d = G.data[key];
  body.innerHTML = ({ prs: prsHtml, issues: issuesHtml, actions: actionsHtml, releases: releasesHtml })[tab](d);
  wireGh(tab, body, d, info);
}

function stBadge(s) {
  const k = String(s || '').toLowerCase();
  return `<span class="badge ${k === 'open' ? 'idle' : k === 'merged' ? 'merged' : k === 'draft' ? '' : 'error'}">${esc(k)}</span>`;
}
const none = (t) => `<div class="faint" style="padding:14px 4px">${t}</div>`;
function prsHtml(list) {
  return `<div class="gh-acts"><button class="btn sm primary" id="prNew">${icon('plus', 13)}New pull request</button></div><div class="list">${list.map((p) => `<div class="li"><div class="t"><b>${esc(p.title)}</b><span>#${p.n} · ${esc(p.head)} → ${esc(p.base)} · ${ago(p.t)}</span></div>${stBadge(p.state)}
    ${p.state === 'OPEN' ? `<button class="btn sm ghost" data-merge="${p.n}">Merge</button>` : ''}<button class="icon-btn sm" data-url="${esc(p.url)}">${icon('external', 13)}</button></div>`).join('') || none('No pull requests.')}</div>`;
}
function issuesHtml(list) {
  return `<div class="gh-acts"><button class="btn sm primary" id="isNew">${icon('plus', 13)}New issue</button></div><div class="list">${list.map((i) => `<div class="li"><div class="t"><b>${esc(i.title)}</b><span>#${i.n} ${i.labels.map((l) => `<span class="tag">${esc(l)}</span>`).join(' ')} ${ago(i.t)}${i.comments ? ` · ${i.comments} comments` : ''}</span></div>
    <button class="btn sm ghost" data-fix="${i.n}" title="Put this issue in the message box">Fix it</button><button class="icon-btn sm" data-url="${esc(i.url)}">${icon('external', 13)}</button></div>`).join('') || none('No open issues.')}</div>`;
}
function actionsHtml(d) {
  const dot = (r) => (r.status !== 'completed' ? '<span class="run-dot live"></span>' : r.result === 'success' ? `<span class="run-dot ok">${icon('check', 10)}</span>` : `<span class="run-dot bad">${icon('x', 10)}</span>`);
  const manual = (d.flows || []).filter((f) => f.manual);
  return `${manual.length ? `<div class="chips" style="margin-bottom:10px">${manual.map((f) => `<button class="chip" data-wf="${f.id}">${icon('play', 12)}${esc(f.name)}</button>`).join('')}</div>` : ''}
    <div class="list">${(d.runs || []).map((r) => `<div class="li">${dot(r)}<div class="t"><b>${esc(r.title)}</b><span>${esc(r.flow)} · ${esc(r.branch)} · ${ago(r.t)}</span></div>
    ${r.status !== 'completed' ? `<button class="btn sm ghost" data-act="cancel" data-run="${r.id}">Cancel</button>` : r.result !== 'success' ? `<button class="btn sm ghost" data-log="${r.id}">Log</button><button class="btn sm ghost" data-act="rerun" data-run="${r.id}">Re-run</button>` : ''}
    <button class="icon-btn sm" data-url="${esc(r.url)}">${icon('external', 13)}</button></div>`).join('') || none('No runs yet.')}</div>`;
}
function releasesHtml(d) {
  return `<div class="gh-acts"><button class="btn sm primary" id="relNew">${icon('tag', 13)}New release</button></div><div class="list">${(d.list || []).map((r) => `<div class="li">${icon('tag', 15)}<div class="t"><b>${esc(r.name)}</b><span>${esc(r.tag)} · ${ago(r.t)}</span></div>${r.latest ? '<span class="badge idle">latest</span>' : r.pre ? '<span class="badge">pre</span>' : r.draft ? '<span class="badge">draft</span>' : ''}</div>`).join('') || none('No releases yet.')}</div>`;
}

function wireGh(tab, body, d, info) {
  const cwd = projCwd();
  const again = () => { delete G.data[`${tab}|${cwd}`]; ghTab(info); };
  body.onclick = async (e) => {
    const t = e.target;
    const u = t.closest('[data-url]');
    if (u) return hive.openUrl(u.dataset.url);
    const mg = t.closest('[data-merge]');
    if (mg) { if (await confirmBox(`Merge #${mg.dataset.merge}?`, 'Squash and merge into the base branch.', 'Merge')) call('gh:prMerge', { cwd, n: +mg.dataset.merge, method: 'squash' }).then(() => { toast('Merged.'); again(); }).catch(fail); return; }
    const fx = t.closest('[data-fix]');
    if (fx) { const is = d.find((x) => x.n === +fx.dataset.fix); return setDraft(`Fix GitHub issue #${is.n}: ${is.title}\n\nRead it with \`gh issue view ${is.n}\`, fix it, and open a pull request.`); }
    const wf = t.closest('[data-wf]');
    if (wf) return call('gh:workflowRun', { cwd, id: wf.dataset.wf, ref: info.branch }).then(() => { toast('Started.'); setTimeout(again, 2500); }).catch(fail);
    const ac = t.closest('[data-act]');
    if (ac) return call('gh:runAct', { cwd, id: +ac.dataset.run, act: ac.dataset.act }).then(() => { toast('Done.'); setTimeout(again, 1500); }).catch(fail);
    const lg = t.closest('[data-log]');
    if (lg) { const r = await call('gh:runLog', { cwd, id: +lg.dataset.log }).catch(fail); if (r) modal(`<h2>Failed steps</h2><pre class="log">${esc(r.text || r.log || '')}</pre><div class="modal-acts"><button class="btn ghost" id="logAsk">Ask this chat to fix it</button><button class="btn primary" onclick="closeModal()">Close</button></div>`, { wide: true }); const la = $('#logAsk'); if (la) la.onclick = () => { closeModal(); setDraft(`This GitHub Actions run failed. Find the cause and fix it.\n\n\`\`\`\n${String(r.text || r.log || '').slice(-6000)}\n\`\`\``); }; }
  };
  const b = (id, fn) => { const el = $(id, body); if (el) el.onclick = fn; };
  b('#prNew', () => {
    const m = modal(`<h2>New pull request</h2><p class="sub">From ${esc(info.branch)}</p><div class="form" style="margin-top:12px"><label class="field"><span>Title</span><input class="input" id="prT"></label><label class="field"><span>Description</span><textarea class="input" id="prB" rows="5"></textarea></label></div>
      <div class="modal-acts"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn primary" id="prGo">Create</button></div>`);
    $('#prGo', m).onclick = () => call('gh:prCreate', { cwd, title: $('#prT', m).value, body: $('#prB', m).value }).then((r) => { closeModal(); toast('Pull request opened.'); if (r.url) hive.openUrl(r.url); again(); }).catch(fail);
  });
  b('#isNew', () => {
    const m = modal(`<h2>New issue</h2><div class="form" style="margin-top:12px"><label class="field"><span>Title</span><input class="input" id="isT"></label><label class="field"><span>Details</span><textarea class="input" id="isB" rows="5"></textarea></label></div>
      <div class="modal-acts"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn primary" id="isGo">Create</button></div>`);
    $('#isGo', m).onclick = () => call('gh:issueCreate', { cwd, title: $('#isT', m).value, body: $('#isB', m).value }).then(() => { closeModal(); toast('Issue created.'); again(); }).catch(fail);
  });
  b('#relNew', () => {
    const m = modal(`<h2>New release</h2><div class="form" style="margin-top:12px"><div class="form-row"><label class="field"><span>Tag</span><input class="input" id="rTag" placeholder="v1.0.0"></label><label class="field"><span>Title</span><input class="input" id="rName"></label></div>
      <label class="field"><span>Notes</span><textarea class="input" id="rNotes" rows="4" placeholder="Leave empty to write them from commits"></textarea></label></div>
      <div class="modal-acts"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn primary" id="rGo">Publish</button></div>`);
    $('#rGo', m).onclick = () => call('gh:releaseCreate', { cwd, tag: $('#rTag', m).value.trim(), title: $('#rName', m).value, notes: $('#rNotes', m).value, generate: !$('#rNotes', m).value.trim() }).then(() => { closeModal(); toast('Released.'); again(); }).catch(fail);
  });
}

// ---------- clone into a new project ----------
async function cloneDialog() {
  if (!(S.github || {}).signedIn) { toast('Sign in to GitHub first.', { err: true }); return go('settings:github'); }
  const m = modal(`<h2>Clone a repo</h2><p class="sub">Into ${esc(S.config.defaultWorkspace)}. A new chat opens in it.</p><div class="search-in" style="margin-top:12px">${icon('search', 15)}<input id="cloneQ" placeholder="Filter your repos or type owner/name"></div><div class="list" id="cloneList" style="max-height:340px;overflow:auto;margin-top:8px"><div class="faint">Loading…</div></div>`, { wide: true });
  const repos = await call('github:repos').catch((e) => { fail(e); return []; });
  const draw = () => {
    const q = $('#cloneQ', m).value.trim().toLowerCase();
    const l = repos.filter((r) => !q || r.name.toLowerCase().includes(q)).slice(0, 60);
    const typed = /^[\w.-]+\/[\w.-]+$/.test(q) && !l.some((r) => r.name.toLowerCase() === q);
    $('#cloneList', m).innerHTML = (typed ? `<button class="li" data-clone="${esc(q)}">${icon('download', 16)}<div class="t"><b>${esc(q)}</b><span>Clone this</span></div></button>` : '') + l.map((r) => `<button class="li" data-clone="${esc(r.name)}">${icon(r.private ? 'key' : 'github', 16)}<div class="t"><b>${esc(r.name)}</b><span>${esc(r.desc || '')}</span></div><small class="faint">${ago(r.updated)}</small></button>`).join('');
  };
  $('#cloneQ', m).oninput = draw;
  draw();
  $('#cloneList', m).onclick = async (e) => {
    const b = e.target.closest('[data-clone]');
    if (!b) return;
    b.disabled = true;
    b.querySelector('span').textContent = 'Cloning…';
    try {
      const r = await call('github:clone', { name: b.dataset.clone });
      closeModal();
      toast('Cloned.');
      const dir = r.path || r.dir;
      if (dir) { call('recent:add', dir).then((x) => { S.config.recent = x; }).catch(() => {}); C.ws = dir; go('home'); }
    } catch (er) { b.disabled = false; fail(er); }
  };
}

// ---------- project memory ----------
async function memoryBox(cwd) {
  cwd = cwd || projCwd() || C.ws || S.config.defaultWorkspace;
  const cur = await call('memory:get', { cwd }).catch(() => ({ text: '' }));
  const m = modal(`<h2>Project memory</h2><p class="sub">Notes for ${esc(wsName(cwd))}. Every account working in this folder reads them first. Kept in Drift, not in your repo.</p>
    <textarea class="input mono" id="memT" rows="10" style="margin-top:12px;font-size:12.5px" placeholder="- Use pnpm, not npm&#10;- The API lives in /server&#10;- Never touch the payments folder">${esc(cur.text || '')}</textarea>
    <p class="faint" style="margin-top:8px;font-size:12px">Tip: type <code>/remember</code> and a note in the message box to add one line.</p>
    <div class="modal-acts"><button class="btn ghost" onclick="closeModal()">Cancel</button><button class="btn primary" id="memGo">Save</button></div>`, { wide: true });
  $('#memGo', m).onclick = () => call('memory:set', { cwd, text: $('#memT', m).value }).then((r) => { closeModal(); toast(r.text ? 'Memory saved.' : 'Memory cleared.'); memChip(cwd); }).catch(fail);
}
// Keeps the Memory chip's count fresh.
async function memChip(cwd) {
  const el = $('#memCount');
  if (!el) return;
  const r = await call('memory:get', { cwd }).catch(() => ({ text: '' }));
  const n = String(r.text || '').split('\n').filter((l) => l.trim()).length;
  el.textContent = n ? String(n) : '';
  el.parentElement.classList.toggle('on', n > 0);
}
