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

module.exports = { GitHub, gitInfo, gitCheckout, gitInit };
