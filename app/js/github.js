/* global S, $, $$, esc, icon, call, fail, toast, hive, seg, segInd, wireSeg, setTitle, ago, wsName, modal, closeModal, askBox, confirmBox, openMenu, go */
// GitHub: pick a project folder, then changes, pull requests, issues, releases and actions.

const G = { cwd: localStorage.getItem('ghCwd') || '', tab: 'changes', info: null, data: {} };

async function renderGithub() {
  const g = S.github || {};
  setTitle('<b>GitHub</b>', `<button class="icon-btn" id="ghReload" title="Refresh">${icon('refresh', 17)}</button>`);
  $('#ghReload').onclick = () => { G.data = {}; renderGithub(); };
  const main = $('#main');
  if (!g.signedIn) {
    main.innerHTML = `<div class="page"><div class="empty"><div class="e-ic">${icon('github', 28)}</div><h3>${g.installed === false ? 'Install the GitHub CLI' : 'Sign in to GitHub'}</h3>
      <p>${g.installed === false ? 'Drift uses the free GitHub CLI. Install it from cli.github.com, then come back.' : 'One sign-in lets Drift and your AI accounts push code, open pull requests and run actions.'}</p>
      ${g.installed === false ? `<button class="btn primary" id="ghGet">${icon('external', 14)}Get GitHub CLI</button>` : `<button class="btn primary" id="ghIn">${icon('github', 15)}Sign in with GitHub</button>`}</div></div>`;
    const a = $('#ghGet'); if (a) a.onclick = () => hive.openUrl('https://cli.github.com');
    const b = $('#ghIn'); if (b) b.onclick = () => call('github:login').then(() => toast('Finish sign-in in the window that opened.')).catch(fail);
    return;
  }
  if (!G.cwd) G.cwd = (S.config && S.config.defaultWorkspace) || '';
  main.innerHTML = `<div class="page gh">
    <div class="gh-top">
      <button class="pick" id="ghFolder">${icon('folder', 15)}<b>${esc(wsName(G.cwd))}</b>${icon('down', 12, 'chev')}</button>
      <span id="ghRepo" class="faint"></span><span class="grow"></span>
      <button class="btn sm ghost" id="ghClone">${icon('download', 14)}Clone</button>
    </div>
    <div id="ghTabs"></div>
    <div id="ghBody" class="gh-body"><div class="faint">Loading…</div></div></div>`;
  $('#ghFolder').onclick = folderMenu;
  $('#ghClone').onclick = cloneDialog;
  const info = (G.info = await call('git:info', G.cwd).catch(() => ({ repo: false })));
  if (S.view !== 'github') return;
  if (!info.repo) {
    $('#ghRepo').textContent = 'Not a git folder';
    $('#ghBody').innerHTML = `<div class="empty"><div class="e-ic">${icon('branch', 26)}</div><h3>No git here yet</h3><p>Start git in this folder, then publish it to GitHub in one click.</p>
      <div style="display:flex;gap:8px"><button class="btn primary" id="ghInit">${icon('branch', 14)}Start git</button><button class="btn ghost" id="ghPick">${icon('folder', 14)}Other folder</button></div></div>`;
    $('#ghInit').onclick = () => call('git:init', G.cwd).then(() => renderGithub()).catch(fail);
    $('#ghPick').onclick = folderMenu;
    return;
  }
  $('#ghRepo').innerHTML = `${icon('branch', 13)} ${esc(info.branch)}${info.github ? ` · <button class="link" id="ghOpen">${esc(info.github)}</button>` : ' · <span class="warn">not on GitHub</span>'}`;
  const op = $('#ghOpen'); if (op) op.onclick = () => hive.openUrl(`https://github.com/${info.github}`);
  const tabs = [['changes', 'Changes', 'commit']];
  if (info.github) tabs.push(['prs', 'Pull requests', 'pr'], ['issues', 'Issues', 'issue'], ['actions', 'Actions', 'actions'], ['releases', 'Releases', 'tag']);
  if (!tabs.some((t) => t[0] === G.tab)) G.tab = 'changes';
  $('#ghTabs').innerHTML = seg(tabs, G.tab, 'tabs');
  wireSeg($('#ghTabs'), (v) => { G.tab = v; drawTab(); });
  requestAnimationFrame(() => segInd($('#ghTabs')));
  drawTab();
}

