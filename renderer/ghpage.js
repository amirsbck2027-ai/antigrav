/* global S, $, $$, main, esc, icon, call, hive, toast, modal, closeModal, setTop, wireTop, searchBtn, enterIfNew, moveTabInd, ago, githubConnect, ghAction, githubStatusText, cloneDialog, openThread, setWorkspace, autoGrow, syncSend, askBox, confirmBox, REDUCED, wsName, openMenu, MOD */
// GitHub page: commit and push, pull requests, issues, releases and Actions for one working folder.
// Everything runs through git and the GitHub CLI on this computer with the user's own sign-in.

S.gh = { extra: (() => { try { return JSON.parse(localStorage.getItem('ghExtra') || '[]'); } catch { return []; } })(), cwd: localStorage.getItem('ghCwd') || '', tab: localStorage.getItem('ghTab') || 'changes', info: null, data: {}, busy: {}, timer: null, folders: [] };
const GH_TABS = [['changes', 'Changes', 'commit'], ['prs', 'Pull requests', 'pr'], ['issues', 'Issues', 'issue'], ['releases', 'Releases', 'tag'], ['actions', 'Actions', 'actions']];
const ghArgs = (x) => ({ cwd: S.gh.cwd, ...(x || {}) });

function ghCwd() {
  if (!S.gh.cwd || !S.gh.folders.includes(S.gh.cwd)) S.gh.cwd = (S.thread && S.thread.workspace) || S.gh.folders[0] || (S.config && S.config.defaultWorkspace) || '';
  return S.gh.cwd;
}

async function renderGithub() {
  setTop(`<span class="grow"></span>${searchBtn()}`, true);
  wireTop();
  if (!S.github) S.github = await hive.call('github:status').catch(() => null);
  const found = (await hive.call('gh:folders').catch(() => [])) || [];
  S.gh.folders = [...new Set([...S.gh.extra, ...(Array.isArray(found) ? found : [])])];
  if (S.view !== 'github') return;
  const cwd = ghCwd();
  const g = S.github || {};
  const info = cwd ? await hive.call('git:info', cwd).catch(() => null) : null;
  if (S.view !== 'github') return;
  S.gh.info = info && !info.error ? info : { repo: false };
  const gi = S.gh.info;
  const head = `<div class="page-head gh-head"><div><h1>GitHub</h1><p>Commit, push, pull requests, releases and Actions. Straight from here, with your own sign-in.</p></div><span class="grow"></span>
      ${g.signedIn ? `<span class="gh-who">${icon('github', 15)}@${esc(g.login)}</span>` : ''}
      <button class="btn ghost" id="ghFolder" title="${esc(cwd)}">${icon('folder', 14)}${esc(wsName(cwd))}${icon('down', 13)}</button>
      <button class="icon-btn" id="ghReload" title="Refresh">${icon('refresh', 15)}</button></div>`;
  let body = '';
  if (g.installed === false || !g.signedIn) {
    body = `<div class="gh-hero"><span class="gh-hero-ic">${icon('github', 34)}</span><h2>${g.installed === false ? 'Install the GitHub CLI' : 'Connect GitHub'}</h2>
      <p>${g.installed === false ? 'Hivemind talks to GitHub through the official GitHub CLI, so your sign-in stays in its own secure store.' : 'Sign in once. Then push, open pull requests, publish releases and run Actions from this page. Agents can do it too.'}</p>
      <button class="btn primary lg" data-gh="connect">${icon('login', 15)}${g.installed === false ? 'How to install' : 'Connect GitHub'}</button></div>`;
  } else if (!gi.repo) {
    body = `<div class="gh-hero"><span class="gh-hero-ic">${icon('branch', 30)}</span><h2>${esc(wsName(cwd))} is not a git repository</h2>
      <p>Start git here and publish it as a new GitHub repository, or clone one you already have.</p>
      <div class="gh-hero-acts"><button class="btn primary lg" data-ghx="publish">${icon('upload', 15)}Publish to GitHub</button><button class="btn lg" data-ghx="clone">${icon('download', 15)}Clone a repository</button></div></div>`;
  } else if (!gi.github) {
    body = `<div class="gh-hero"><span class="gh-hero-ic">${icon('upload', 30)}</span><h2>Not on GitHub yet</h2>
      <p>${esc(wsName(cwd))} has git on branch <b>${esc(gi.branch)}</b> but no GitHub remote. Publish makes a new repository on your account and pushes.</p>
      <div class="gh-hero-acts"><button class="btn primary lg" data-ghx="publish">${icon('upload', 15)}Publish to GitHub</button></div></div>`;
  } else {
    body = `<div class="gh-repo">
        <span class="gh-repo-ic">${icon('github', 20)}</span>
        <div class="gh-repo-t"><button class="gh-repo-n" data-ghx="openRepo">${esc(gi.github)}</button>
          <div class="gh-repo-s"><span class="gh-br">${icon('branch', 12)}${esc(gi.branch)}</span><span id="ghSync"></span><span class="faint">${esc(gi.root)}</span></div></div>
        <span class="grow"></span>
        <button class="btn ghost sm" data-ghx="pull">${icon('download', 13)}Pull</button>
        <button class="btn sm" data-ghx="push">${icon('upload', 13)}Push</button>
        <button class="btn sm" data-ghx="openRepo">${icon('external', 13)}Open</button></div>
      <div class="tabs gh-tabs">${GH_TABS.map(([k, l, ic]) => `<button class="tab ${S.gh.tab === k ? 'on' : ''}" data-ghtab="${k}">${icon(ic, 14)}${l}<span class="tab-n" id="ghn-${k}"></span></button>`).join('')}<span class="tab-ind" id="tabInd"></span></div>
      <div id="ghBody" class="gh-body"></div>`;
  }
  main().innerHTML = `<div class="page github"><div class="page-in">${head}${body}</div></div>`;
  enterIfNew('github');
  moveTabInd();
  main().onclick = ghClick;
  main().oninput = (e) => { if (e.target.id === 'ghMsg') { autoGrow(e.target); ghSyncCommit(); } };
  if (gi.repo && gi.github) ghTab(S.gh.tab, true);
}

