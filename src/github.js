// GitHub through the official GitHub CLI (gh) and git.
// Sign-in stays inside gh (its own keyring entry). Hivemind only asks gh for the token
// when it starts an agent, keeps it in memory, and never writes it to disk.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';

function run(cmd, args, { cwd, timeout = 20000, env } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, env: env || process.env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => {
      resolve({
        ok: !err,
        code: err ? (err.code === 'ENOENT' ? 'ENOENT' : err.code) : 0,
        out: String(out || '').trim(),
        err: String(errOut || (err && err.message) || '').trim(),
      });
    });
  });
}

// gh on Windows installs to Program Files and is not always on PATH for GUI apps.
function ghPath() {
  if (!IS_WIN) return 'gh';
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
    if (!base) continue;
    const p = path.join(base, 'GitHub CLI', 'gh.exe');
    if (fs.existsSync(p)) return p;
  }
  return 'gh';
}

class GitHub {
  constructor() {
    this.gh = ghPath();
    this.state = { installed: null, signedIn: false, login: '', name: '', checkedAt: 0 };
    this.tokenCache = { value: '', at: 0 };
  }

  async status(force) {
    if (!force && Date.now() - this.state.checkedAt < 60000) return this.state;
    const v = await run(this.gh, ['--version']);
    if (!v.ok) {
      this.state = { installed: false, signedIn: false, login: '', name: '', checkedAt: Date.now(), error: v.code === 'ENOENT' ? 'GitHub CLI (gh) is not installed.' : v.err.split('\n')[0] };
      return this.state;
    }
    const u = await run(this.gh, ['api', 'user', '--jq', '{login: .login, name: .name}']);
    let login = '';
    let name = '';
    if (u.ok) {
      try { const j = JSON.parse(u.out); login = j.login || ''; name = j.name || ''; } catch {}
    }
    this.state = {
      installed: true,
      version: (v.out.match(/\d+\.\d+\.\d+/) || [''])[0],
      signedIn: !!login,
      login,
      name,
      checkedAt: Date.now(),
      error: login ? '' : (/auth login|not logged|no oauth token|authentication/i.test(u.err) ? '' : u.err.split('\n')[0]),
    };
    if (!login) this.tokenCache = { value: '', at: 0 };
    return this.state;
  }

  // Token for agents: lets git push and gh work inside a run. Cached for 10 minutes.
  async token() {
    if (this.tokenCache.value && Date.now() - this.tokenCache.at < 10 * 60e3) return this.tokenCache.value;
    const r = await run(this.gh, ['auth', 'token']);
    this.tokenCache = { value: r.ok ? r.out.split('\n')[0].trim() : '', at: Date.now() };
    return this.tokenCache.value;
  }

  async setupGit() {
    const r = await run(this.gh, ['auth', 'setup-git']);
    if (!r.ok) throw new Error(r.err.split('\n')[0] || 'gh auth setup-git failed.');
    return { ok: true };
  }

  async logout() {
    const s = await this.status(true);
    if (!s.signedIn) return { ok: true };
    const r = await run(this.gh, ['auth', 'logout', '--hostname', 'github.com', '--user', s.login]);
    this.tokenCache = { value: '', at: 0 };
    await this.status(true);
    if (!r.ok) throw new Error(r.err.split('\n')[0] || 'Sign out failed.');
    return { ok: true };
  }

  async repos(limit = 100) {
    const r = await run(this.gh, ['repo', 'list', '--limit', String(limit), '--json', 'nameWithOwner,description,isPrivate,updatedAt,url,defaultBranchRef']);
    if (!r.ok) throw new Error(r.err.split('\n')[0] || 'Could not list repositories.');
    let list = [];
    try { list = JSON.parse(r.out); } catch {}
    return list.map((x) => ({ name: x.nameWithOwner, desc: x.description || '', private: !!x.isPrivate, updated: Date.parse(x.updatedAt) || 0, url: x.url, branch: (x.defaultBranchRef || {}).name || '' }));
  }