function folderMenu(e) {
  const btn = $('#ghFolder');
  call('gh:folders').then((list) => {
    openMenu(btn, [
      { head: 'Project folder' },
      ...list.map((p) => ({ label: wsName(p), sub: p, icon: 'folder', on: p === G.cwd, fn: () => setCwd(p) })),
      'sep',
      { label: 'Choose folder…', icon: 'plus', fn: async () => { const p = await hive.pickFolder('Project folder'); if (p) setCwd(p); } },
    ]);
  }).catch(fail);
}
function setCwd(p) { G.cwd = p; G.data = {}; localStorage.setItem('ghCwd', p); renderGithub(); }

async function cloneDialog() {
  const m = modal(`<h2>Clone a repo</h2><p class="sub">Into ${esc(S.config.defaultWorkspace)}</p><div class="search-in" style="margin-top:12px">${icon('search', 15)}<input id="cloneQ" placeholder="Filter your repos or type owner/name"></div><div class="list" id="cloneList" style="max-height:340px;overflow:auto;margin-top:8px"><div class="faint">Loading…</div></div>`, { wide: true });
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
    try { const r = await call('github:clone', { name: b.dataset.clone }); closeModal(); toast('Cloned.'); setCwd(r.path || r.dir || G.cwd); } catch (er) { b.disabled = false; fail(er); }
  };
}

async function drawTab() {
  const body = $('#ghBody');
  const tab = G.tab;
  const key = `${tab}|${G.cwd}`;
  if (!G.data[key]) body.innerHTML = '<div class="gh-skel"><i></i><i></i><i></i></div>';
  const fn = { changes: 'gh:changes', prs: 'gh:prs', issues: 'gh:issues', actions: 'gh:workflows', releases: 'gh:releases' }[tab];
  try {
    G.data[key] = await call(fn, { cwd: G.cwd });
  } catch (e) {
    if (G.tab === tab) body.innerHTML = `<div class="m-err">${icon('warn', 15)}<div>${esc(e.message)}</div></div>`;
    return;
  }
  if (G.tab !== tab || S.view !== 'github') return;
  const d = G.data[key];
  body.innerHTML = ({ changes: changesHtml, prs: prsHtml, issues: issuesHtml, actions: actionsHtml, releases: releasesHtml })[tab](d);
  wireTab(tab, body, d);
}