function ghSyncCommit() {
  const b = $('#ghCommit');
  const m = $('#ghMsg');
  const n = (S.gh.data.changes || {}).files ? S.gh.data.changes.files.length : 0;
  if (b && m) b.disabled = !!n && !m.value.trim();
}

const GH_LOAD = { changes: 'gh:changes', prs: 'gh:prs', issues: 'gh:issues', releases: 'gh:releases', actions: 'gh:workflows' };
async function ghTab(tab, first) {
  S.gh.tab = tab;
  localStorage.setItem('ghTab', tab);
  $$('.gh-tabs .tab').forEach((x) => x.classList.toggle('on', x.dataset.ghtab === tab));
  moveTabInd();
  const el = $('#ghBody');
  if (!el) return;
  if (!S.gh.data[tab]) el.innerHTML = '<div class="gh-load"><span class="mini-spin"></span>Reading GitHub…</div>';
  else ghDraw(tab, true);
  if (first) for (const k of Object.keys(GH_LOAD)) if (k !== tab) ghLoad(k, true);
  await ghLoad(tab);
}
async function ghLoad(tab, quiet) {
  const cwd = S.gh.cwd;
  const r = await hive.call(GH_LOAD[tab], ghArgs()).catch((e) => ({ error: e.message }));
  if (S.view !== 'github' || S.gh.cwd !== cwd) return;
  S.gh.data[tab] = r;
  if (tab === 'changes') ghSyncBadge(r);
  const n = $(`#ghn-${tab}`);
  if (n && r && !r.error) {
    const c = tab === 'changes' ? r.files.length : tab === 'prs' ? r.filter((p) => p.state === 'OPEN' || p.state === 'DRAFT').length : tab === 'issues' ? r.length : tab === 'actions' ? r.runs.filter((x) => x.status !== 'completed').length : 0;
    n.textContent = c ? String(c) : '';
    n.classList.toggle('live', tab === 'actions' && c > 0);
  }
  if (S.gh.tab === tab) ghDraw(tab, !S.gh.drawn || S.gh.drawn !== tab);
  // Keep running Actions fresh.
  clearTimeout(S.gh.timer);
  const live = S.gh.data.actions && !S.gh.data.actions.error && S.gh.data.actions.runs.some((x) => x.status !== 'completed');
  if (live) S.gh.timer = setTimeout(() => { if (S.view === 'github') ghLoad('actions', S.gh.tab !== 'actions'); }, 8000);
}
function ghSyncBadge(r) {
  const el = $('#ghSync');
  if (!el || !r || r.error) return;
  el.innerHTML = !r.upstream ? '<span class="gh-ab warn">not pushed yet</span>'
    : `${r.ahead ? `<span class="gh-ab up" title="Commits to push">${icon('up', 11)}${r.ahead}</span>` : ''}${r.behind ? `<span class="gh-ab down" title="Commits to pull">${icon('down', 11)}${r.behind}</span>` : ''}${!r.ahead && !r.behind ? '<span class="gh-ab ok">up to date</span>' : ''}`;
}