  async clone(name, parent) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error('Use owner/repo.');
    fs.mkdirSync(parent, { recursive: true });
    const dir = path.join(parent, name.split('/')[1]);
    if (fs.existsSync(path.join(dir, '.git'))) return { dir, existed: true };
    const r = await run(this.gh, ['repo', 'clone', name, dir], { timeout: 10 * 60e3 });
    if (!r.ok) throw new Error(r.err.split('\n').filter(Boolean).pop() || 'Clone failed.');
    return { dir };
  }
}

// ---- git in a working folder ----
async function gitInfo(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { repo: false };
  const top = await run('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 8000 });
  if (!top.ok) return { repo: false, noGit: top.code === 'ENOENT' };
  const [br, st, rem, list] = await Promise.all([
    run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 8000 }),
    run('git', ['status', '--porcelain'], { cwd, timeout: 8000 }),
    run('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 8000 }),
    run('git', ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/'], { cwd, timeout: 8000 }),
  ]);
  const remote = rem.ok ? rem.out : '';
  const m = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  return {
    repo: true,
    root: top.out,
    branch: br.ok ? br.out : '',
    changed: st.ok ? st.out.split('\n').filter(Boolean).length : 0,
    remote,
    github: m ? m[1] : '',
    branches: list.ok ? list.out.split('\n').filter(Boolean).slice(0, 30) : [],
  };
}

async function gitCheckout(cwd, branch, create) {
  if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new Error('That is not a valid branch name.');
  const r = await run('git', create ? ['checkout', '-b', branch] : ['checkout', branch], { cwd });
  if (!r.ok) throw new Error(r.err.split('\n').filter(Boolean).pop() || 'git checkout failed.');
  return gitInfo(cwd);
}

async function gitInit(cwd) {
  const r = await run('git', ['init'], { cwd });
  if (!r.ok) throw new Error(r.err.split('\n')[0] || 'git init failed.');
  return gitInfo(cwd);
}

// ---- straight-to-GitHub actions for one working folder ----
// Every value goes in as its own argument (no shell), so names and messages cannot run commands.
const REF_RE = /^(?!-)(?!.*\.\.)[\w./@+-]{1,120}$/;
const firstErr = (r, fallback) => (r.err || r.out).split('\n').map((l) => l.trim()).filter(Boolean).pop() || fallback;
function json(r) { try { return JSON.parse(r.out || '[]'); } catch { return []; } }

class Repo {
  constructor(gh, cwd) {
    if (!cwd || !fs.existsSync(cwd)) throw new Error('That folder does not exist.');
    this.gh = gh;
    this.cwd = cwd;
  }
  git(args, timeout) { return run('git', args, { cwd: this.cwd, timeout: timeout || 60000 }); }
  ghr(args, timeout) { return run(this.gh, args, { cwd: this.cwd, timeout: timeout || 30000 }); }

  async changes() {
    const [st, ab, last] = await Promise.all([
      this.git(['status', '--porcelain=v1', '-uall']),
      this.git(['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
      this.git(['log', '-8', '--pretty=format:%h%x09%s%x09%an%x09%ct']),
    ]);
    // run() trims the output, so the first line may have lost its leading space.
    const files = st.ok ? st.out.split('\n').filter(Boolean).slice(0, 400).map((l) => {
      const m = /^\s*(\S{1,2})\s+(.+)$/.exec(l) || [, '?', l];
      return { st: m[1], path: m[2] };
    }) : [];
    let behind = 0, ahead = 0, upstream = false;
    if (ab.ok) { [behind, ahead] = ab.out.split(/\s+/).map(Number); upstream = true; }
    const commits = last.ok ? last.out.split('\n').filter(Boolean).map((l) => { const [sha, msg, who, t] = l.split('\t'); return { sha, msg, who, t: +t * 1000 }; }) : [];
    return { files, ahead, behind, upstream, commits };
  }

  // Stage everything, commit, push. Never force.
  async commitPush({ message, push = true }) {
    const msg = String(message || '').trim().slice(0, 2000);
    const st = await this.git(['status', '--porcelain']);
    if (st.ok && st.out.trim()) {
      if (!msg) throw new Error('Write a commit message first.');
      let r = await this.git(['add', '-A']);
      if (!r.ok) throw new Error(firstErr(r, 'git add failed.'));
      r = await this.git(['commit', '-m', msg]);
      if (!r.ok) throw new Error(firstErr(r, 'git commit failed.'));
    }
    if (!push) return { ok: true };
    const br = await this.git(['rev-parse', '--abbrev-ref', 'HEAD']);
    const branch = br.out;
    if (!branch || branch === 'HEAD') throw new Error('Not on a branch. Switch to a branch first.');
    const r = await this.git(['push', '-u', 'origin', branch], 180000);
    if (!r.ok) throw new Error(firstErr(r, 'git push failed.'));
    return { ok: true, branch };
  }

  async pull() {
    const r = await this.git(['pull', '--ff-only'], 180000);
    if (!r.ok) throw new Error(firstErr(r, 'git pull failed.'));
    return { ok: true, text: r.out.split('\n').pop() };
  }

  // New GitHub repo from this folder, then push.
  async publish({ name, isPrivate = true }) {
    if (!/^[\w.-]{1,100}$/.test(name || '')) throw new Error('Use letters, numbers, dot, dash or underscore for the name.');
    const head = await this.git(['rev-parse', 'HEAD']);
    if (!head.ok) {
      await this.git(['add', '-A']);
      const c = await this.git(['commit', '-m', 'First commit']);
      if (!c.ok) throw new Error(firstErr(c, 'Could not make the first commit.'));
    }
    const r = await this.ghr(['repo', 'create', name, isPrivate ? '--private' : '--public', '--source', '.', '--remote', 'origin', '--push'], 180000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not create the repository.'));
    return { ok: true, url: (r.out.match(/https:\/\/github\.com\/\S+/) || [''])[0] };
  }

  async prs() {
    const r = await this.ghr(['pr', 'list', '--state', 'all', '--limit', '20', '--json', 'number,title,headRefName,baseRefName,state,isDraft,url,author,updatedAt']);
    if (!r.ok) throw new Error(firstErr(r, 'Could not list pull requests.'));
    return json(r).map((p) => ({ n: p.number, title: p.title, head: p.headRefName, base: p.baseRefName, state: p.isDraft ? 'DRAFT' : p.state, url: p.url, by: (p.author || {}).login || '', t: Date.parse(p.updatedAt) || 0 }));
  }
  async prCreate({ title, body, base, draft }) {
    const args = ['pr', 'create'];
    if (title) args.push('--title', String(title).slice(0, 250), '--body', String(body || '').slice(0, 60000));
    else args.push('--fill');
    if (base) { if (!REF_RE.test(base)) throw new Error('Bad base branch.'); args.push('--base', base); }
    if (draft) args.push('--draft');
    const r = await this.ghr(args, 60000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not open the pull request.'));
    return { ok: true, url: (r.out.match(/https:\/\/github\.com\/\S+/) || [''])[0] };
  }
  async prMerge({ n, method }) {
    const m = { squash: '--squash', merge: '--merge', rebase: '--rebase' }[method] || '--squash';
    const r = await this.ghr(['pr', 'merge', String(+n), m, '--delete-branch'], 60000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not merge.'));
    return { ok: true };
  }

  async issues() {
    const r = await this.ghr(['issue', 'list', '--state', 'open', '--limit', '25', '--json', 'number,title,labels,url,author,updatedAt,comments']);
    if (!r.ok) throw new Error(firstErr(r, 'Could not list issues.'));
    return json(r).map((i) => ({ n: i.number, title: i.title, labels: (i.labels || []).map((l) => l.name).slice(0, 4), url: i.url, by: (i.author || {}).login || '', t: Date.parse(i.updatedAt) || 0, comments: (i.comments || []).length }));
  }
  async issueCreate({ title, body }) {
    if (!String(title || '').trim()) throw new Error('Give the issue a title.');
    const r = await this.ghr(['issue', 'create', '--title', String(title).slice(0, 250), '--body', String(body || '').slice(0, 60000)], 60000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not create the issue.'));
    return { ok: true, url: (r.out.match(/https:\/\/github\.com\/\S+/) || [''])[0] };
  }

  async releases() {
    const [r, tags] = await Promise.all([
      this.ghr(['release', 'list', '--limit', '15', '--json', 'tagName,name,isLatest,isDraft,isPrerelease,publishedAt,createdAt']),
      this.git(['tag', '--sort=-v:refname']),
    ]);
    if (!r.ok) throw new Error(firstErr(r, 'Could not list releases.'));
    return {
      list: json(r).map((x) => ({ tag: x.tagName, name: x.name || x.tagName, latest: !!x.isLatest, draft: !!x.isDraft, pre: !!x.isPrerelease, t: Date.parse(x.publishedAt || x.createdAt) || 0 })),
      tags: tags.ok ? tags.out.split('\n').filter(Boolean).slice(0, 30) : [],
    };
  }
  async releaseCreate({ tag, title, notes, generate, draft, prerelease, target, files }) {
    if (!REF_RE.test(tag || '')) throw new Error('Give a tag like v1.2.3.');
    const args = ['release', 'create', tag, '--title', String(title || tag).slice(0, 250)];
    if (generate) args.push('--generate-notes');
    if (notes) args.push('--notes', String(notes).slice(0, 100000));
    else if (!generate) args.push('--notes', '');
    if (draft) args.push('--draft');
    if (prerelease) args.push('--prerelease');
    if (target) { if (!REF_RE.test(target)) throw new Error('Bad target branch.'); args.push('--target', target); }
    for (const f of (files || []).slice(0, 20)) if (typeof f === 'string' && fs.existsSync(f)) args.push(f);
    const r = await this.ghr(args, 15 * 60e3);
    if (!r.ok) throw new Error(firstErr(r, 'Could not publish the release.'));
    return { ok: true, url: (r.out.match(/https:\/\/github\.com\/\S+/) || [''])[0] };
  }

  async workflows() {
    const [w, runs] = await Promise.all([
      this.ghr(['workflow', 'list', '--all', '--json', 'id,name,path,state']),
      this.ghr(['run', 'list', '--limit', '20', '--json', 'databaseId,displayTitle,status,conclusion,workflowName,headBranch,event,createdAt,updatedAt,url']),
    ]);
    if (!w.ok && !runs.ok) throw new Error(firstErr(w, 'Could not read Actions.'));
    const flows = json(w).map((x) => ({ id: x.id, name: x.name, path: x.path, on: x.state === 'active' }));
    // Which workflows can be started by hand (they list workflow_dispatch).
    for (const f of flows) {
      try { f.manual = /^\s*workflow_dispatch\s*:|[\[,\s]workflow_dispatch[\],\s]|^\s*-\s*workflow_dispatch/m.test(fs.readFileSync(path.join(this.cwd, f.path), 'utf8')); } catch { f.manual = null; }
    }
    return {
      flows,
      runs: json(runs).map((x) => ({ id: x.databaseId, title: x.displayTitle, status: x.status, result: x.conclusion || '', flow: x.workflowName, branch: x.headBranch, event: x.event, t: Date.parse(x.createdAt) || 0, upd: Date.parse(x.updatedAt) || 0, url: x.url })),
    };
  }
  async workflowRun({ id, ref }) {
    const args = ['workflow', 'run', String(id)];
    if (ref) { if (!REF_RE.test(ref)) throw new Error('Bad branch.'); args.push('--ref', ref); }
    const r = await this.ghr(args, 60000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not start the workflow.'));
    return { ok: true };
  }
  async runAct({ id, act }) {
    const n = String(+id);
    const args = act === 'cancel' ? ['run', 'cancel', n] : act === 'rerunFailed' ? ['run', 'rerun', n, '--failed'] : ['run', 'rerun', n];
    const r = await this.ghr(args, 60000);
    if (!r.ok) throw new Error(firstErr(r, 'That did not work.'));
    return { ok: true };
  }
  async runLog({ id }) {
    let r = await this.ghr(['run', 'view', String(+id), '--log-failed'], 90000);
    if (!r.ok || !r.out.trim()) r = await this.ghr(['run', 'view', String(+id)], 60000);
    if (!r.ok) throw new Error(firstErr(r, 'Could not read the log.'));
    return { text: r.out.slice(-60000) };
  }
}

module.exports = { GitHub, Repo, gitInfo, gitCheckout, gitInit };