const ST = { M: 'mod', A: 'add', D: 'del', R: 'ren', '??': 'new', U: 'mod' };
function changesHtml(d) {
  const info = G.info;
  const files = d.files || [];
  const sync = d.upstream ? `${d.ahead ? `${d.ahead} to push` : ''}${d.ahead && d.behind ? ' · ' : ''}${d.behind ? `${d.behind} to pull` : ''}` || 'In sync' : 'No upstream';
  return `<div class="gh-grid"><div class="card">
      <div class="card-head row"><h3>${files.length ? `${files.length} changed file${files.length > 1 ? 's' : ''}` : 'No changes'}</h3><span class="faint">${esc(sync)}</span></div>
      ${files.length ? `<div class="files">${files.slice(0, 200).map((f) => `<div class="file"><span class="fst ${ST[f.st.trim()] || 'mod'}">${esc(f.st.trim() === '??' ? 'N' : f.st.trim()[0])}</span><code title="${esc(f.path)}">${esc(f.path)}</code></div>`).join('')}</div>
      <div class="commit-box"><textarea class="input" id="cMsg" rows="2" placeholder="What changed?"></textarea>
        <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn sm ghost" id="cOnly">Commit only</button><button class="btn sm primary" id="cPush">${icon('upload', 13)}${info.github ? 'Commit and push' : 'Commit'}</button></div></div>` : `<div class="faint" style="padding:0 16px 16px">Everything is committed.</div>`}
    </div>
    <div class="card"><div class="card-head row"><h3>Recent commits</h3>${d.behind ? `<button class="btn sm" id="ghPull">${icon('download', 13)}Pull</button>` : ''}${!info.github ? `<button class="btn sm primary" id="ghPub">${icon('upload', 13)}Publish</button>` : ''}</div>
      <div class="list">${(d.commits || []).slice(0, 12).map((c) => `<div class="li"><code class="sha">${esc(String(c.sha || '').slice(0, 7))}</code><div class="t"><b>${esc(c.msg)}</b><span>${esc(c.who || '')} · ${ago(c.t)}</span></div></div>`).join('') || '<div class="faint" style="padding:0 16px 16px">No commits yet.</div>'}</div></div></div>`;
}
function stBadge(s) {
  const k = String(s || '').toLowerCase();
  return `<span class="badge ${k === 'open' ? 'idle' : k === 'merged' ? 'merged' : k === 'draft' ? '' : 'error'}">${esc(k)}</span>`;
}
function prsHtml(list) {
  return `<div class="set-acts"><button class="btn sm primary" id="prNew">${icon('plus', 13)}New pull request</button></div><div class="card"><div class="list">${list.map((p) => `<div class="li"><span class="faint">#${p.n}</span><div class="t"><b>${esc(p.title)}</b><span>${esc(p.head)} → ${esc(p.base)} · ${esc(p.by || '')} · ${ago(p.t)}</span></div>${stBadge(p.state)}
    ${p.state === 'OPEN' ? `<button class="btn sm ghost" data-merge="${p.n}">Merge</button>` : ''}<button class="icon-btn sm" data-url="${esc(p.url)}">${icon('external', 14)}</button></div>`).join('') || '<div class="faint" style="padding:16px">No pull requests.</div>'}</div></div>`;
}
function issuesHtml(list) {
  return `<div class="set-acts"><button class="btn sm primary" id="isNew">${icon('plus', 13)}New issue</button></div><div class="card"><div class="list">${list.map((i) => `<div class="li"><span class="faint">#${i.n}</span><div class="t"><b>${esc(i.title)}</b><span>${i.labels.map((l) => `<span class="tag">${esc(l)}</span>`).join(' ')} ${esc(i.by || '')} · ${ago(i.t)}${i.comments ? ` · ${i.comments} comments` : ''}</span></div>
    <button class="btn sm ghost" data-fix="${i.n}" title="Start a chat to fix this">${icon('spark', 13)}Fix with AI</button><button class="icon-btn sm" data-url="${esc(i.url)}">${icon('external', 14)}</button></div>`).join('') || '<div class="faint" style="padding:16px">No open issues.</div>'}</div></div>`;
}
function actionsHtml(d) {
  const icn = (r) => (r.status !== 'completed' ? '<span class="run-dot live"></span>' : r.result === 'success' ? `<span class="run-dot ok">${icon('check', 10)}</span>` : `<span class="run-dot bad">${icon('x', 10)}</span>`);
  return `<div class="chips" style="margin-bottom:12px">${(d.flows || []).filter((f) => f.manual).map((f) => `<button class="chip" data-wf="${f.id}">${icon('play', 12)}${esc(f.name)}</button>`).join('')}</div>
    <div class="card"><div class="list">${(d.runs || []).map((r) => `<div class="li">${icn(r)}<div class="t"><b>${esc(r.title)}</b><span>${esc(r.flow)} · ${esc(r.branch)} · ${ago(r.t)}</span></div>
    ${r.status !== 'completed' ? `<button class="btn sm ghost" data-act="cancel" data-run="${r.id}">Cancel</button>` : r.result !== 'success' ? `<button class="btn sm ghost" data-act="rerun" data-run="${r.id}">Re-run</button><button class="btn sm ghost" data-log="${r.id}">Log</button>` : ''}
    <button class="icon-btn sm" data-url="${esc(r.url)}">${icon('external', 14)}</button></div>`).join('') || '<div class="faint" style="padding:16px">No runs yet.</div>'}</div></div>`;
}
function releasesHtml(d) {
  return `<div class="set-acts"><button class="btn sm primary" id="relNew">${icon('tag', 13)}New release</button></div><div class="card"><div class="list">${(d.list || []).map((r) => `<div class="li">${icon('tag', 16)}<div class="t"><b>${esc(r.name)}</b><span>${esc(r.tag)} · ${ago(r.t)}</span></div>${r.latest ? '<span class="badge idle">latest</span>' : r.pre ? '<span class="badge">pre</span>' : r.draft ? '<span class="badge">draft</span>' : ''}</div>`).join('') || '<div class="faint" style="padding:16px">No releases yet.</div>'}</div></div>`;
}

function wireTab(tab, body, d) {
  const cwd = G.cwd;
  const again = () => { delete G.data[`${tab}|${cwd}`]; drawTab(); };
  body.onclick = async (e) => {
    const t = e.target;
    const u = t.closest('[data-url]');
    if (u) return hive.openUrl(u.dataset.url);
    const mg = t.closest('[data-merge]');
    if (mg) { if (await confirmBox(`Merge #${mg.dataset.merge}?`, 'Squash and merge into the base branch.', 'Merge')) call('gh:prMerge', { cwd, n: +mg.dataset.merge, method: 'squash' }).then(() => { toast('Merged.'); again(); }).catch(fail); return; }
    const fx = t.closest('[data-fix]');
    if (fx) {
      const is = d.find((x) => x.n === +fx.dataset.fix);
      go('home');
      setTimeout(() => { const dr = $('#draft'); if (dr) { C.ws = cwd; dr.value = `Fix GitHub issue #${is.n}: ${is.title}\n\nRead it with \`gh issue view ${is.n}\`, fix it, and open a pull request.`; dr.dispatchEvent(new Event('input')); dr.focus(); } }, 60);
      return;
    }
    const wf = t.closest('[data-wf]');
    if (wf) return call('gh:workflowRun', { cwd, id: wf.dataset.wf, ref: G.info.branch }).then(() => { toast('Started.'); setTimeout(again, 2500); }).catch(fail);
    const ac = t.closest('[data-act]');
    if (ac) return call('gh:runAct', { cwd, id: +ac.dataset.run, act: ac.dataset.act }).then(() => { toast('Done.'); setTimeout(again, 1500); }).catch(fail);
    const lg = t.closest('[data-log]');
    if (lg) { const r = await call('gh:runLog', { cwd, id: +lg.dataset.log }).catch(fail); if (r) modal(`<h2>Failed steps</h2><pre class="log">${esc(r.text || r.log || '')}</pre><div class="modal-acts"><button class="btn primary" onclick="closeModal()">Close</button></div>`, { wide: true }); }
  };
  const b = (id, fn) => { const el = $(id, body); if (el) el.onclick = fn; };
  const commit = (push) => async () => {
    const msg = $('#cMsg').value.trim();
    if (!msg) return toast('Write a short message first.', { err: true });
    try { await call('gh:commitPush', { cwd, message: msg, push: push && !!G.info.github }); toast(push ? 'Pushed.' : 'Committed.'); again(); } catch (er) { fail(er); }
  };
  b('#cPush', commit(true));
  b('#cOnly', commit(false));
  b('#ghPull', () => call('gh:pull', { cwd }).then((r) => { toast(r.text || 'Pulled.'); again(); }).catch(fail));
  b('#ghPub', async () => { const n = await askBox('Publish to GitHub', 'Repo name', wsName(cwd), 'Publish private'); if (n) call('gh:publish', { cwd, name: n, isPrivate: true }).then((r) => { toast('Published.'); if (r.url) hive.openUrl(r.url); renderGithub(); }).catch(fail); });
  b('#prNew', () => {
    const m = modal(`<h2>New pull request</h2><p class="sub">From ${esc(G.info.branch)}</p><div class="form" style="margin-top:12px"><label class="field"><span>Title</span><input class="input" id="prT"></label><label class="field"><span>Description</span><textarea class="input" id="prB" rows="5"></textarea></label></div>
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