const ST_LABEL = { M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', '??': 'New', U: 'Conflict', C: 'Copied' };
function ghState(state, result) {
  if (state !== 'completed') return `<span class="run-st live" title="${esc(state)}"><span class="mini-spin"></span></span>`;
  const k = result === 'success' ? 'ok' : result === 'failure' || result === 'timed_out' || result === 'startup_failure' ? 'bad' : 'off';
  return `<span class="run-st ${k}" title="${esc(result)}">${icon(k === 'ok' ? 'check' : k === 'bad' ? 'x' : 'stop', 12)}</span>`;
}
function ghErr(r) {
  return `<div class="gh-empty">${icon('alert', 18)}<div><b>GitHub did not answer.</b><span>${esc(r.error || 'Unknown error')}</span></div></div>`;
}
function ghEmpty(ic, title, sub, btn) {
  return `<div class="gh-empty">${icon(ic, 18)}<div><b>${title}</b><span>${sub}</span></div>${btn || ''}</div>`;
}

function ghDraw(tab, anim) {
  const el = $('#ghBody');
  const r = S.gh.data[tab];
  if (!el || !r) return;
  if (r.error) { el.innerHTML = ghErr(r); return; }
  const gi = S.gh.info || {};
  let h = '';
  if (tab === 'changes') {
    const files = r.files;
    h = `<div class="gh-split">
      <div class="gh-panel"><div class="gp-h">${icon('edit', 14)}Changed files<span class="c">${files.length}</span></div>
        <div class="gp-list">${files.map((f) => `<div class="gh-file"><span class="fs s-${esc(f.st.replace(/\?/g, 'N'))}" title="${esc(ST_LABEL[f.st] || f.st)}">${esc(f.st === '??' ? 'N' : f.st[0])}</span><span class="fp" title="${esc(f.path)}">${esc(f.path)}</span></div>`).join('') || `<div class="gp-none">${icon('check', 15)}Nothing to commit. Working tree clean.</div>`}</div></div>
      <div class="gh-panel commit"><div class="gp-h">${icon('commit', 14)}Commit and push<span class="c">to ${esc(gi.branch || '')}</span></div>
        <div class="gp-in">
          <textarea id="ghMsg" rows="3" placeholder="${files.length ? 'What changed? (commit message)' : 'Nothing to commit. Push sends existing commits.'}" ${files.length ? '' : 'disabled'}></textarea>
          <div class="gp-acts"><button class="btn ghost sm" data-ghx="aiCommit" title="An agent reads the diff, writes the message, commits and pushes">${icon('sparkle', 13)}Let an agent do it</button><span class="grow"></span>
            <button class="btn primary" id="ghCommit" data-ghx="commit" ${files.length ? 'disabled' : r.ahead || !r.upstream ? '' : 'disabled'}>${icon('upload', 14)}${files.length ? 'Commit and push' : 'Push'}</button></div>
        </div>
        <div class="gp-h sub">${icon('clock', 14)}Recent commits</div>
        <div class="gp-list">${r.commits.map((c) => `<div class="gh-commit"><code>${esc(c.sha)}</code><span class="cm">${esc(c.msg)}</span><span class="faint">${esc(c.who)} · ${ago(c.t)}</span></div>`).join('') || '<div class="gp-none">No commits yet.</div>'}</div></div></div>`;
  } else if (tab === 'prs') {
    h = `<div class="gh-bar"><span class="faint">Latest pull requests on ${esc(gi.github)}</span><span class="grow"></span>
      <button class="btn primary sm" data-ghx="newPr">${icon('pr', 13)}New pull request</button></div>
      <div class="gh-list">${r.map((p) => `<div class="gh-row"><span class="gr-ic st-${esc(p.state.toLowerCase())}">${icon('pr', 15)}</span>
        <div class="gr-t"><div class="n">${esc(p.title)} <span class="faint">#${p.n}</span></div><div class="s"><span class="gh-br">${esc(p.head)}</span>${icon('right', 10)}<span class="gh-br">${esc(p.base)}</span> · ${esc(p.by)} · ${ago(p.t)}</div></div>
        <span class="gh-state st-${esc(p.state.toLowerCase())}">${esc(p.state === 'OPEN' ? 'Open' : p.state === 'DRAFT' ? 'Draft' : p.state === 'MERGED' ? 'Merged' : 'Closed')}</span>
        ${p.state === 'OPEN' ? `<button class="btn sm ghost" data-merge="${p.n}">${icon('check', 13)}Merge</button>` : ''}
        <button class="icon-btn" data-url="${esc(p.url)}" title="Open on GitHub">${icon('external', 14)}</button></div>`).join('') || ghEmpty('pr', 'No pull requests yet', 'Open one from your branch, or let an agent do the work and open it.')}</div>`;
  } else if (tab === 'issues') {
    h = `<div class="gh-bar"><span class="faint">Open issues</span><span class="grow"></span>
      <button class="btn primary sm" data-ghx="newIssue">${icon('plus', 13)}New issue</button></div>
      <div class="gh-list">${r.map((i) => `<div class="gh-row"><span class="gr-ic st-open">${icon('issue', 15)}</span>
        <div class="gr-t"><div class="n">${esc(i.title)} <span class="faint">#${i.n}</span></div><div class="s">${i.labels.map((l) => `<span class="gh-lbl">${esc(l)}</span>`).join('')}${esc(i.by)} · ${ago(i.t)}${i.comments ? ` · ${i.comments} ${i.comments === 1 ? 'comment' : 'comments'}` : ''}</div></div>
        <button class="btn sm ghost" data-fix="${i.n}" data-title="${esc(i.title)}">${icon('sparkle', 13)}Fix with an agent</button>
        <button class="icon-btn" data-url="${esc(i.url)}" title="Open on GitHub">${icon('external', 14)}</button></div>`).join('') || ghEmpty('issue', 'No open issues', 'Nice and quiet.')}</div>`;
  } else if (tab === 'releases') {
    const latest = (r.list.find((x) => x.latest) || r.list[0] || {}).tag || r.tags[0] || '';
    h = `<div class="gh-bar"><span class="faint">${latest ? `Latest <b>${esc(latest)}</b>` : 'No releases yet'}</span><span class="grow"></span>
      <button class="btn ghost sm" data-ghx="aiRelease" title="An agent builds, tags and publishes with notes">${icon('sparkle', 13)}Let an agent ship it</button>
      <button class="btn primary sm" data-ghx="newRelease">${icon('rocket', 13)}New release</button></div>
      <div class="gh-list">${r.list.map((x) => `<div class="gh-row"><span class="gr-ic rel">${icon('tag', 15)}</span>
        <div class="gr-t"><div class="n">${esc(x.name)}</div><div class="s"><code>${esc(x.tag)}</code> · ${x.t ? ago(x.t) + ' ago' : ''}</div></div>
        ${x.latest ? '<span class="gh-state st-open">Latest</span>' : ''}${x.pre ? '<span class="gh-state st-draft">Pre-release</span>' : ''}${x.draft ? '<span class="gh-state st-closed">Draft</span>' : ''}
        <button class="icon-btn" data-url="https://github.com/${esc(gi.github)}/releases/tag/${encodeURIComponent(x.tag)}" title="Open on GitHub">${icon('external', 14)}</button></div>`).join('') || ghEmpty('tag', 'No releases yet', 'Publish one: pick a tag, GitHub writes notes from the commits.')}</div>`;
  } else if (tab === 'actions') {
    const flows = r.flows;
    h = `<div class="gh-flows">${flows.map((f) => `<div class="gh-flow ${f.on ? '' : 'off'}"><span class="gf-ic">${icon('actions', 15)}</span><div class="gf-t"><div class="n">${esc(f.name)}</div><div class="s">${esc(f.path.replace(/^\.github\/workflows\//, ''))}${f.on ? '' : ' · disabled'}</div></div>
        ${f.manual ? `<button class="btn sm" data-wrun="${f.id}" data-wname="${esc(f.name)}">${icon('play', 12)}Run</button>` : ''}</div>`).join('')}
        <button class="gh-flow add" data-ghx="aiActions">${icon('sparkle', 15)}<div class="gf-t"><div class="n">${flows.length ? 'Add a workflow' : 'Set up Actions'}</div><div class="s">An agent writes it and pushes</div></div></button></div>
      <div class="gh-bar"><span class="faint">Recent runs${r.runs.some((x) => x.status !== 'completed') ? ' · <span class="live-t">updating live</span>' : ''}</span></div>
      <div class="gh-list">${r.runs.map((x) => `<div class="gh-row run">${ghState(x.status, x.result)}
        <div class="gr-t"><div class="n">${esc(x.title)}</div><div class="s">${esc(x.flow)} · <span class="gh-br">${esc(x.branch)}</span> · ${esc(x.event)} · ${ago(x.t)} ago</div></div>
        ${x.status !== 'completed' ? `<button class="btn sm ghost" data-run="${x.id}" data-act="cancel">${icon('stop', 12)}Cancel</button>` : ''}
        ${x.status === 'completed' && x.result === 'failure' ? `<button class="btn sm ghost" data-run="${x.id}" data-act="rerunFailed">${icon('refresh', 12)}Re-run failed</button><button class="btn sm ghost" data-fixrun="${x.id}" data-title="${esc(x.flow)}">${icon('sparkle', 12)}Fix</button>` : ''}
        ${x.status === 'completed' && x.result !== 'failure' ? `<button class="btn sm ghost" data-run="${x.id}" data-act="rerun">${icon('refresh', 12)}Re-run</button>` : ''}
        <button class="btn sm ghost" data-log="${x.id}">${icon('terminal', 12)}Log</button>
        <button class="icon-btn" data-url="${esc(x.url)}" title="Open on GitHub">${icon('external', 14)}</button></div>`).join('') || ghEmpty('actions', 'No runs yet', flows.length ? 'Runs show here when a workflow starts.' : 'This repository has no workflows.')}</div>`;
  }
  const keep = $('#ghMsg') && $('#ghMsg').value;
  el.innerHTML = h;
  S.gh.drawn = tab;
  if (keep && $('#ghMsg')) $('#ghMsg').value = keep;
  if (anim && !REDUCED) el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
  ghSyncCommit();
}

async function ghRun(btn, name, arg, done) {
  if (btn) { btn.disabled = true; btn.classList.add('busy'); }
  try {
    const r = await call(name, ghArgs(arg));
    if (done) await done(r);
    return r;
  } catch { return null; } finally {
    if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove('busy'); }
  }
}

// New chat in this repo with a ready prompt.
async function ghAgent(prompt) {
  const cwd = S.gh.cwd;
  const t = await call('thread:new', {});
  await openThread(t.id);
  await setWorkspace(cwd);
  const d = $('#draft');
  if (d) { d.value = prompt; autoGrow(d); syncSend(); d.focus(); }
}

function folderMenu(btn) {
  openMenu(btn, [
    { label: 'Working folder' },
    ...S.gh.folders.map((f) => ({ lead: icon('folder'), html: esc(wsName(f)), sub: esc(f), checked: f === S.gh.cwd, run: () => ghSetCwd(f) })),
    'sep',
    { lead: icon('plus'), html: 'Pick another folder…', run: async () => { const p = await call('dialog:pickFolder', 'Repository folder'); if (p) { S.gh.extra = [p, ...S.gh.extra.filter((x) => x !== p)].slice(0, 12); localStorage.setItem('ghExtra', JSON.stringify(S.gh.extra)); ghSetCwd(p); } } },
    { lead: icon('download'), html: 'Clone from GitHub…', run: cloneDialog },
  ]);
}
function ghSetCwd(p) {
  S.gh.cwd = p;
  S.gh.data = {};
  localStorage.setItem('ghCwd', p);
  renderGithub();
}

function ghPrModal() {
  const gi = S.gh.info || {};
  modal(`<h2>${icon('pr', 18)} New pull request</h2><p class="sub">From <b>${esc(gi.branch)}</b> on ${esc(gi.github)}. Push first if the branch has new commits.</p>
    <div class="form one"><label class="field full"><span>Title</span><input id="prT" placeholder="Leave empty to fill from commits"></label>
    <label class="field full"><span>Description</span><textarea id="prB" rows="5" placeholder="What and why"></textarea></label>
    <label class="field"><span>Into branch</span><input id="prBase" placeholder="Default branch"></label>
    <label class="check"><input type="checkbox" id="prD"> Draft</label></div>
    <div class="modal-actions"><button class="btn ghost" id="mNo">Cancel</button><button class="btn primary" id="mOk">${icon('pr', 14)}Open pull request</button></div>`, (m) => {
    $('#mNo', m).onclick = closeModal;
    $('#prT', m).focus();
    $('#mOk', m).onclick = (e) => ghRun(e.currentTarget, 'gh:prCreate', { title: $('#prT', m).value.trim(), body: $('#prB', m).value, base: $('#prBase', m).value.trim(), draft: $('#prD', m).checked }, (r) => {
      closeModal();
      toast('Pull request opened.');
      if (r.url) call('shell:openExternal', r.url);
      ghLoad('prs');
    });
  });
}

function ghIssueModal() {
  modal(`<h2>${icon('issue', 18)} New issue</h2>
    <div class="form one"><label class="field full"><span>Title</span><input id="isT"></label>
    <label class="field full"><span>Details</span><textarea id="isB" rows="6"></textarea></label></div>
    <div class="modal-actions"><button class="btn ghost" id="mNo">Cancel</button><button class="btn primary" id="mOk">Create issue</button></div>`, (m) => {
    $('#mNo', m).onclick = closeModal;
    $('#isT', m).focus();
    $('#mOk', m).onclick = (e) => ghRun(e.currentTarget, 'gh:issueCreate', { title: $('#isT', m).value, body: $('#isB', m).value }, () => { closeModal(); toast('Issue created.'); ghLoad('issues'); });
  });
}

function nextTags(last) {
  const m = /^(v?)(\d+)\.(\d+)\.(\d+)/.exec(last || '');
  if (!m) return { patch: 'v1.0.0', minor: 'v1.0.0', major: 'v1.0.0' };
  const [, v, a, b, c] = m;
  return { patch: `${v}${a}.${b}.${+c + 1}`, minor: `${v}${a}.${+b + 1}.0`, major: `${v}${+a + 1}.0.0` };
}
function ghReleaseModal() {
  const r = S.gh.data.releases || { list: [], tags: [] };
  const gi = S.gh.info || {};
  const last = (r.list[0] || {}).tag || r.tags[0] || '';
  const nx = nextTags(last);
  const files = [];
  modal(`<h2>${icon('rocket', 18)} New release</h2><p class="sub">${last ? `Last one was <b>${esc(last)}</b>.` : 'First release for this repository.'} Publishing a version tag also starts any release workflow.</p>
    <div class="form one">
      <label class="field full"><span>Tag</span><div class="tag-row"><input id="rlT" value="${esc(nx.patch)}" spellcheck="false">
        <div class="seg sm" id="rlBump"><button data-bump="patch" class="on">Patch</button><button data-bump="minor">Minor</button><button data-bump="major">Major</button></div></div></label>
      <label class="field full"><span>Title</span><input id="rlN" placeholder="Same as the tag"></label>
      <label class="field full"><span>Notes</span><textarea id="rlB" rows="5" placeholder="Optional. GitHub can write them from the commits."></textarea></label>
      <div class="rl-opts"><label class="check"><input type="checkbox" id="rlG" checked> Write notes from commits</label>
        <label class="check"><input type="checkbox" id="rlP"> Pre-release</label><label class="check"><input type="checkbox" id="rlD"> Save as draft</label></div>
      <label class="field full"><span>From branch</span><input id="rlTg" value="${esc(gi.branch || '')}" spellcheck="false"></label>
      <div class="field full"><span>Files</span><div class="rl-files" id="rlF"><button class="btn sm ghost" id="rlAdd">${icon('clip', 13)}Attach build files</button></div></div>
    </div>
    <div class="modal-actions"><button class="btn ghost" id="mNo">Cancel</button><button class="btn primary" id="mOk">${icon('rocket', 14)}Publish release</button></div>`, (m) => {
    $('#mNo', m).onclick = closeModal;
    $('#rlBump', m).onclick = (e) => { const b = e.target.closest('[data-bump]'); if (!b) return; $$('#rlBump button', m).forEach((x) => x.classList.toggle('on', x === b)); $('#rlT', m).value = nx[b.dataset.bump]; };
    const drawFiles = () => { $('#rlF', m).innerHTML = files.map((f, i) => `<span class="file-chip">${icon('clip', 12)}${esc(f.split(/[\\/]/).pop())}<button data-rm="${i}">${icon('x', 11)}</button></span>`).join('') + `<button class="btn sm ghost" id="rlAdd">${icon('clip', 13)}Attach build files</button>`; };
    $('#rlF', m).onclick = async (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) { files.splice(+rm.dataset.rm, 1); return drawFiles(); }
      if (e.target.closest('#rlAdd')) { const p = await call('attach:pick'); files.push(...p); drawFiles(); }
    };
    $('#mOk', m).onclick = (e) => { const tag = $('#rlT', m).value.trim(); ghRun(e.currentTarget, 'gh:releaseCreate', {
      tag, title: $('#rlN', m).value.trim(), notes: $('#rlB', m).value, generate: $('#rlG', m).checked,
      prerelease: $('#rlP', m).checked, draft: $('#rlD', m).checked, target: $('#rlTg', m).value.trim(), files,
    }, (res) => { closeModal(); toast(`Release ${tag} published.`); if (res.url) call('shell:openExternal', res.url); ghLoad('releases'); ghLoad('actions', true); }); };
  });
}

function ghPublishModal() {
  const name = wsName(S.gh.cwd).replace(/[^\w.-]+/g, '-');
  modal(`<h2>${icon('upload', 18)} Publish to GitHub</h2><p class="sub">Makes a new repository on @${esc((S.github || {}).login || '')} from <b>${esc(S.gh.cwd)}</b> and pushes it.</p>
    <div class="form one"><label class="field full"><span>Repository name</span><input id="pbN" value="${esc(name)}" spellcheck="false"></label>
    <div class="seg" id="pbV"><button data-v="1" class="on">${icon('shield', 13)}Private</button><button data-v="0">${icon('globe', 13)}Public</button></div></div>
    <div class="modal-actions"><button class="btn ghost" id="mNo">Cancel</button><button class="btn primary" id="mOk">${icon('upload', 14)}Publish</button></div>`, (m) => {
    $('#mNo', m).onclick = closeModal;
    $('#pbV', m).onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) $$('#pbV button', m).forEach((x) => x.classList.toggle('on', x === b)); };
    $('#mOk', m).onclick = (e) => ghRun(e.currentTarget, 'gh:publish', { name: $('#pbN', m).value.trim(), isPrivate: $('#pbV .on', m).dataset.v === '1' }, (r) => { closeModal(); toast('Published to GitHub.'); if (r.url) call('shell:openExternal', r.url); renderGithub(); });
  });
}

