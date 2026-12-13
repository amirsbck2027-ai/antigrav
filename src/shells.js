// Terminals you open yourself inside a chat. Each one keeps its own folder, runs one command at a
// time and streams the output back. `cd` is handled here because every command is its own process.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const MAX_OUT = 4e6;

class Shells {
  constructor(emit) {
    this.emit = emit; // (channel, payload)
    this.map = new Map(); // id -> { cwd, proc }
  }

  get(id, cwd) {
    let s = this.map.get(id);
    if (!s) { s = { cwd: cwd && fs.existsSync(cwd) ? cwd : os.homedir(), proc: null }; this.map.set(id, s); }
    return s;
  }

  // Runs one line. Resolves right away with { ok, cwd } or { error }; output arrives as events.
  run({ id, cwd, command, threadId }) {
    if (!id || typeof id !== 'string') return { error: 'No terminal.' };
    const s = this.get(id, cwd);
    if (threadId && typeof threadId === 'string') s.threadId = threadId;
    const line = String(command || '').trim();
    if (!line) return { ok: true, cwd: s.cwd };
    if (s.proc) return { error: 'Still running. Stop it first.' };
    const cd = /^cd(?:\s+(.*))?$/i.exec(line);
    if (cd && !/[;&|]/.test(line)) {
      let to = (cd[1] || '').trim().replace(/^["']|["']$/g, '');
      if (!to || to === '~') to = os.homedir();
      else if (to.startsWith('~/') || to.startsWith('~\\')) to = path.join(os.homedir(), to.slice(2));
      const next = path.resolve(s.cwd, to);
      let ok = false;
      try { ok = fs.statSync(next).isDirectory(); } catch {}
      if (!ok) { this.emit('push:termOut', { id, data: `cd: no such folder: ${to}\n`, err: true }); this.emit('push:termExit', { id, code: 1, cwd: s.cwd }); return { ok: true, cwd: s.cwd }; }
      s.cwd = next;
      this.emit('push:termExit', { id, code: 0, cwd: s.cwd });
      return { ok: true, cwd: s.cwd };
    }
    let proc;
    try {
      proc = spawn(line, { cwd: s.cwd, shell: IS_WIN ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/sh'), windowsHide: true, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' } });
    } catch (e) {
      this.emit('push:termOut', { id, data: `${e.message}\n`, err: true });
      this.emit('push:termExit', { id, code: 1, cwd: s.cwd });
      return { ok: true, cwd: s.cwd };
    }
    s.proc = proc;
    let sent = 0;
    const out = (err) => (b) => {
      if (sent > MAX_OUT) return;
      sent += b.length;
      this.emit('push:termOut', { id, data: b.toString('utf8'), err });
    };
    proc.stdout.on('data', out(false));
    proc.stderr.on('data', out(true));
    try { proc.stdin.end(); } catch {}
    const done = (code) => {
      if (s.proc !== proc) return;
      s.proc = null;
      this.emit('push:termExit', { id, code: code == null ? -1 : code, cwd: s.cwd });
    };
    proc.on('error', (e) => { out(true)(Buffer.from(`${e.message}\n`)); done(1); });
    proc.on('close', done);
    return { ok: true, cwd: s.cwd, running: true };
  }

  kill(id) {
    const s = this.map.get(id);
    if (!s || !s.proc) return { ok: true };
    const pid = s.proc.pid;
    if (IS_WIN && pid) execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
    else { try { s.proc.kill('SIGTERM'); } catch {} }
    return { ok: true };
  }

  threadOf(id) {
    const s = this.map.get(id);
    return (s && s.threadId) || '';
  }

  close(id) {
    this.kill(id);
    this.map.delete(id);
    return { ok: true };
  }

  stopAll() {
    for (const id of [...this.map.keys()]) this.kill(id);
  }
}

module.exports = { Shells };