async function ghLog(id) {
  modal(`<h2>${icon('terminal', 18)} Run log</h2><p class="sub">Failed steps first when there are any.</p><pre class="gh-log" id="glog"><span class="mini-spin"></span></pre>
    <div class="modal-actions"><button class="btn ghost" id="lFix">${icon('sparkle', 14)}Ask an agent to fix it</button><button class="btn primary" id="mNo">Close</button></div>`, async (m) => {
    m.classList.add('wide');
    S.modalClose = () => m.classList.remove('wide');
    $('#mNo', m).onclick = closeModal;
    $('#lFix', m).onclick = () => { closeModal(); ghAgent(`GitHub Actions run ${id} failed. Read it with \`gh run view ${id} --log-failed\`, find the cause, fix it, commit and push. Then watch the new run with \`gh run watch\` and tell me if it passes.`); };
    const r = await hive.call('gh:runLog', ghArgs({ id }));
    const el = $('#glog', m);
    if (el) el.textContent = r.error ? r.error : r.text || 'No log yet.';
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function ghClick(e) {
  const t = e.target;
  const gh = t.closest('[data-gh]');
  if (gh) { await ghAction(gh.dataset.gh); return; }
  const tab = t.closest('[data-ghtab]');
  if (tab) { if (tab.dataset.ghtab !== S.gh.tab) ghTab(tab.dataset.ghtab); return; }
  if (t.closest('#ghFolder')) return folderMenu(t.closest('#ghFolder'));
  if (t.closest('#ghReload')) { S.github = await hive.call('github:status', true); S.gh.data = {}; return renderGithub(); }
  const u = t.closest('[data-url]');
  if (u) return call('shell:openExternal', u.dataset.url);
  const mg = t.closest('[data-merge]');
  if (mg) {
    if (!(await confirmBox(`Merge pull request #${mg.dataset.merge}?`, 'Squash and merge, then delete its branch.', 'Merge'))) return;
    return ghRun(mg, 'gh:prMerge', { n: +mg.dataset.merge, method: 'squash' }, () => { toast('Merged.'); ghLoad('prs'); });
  }
  const fx = t.closest('[data-fix]');
  if (fx) return ghAgent(`Fix GitHub issue #${fx.dataset.fix}: "${fx.dataset.title}". Read it first with \`gh issue view ${fx.dataset.fix} --comments\`. Make the change, commit with "Fixes #${fx.dataset.fix}" in the message and push. Tell me what you changed.`);
  const fr = t.closest('[data-fixrun]');
  if (fr) return ghAgent(`The "${fr.dataset.title}" GitHub Actions run ${fr.dataset.fixrun} failed. Read it with \`gh run view ${fr.dataset.fixrun} --log-failed\`, fix the cause, commit and push, then watch the new run with \`gh run watch\`.`);
  const wr = t.closest('[data-wrun]');
  if (wr) return ghRun(wr, 'gh:workflowRun', { id: wr.dataset.wrun, ref: (S.gh.info || {}).branch }, () => { toast(`${wr.dataset.wname} started.`); setTimeout(() => ghLoad('actions'), 2500); });
  const rn = t.closest('[data-run]');
  if (rn) return ghRun(rn, 'gh:runAct', { id: rn.dataset.run, act: rn.dataset.act }, () => { toast(rn.dataset.act === 'cancel' ? 'Cancelling.' : 'Started again.'); setTimeout(() => ghLoad('actions'), 2000); });
  const lg = t.closest('[data-log]');
  if (lg) return ghLog(lg.dataset.log);
  const x = t.closest('[data-ghx]');
  if (!x) return;
  const k = x.dataset.ghx;
  const gi = S.gh.info || {};
  if (k === 'openRepo') return call('shell:openExternal', `https://github.com/${gi.github}/tree/${encodeURIComponent(gi.branch || '')}`);
  if (k === 'clone') return cloneDialog();
  if (k === 'publish') return ghPublishModal();
  if (k === 'pull') return ghRun(x, 'gh:pull', {}, (r) => { toast(r.text || 'Pulled.'); S.gh.data = {}; renderGithub(); });
  if (k === 'push') return ghRun(x, 'gh:commitPush', { push: true }, (r) => { toast(`Pushed ${r.branch}.`); ghLoad('changes'); });
  if (k === 'commit') {
    const msg = ($('#ghMsg') || {}).value || '';
    return ghRun(x, 'gh:commitPush', { message: msg.trim(), push: true }, (r) => { toast(`Committed and pushed to ${r.branch}.`); ghLoad('changes'); setTimeout(() => ghLoad('actions', true), 3000); });
  }
  if (k === 'aiCommit') return ghAgent('Look at the uncommitted changes (git status, git diff). Write a clear commit message, commit everything and push to the current branch. Reply with the commit message and the link.');
  if (k === 'aiRelease') return ghAgent(`Ship a new release of this repository. Find the last tag (${(S.gh.data.releases && S.gh.data.releases.list[0] || {}).tag || 'none yet'}), pick the next version, bump the version in the project files if it has one, commit and push. Then publish it with \`gh release create <tag> --generate-notes\`, attaching build files if the project builds any. If a release workflow starts, watch it with \`gh run watch\`. Give me the release link.`);
  if (k === 'aiActions') return ghAgent('Set up GitHub Actions for this repository: a CI workflow that installs, builds and tests on every push and pull request, and a release workflow that builds and publishes on version tags (v*). Use what the project already uses. Commit, push, then start the CI once and tell me if it passes.');
  if (k === 'newPr') return ghPrModal();
  if (k === 'newIssue') return ghIssueModal();
  if (k === 'newRelease') { if (!S.gh.data.releases || S.gh.data.releases.error) await ghLoad('releases', true); return ghReleaseModal(); }
}
