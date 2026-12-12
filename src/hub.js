// The hub runs agents, keeps chat threads, and tells the window what is going on.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { getProvider, LIMIT_RE, short, cleanOutput, friendlyError } = require('./providers');
const { readJson, writeJson, uid } = require('./store');

const IS_WIN = process.platform === 'win32';
const MAX_OUT = 20000;
const HISTORY_MSGS = 12;

function clip(s, n = MAX_OUT) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more chars)` : s;
}

function quoteCmd(cmd) {
  return /\s/.test(cmd) && !/^".*"$/.test(cmd) ? `"${cmd}"` : cmd;
}

function killTree(child) {
  if (!child || child.exitCode != null) return;
  if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

class Hub extends EventEmitter {
  constructor({ dataDir, brain, usage, getConfig }) {
    super();
    this.dataDir = dataDir;
    this.brain = brain;
    this.usage = usage;
    this.getConfig = getConfig;
    this.threadsFile = path.join(dataDir, 'threads.json');
    this.threads = readJson(this.threadsFile, []);
    this.live = {}; // agentId -> { state, task, threadId, startedAt, lastLine, touched, child, msg }
    this.terminal = []; // shared terminal feed for every agent
    // Anything left "running" from a crash is not running now.
    for (const t of this.threads) for (const m of t.messages) if (m.status === 'running') m.status = 'error', m.error = 'App closed during run';
  }

  // ---------- threads ----------
  saveThreads() {
    writeJson(this.threadsFile, this.threads);
  }

  thread(id) {
    return this.threads.find((t) => t.id === id);
  }

  newThread({ title, workspace, agentId } = {}) {
    const t = {
      id: uid('t_'),
      title: title || 'New chat',
      workspace: workspace || this.getConfig().defaultWorkspace,
      agentId: agentId || null,
      sessions: {},
      messages: [],
      created: Date.now(),
      updated: Date.now(),
    };
    this.threads.unshift(t);
    this.saveThreads();
    return t;
  }

  updateThread(id, patch) {
    const t = this.thread(id);
    if (!t) return null;
    for (const k of ['title', 'workspace', 'agentId']) if (k in patch) t[k] = patch[k];
    this.saveThreads();
    this.emit('thread', t);
    return t;
  }

  deleteThread(id) {
    for (const [aid, l] of Object.entries(this.live)) if (l.threadId === id && l.child) this.stop(aid);
    this.threads = this.threads.filter((t) => t.id !== id);
    this.saveThreads();
  }

  threadList() {
    return this.threads.map((t) => ({
      id: t.id, title: t.title, updated: t.updated, workspace: t.workspace,
      running: t.messages.some((m) => m.status === 'running'),
    }));
  }

  // ---------- status ----------
  agentStatus() {
    const cfg = this.getConfig();
    return cfg.agents.map((a) => {
      const l = this.live[a.id] || {};
      const u = this.usage.summary(a);
      let state = l.state || 'idle';
      if (state === 'idle' && u.limit && u.limit.status === 'rejected') state = 'limited';
      return {
        id: a.id, name: a.name, provider: a.provider, accountLabel: a.accountLabel, color: a.color,
        state, task: l.task || '', threadId: l.threadId || null, startedAt: l.startedAt || null,
        lastLine: l.lastLine || '', touched: (l.touched || []).slice(-10), lastError: l.lastError || '',
        usage: u,
      };
    });
  }

  pushStatus() {
    this.emit('agents', this.agentStatus());
  }

  term(agent, threadId, type, text) {
    const e = { id: uid(), t: Date.now(), agentId: agent.id, agentName: agent.name, color: agent.color, threadId, type, text: clip(text, 8000) };
    this.terminal.push(e);
    if (this.terminal.length > 800) this.terminal.splice(0, this.terminal.length - 800);
    this.emit('terminal', e);
  }

  // ---------- running ----------
  othersWorking(exceptId) {
    const cfg = this.getConfig();
    return Object.entries(this.live)
      .filter(([id, l]) => id !== exceptId && l.state === 'working')
      .map(([id, l]) => {
        const a = cfg.agents.find((x) => x.id === id) || {};
        const t = this.thread(l.threadId) || {};
        return { name: a.name, provider: a.provider, workspace: t.workspace, task: short(l.task, 120), touched: l.touched };
      });
  }

  buildPrompt(agent, thread, userText, resumeId) {
    const parts = [this.brain.context({ agent, others: this.othersWorking(agent.id) })];
    const prior = thread.messages.slice(0, -1); // all but the new user message
    let history;
    if (resumeId) {
      // The CLI remembers its own turns. Only pass what happened since it last spoke.
      let last = -1;
      prior.forEach((m, i) => { if (m.role === 'assistant' && m.agentId === agent.id) last = i; });
      history = prior.slice(last + 1).filter((m) => m.role === 'assistant');
    } else {
      history = prior.slice(-HISTORY_MSGS);
    }
    if (history.length) {
      parts.push('', resumeId ? '=== WHAT OTHER AGENTS SAID IN THIS CHAT SINCE YOUR LAST TURN ===' : '=== CONVERSATION SO FAR (handed over to you) ===');
      for (const m of history) {
        const who = m.role === 'user' ? 'USER' : `ASSISTANT (${m.agentName})`;
        let body = m.text || '';
        if (m.steps && m.steps.length) {
          const cmds = m.steps.filter((s) => s.type === 'command').map((s) => `$ ${s.command}`).slice(-6);
          if (cmds.length) body += `\n[commands run: ${cmds.join(' | ')}]`;
        }
        parts.push(`${who}: ${clip(body, 2500)}`);
      }
    }
    parts.push('', '=== USER REQUEST ===', userText);
    return parts.join('\n');
  }

  send({ threadId, agentId, text }) {
    const cfg = this.getConfig();
    const agent = cfg.agents.find((a) => a.id === agentId);
    if (!agent) throw new Error('Pick an agent first.');
    const thread = this.thread(threadId);
    if (!thread) throw new Error('Chat not found.');
    if (this.live[agentId] && this.live[agentId].state === 'working') {
      throw new Error(`${agent.name} is busy. Wait, stop it, or pick another agent.`);
    }
    const provider = getProvider(agent.provider);

    const userMsg = { id: uid('m_'), role: 'user', text, t: Date.now(), to: agentId, toName: agent.name };
    thread.messages.push(userMsg);
    if (thread.title === 'New chat') thread.title = short(text.replace(/\s+/g, ' '), 48);
    const prevAgent = thread.agentId;
    thread.agentId = agentId;
    thread.updated = Date.now();

    const msg = {
      id: uid('m_'), role: 'assistant', agentId, agentName: agent.name, color: agent.color, provider: agent.provider,
      t: Date.now(), text: '', thinking: '', steps: [], brain: [], status: 'running', error: '',
      handover: prevAgent && prevAgent !== agentId ? (cfg.agents.find((a) => a.id === prevAgent) || {}).name || 'another agent' : null,
    };
    thread.messages.push(msg);
    this.saveThreads();
    this.emit('thread', thread);

    const resumeId = provider.supportsResume ? thread.sessions[agentId] : null;
    const prompt = this.buildPrompt(agent, thread, text, resumeId);
    const args = provider.buildArgs(agent, { resumeId });
    const profileDir = path.join(this.dataDir, 'profiles', agent.id);
    fs.mkdirSync(profileDir, { recursive: true });
    const env = { ...process.env, ...provider.profileEnv(agent, profileDir), HIVEMIND_AGENT: agent.name };
    const cli = provider.resolveCli ? provider.resolveCli(agent.cliPath || provider.defaultCli) : (agent.cliPath || provider.defaultCli);
    const cwd = thread.workspace && fs.existsSync(thread.workspace) ? thread.workspace : require('os').homedir();

    const live = (this.live[agentId] = {
      state: 'working', task: short(text, 200), threadId, startedAt: Date.now(), lastLine: 'starting…', touched: [], msg,
      usage: { input: 0, output: 0, cost: 0 }, gotDone: false, stderr: '', raw: '',
    });
    this.brain.log(agent.name, `started in ${cwd}: "${short(text, 140)}"`);
    this.term(agent, threadId, 'info', `Started in ${cwd}`);
    this.term(agent, threadId, 'log', `${cli} ${args.join(' ')}`);
    this.pushStatus();

    let child;
    try {
      child = spawn(IS_WIN ? quoteCmd(cli) : cli, args, { cwd, env, shell: IS_WIN, windowsHide: true });
    } catch (e) {
      return this.finish(agent, thread, msg, `Could not start "${cli}": ${e.message}`);
    }
    live.child = child;

    let pushTimer = null;
    const pushMsg = () => {
      if (pushTimer) return;
      pushTimer = setTimeout(() => { pushTimer = null; this.emit('msg', { threadId, msg }); }, 60);
    };

    const handle = (ev) => this.applyEvent(agent, thread, msg, live, ev, provider);

    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        this.onLine(agent, provider, line, handle, live);
      }
      pushMsg();
    });
    child.stderr.on('data', (d) => {
      const s = d.toString('utf8');
      live.stderr = (live.stderr + s).slice(-4000);
      for (const l of s.split(/\r?\n/).filter((x) => x.trim())) this.term(agent, threadId, 'log', l);
    });
    child.on('error', (e) => {
      live.spawnError = e.code === 'ENOENT'
        ? `"${cli}" not found. Install it or set the full path in Accounts.`
        : e.message;
    });
    child.on('close', (code) => {
      clearTimeout(pushTimer);
      pushTimer = null;
      if (buf.trim()) this.onLine(agent, provider, buf.trim(), handle, live);
      let err = '';
      if (live.stopped) err = 'Stopped by you.';
      else if (live.spawnError) err = live.spawnError;
      else if (live.doneError) err = live.doneError;
      else if (code !== 0 && code != null) {
        const out = cleanOutput(live.stderr || live.raw);
        if (IS_WIN && /is not recognized|cannot find the path|cannot find the file/i.test(live.stderr)) err = `"${cli}" not found. Install it or set the full path in Accounts.`;
        else {
          const friendly = friendlyError(out);
          err = friendly || (out ? out.split('\n').slice(-1)[0] : `Exited with code ${code}.`);
          msg.errorDetail = clip(`Exited with code ${code}.\n\n${out}`, 6000);
        }
      } else if (!msg.text && !msg.steps.length && live.raw && !provider.plainText && !agent.plainOutput) {
        msg.text = live.raw.trim();
      }
      this.finish(agent, thread, msg, err);
    });

    child.stdin.on('error', () => {});
    const payload = provider.stdinPayload ? provider.stdinPayload(prompt) : prompt;
    if (provider.keepStdinOpen) {
      // Stream-input CLIs end the session when stdin closes, so close it after the turn's result.
      child.stdin.write(payload);
      live.endInput = () => { try { child.stdin.end(); } catch {} };
    } else child.stdin.end(payload);
    return { ok: true, msgId: msg.id };
  }

  onLine(agent, provider, line, handle, live) {
    if (!line.trim()) return;
    if (provider.plainText || agent.plainOutput) return handle({ kind: 'text', text: line + '\n', delta: true });
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      live.raw = (live.raw + line + '\n').slice(-6000);
      this.term(agent, live.threadId, 'log', line);
      return;
    }
    for (const ev of provider.parseLine(obj)) handle(ev);
  }

  applyEvent(agent, thread, msg, live, ev) {
    switch (ev.kind) {
      case 'session':
        if (ev.sessionId) thread.sessions[agent.id] = ev.sessionId;
        if (ev.model) msg.model = ev.model;
        break;
      case 'text':
        if (ev.delta) msg.text += ev.text;
        else msg.text += (msg.text ? '\n\n' : '') + ev.text;
        live.lastLine = short(ev.text.trim().split('\n').pop(), 140);
        break;
      case 'thinking':
        msg.thinking = clip((msg.thinking ? msg.thinking + '\n\n' : '') + ev.text, 8000);
        live.lastLine = 'thinking…';
        break;
      case 'command': {
        const existing = ev.id && msg.steps.find((s) => s.id === ev.id);
        if (existing) { if (ev.command) existing.command = ev.command; break; }
        msg.steps.push({ type: 'command', id: ev.id || uid(), command: ev.command, output: null, isError: false });
        live.lastLine = `$ ${short(ev.command, 120)}`;
        this.term(agent, thread.id, 'command', ev.command);
        break;
      }
      case 'tool': {
        const same = ev.id && msg.steps.find((s) => s.id === ev.id);
        if (same) { if (ev.detail) same.detail = ev.detail; break; }
        msg.steps.push({ type: 'tool', id: ev.id || uid(), name: ev.name, detail: ev.detail, output: null });
        live.lastLine = `${ev.name} ${ev.detail || ''}`;
        for (const f of ev.touched || []) if (!live.touched.includes(f)) live.touched.push(f);
        this.term(agent, thread.id, 'tool', `${ev.name} ${ev.detail || ''}`);
        break;
      }
      case 'output': {
        const step = msg.steps.find((s) => s.id === ev.id);
        if (step) {
          step.output = clip(ev.text);
          step.isError = !!ev.isError;
          if (step.type === 'command') this.term(agent, thread.id, ev.isError ? 'error' : 'output', ev.text);
        }
        break;
      }
      case 'usage':
        live.usage.input += ev.usage.input;
        live.usage.output += ev.usage.output;
        break;
      case 'limit': {
        const info = ev.info || {};
        this.usage.setLimit(agent.id, { source: 'cli', ...info });
        break;
      }
      case 'error':
        msg.error = friendlyError(ev.text) || ev.text;
        if (msg.error !== ev.text) msg.errorDetail = clip(ev.text, 6000);
        this.term(agent, thread.id, 'error', ev.text);
        break;
      case 'done':
        live.gotDone = true;
        if (live.endInput) live.endInput();
        if (ev.sessionId) thread.sessions[agent.id] = ev.sessionId;
        if (ev.usage) live.usage = { input: ev.usage.input || live.usage.input, output: ev.usage.output || live.usage.output, cost: ev.cost || 0 };
        if (ev.isError) live.doneError = friendlyError(ev.errorText) || ev.errorText || 'The agent reported an error.';
        break;
    }
    this.pushStatusSoon();
  }

  pushStatusSoon() {
    if (this._st) return;
    this._st = setTimeout(() => { this._st = null; this.pushStatus(); }, 250);
  }

  finish(agent, thread, msg, err) {
    const live = this.live[agent.id] || {};
    // Pull BRAIN:* lines out of the answer and write them into the brain.
    const { text, applied } = this.brain.applyMarkers(msg.text, agent.name);
    msg.text = text;
    msg.brain = applied;
    msg.usage = live.usage;
    msg.ms = Date.now() - msg.t;
    if (live.usage && (live.usage.input || live.usage.output)) this.usage.record(agent.id, live.usage);

    if (err) {
      msg.status = 'error';
      msg.error = err;
      const limited = LIMIT_RE.test(err) || LIMIT_RE.test(live.stderr || '');
      if (limited) this.usage.setLimit(agent.id, { source: 'error', status: 'rejected', message: short(err, 300) });
      // A resume id that fails once is likely stale. Start fresh next time.
      if (thread.sessions[agent.id] && /session|resume|conversation/i.test(err)) delete thread.sessions[agent.id];
      this.brain.log(agent.name, `failed: ${short(err, 160)}`);
      this.live[agent.id] = { state: limited ? 'limited' : 'error', lastError: err, lastLine: short(err, 140) };
    } else {
      msg.status = 'done';
      const lim = this.usage.data.limits[agent.id];
      if (lim && lim.source === 'error') this.usage.clearLimit(agent.id);
      this.brain.log(agent.name, `finished: ${short((text || '').replace(/\s+/g, ' '), 160) || '(no text)'}`);
      this.live[agent.id] = { state: 'idle', lastLine: short((text || '').split('\n').pop(), 140) };
    }
    this.term(agent, thread.id, err ? 'error' : 'info', err || `Finished in ${Math.max(1, Math.round(msg.ms / 1000))}s`);
    thread.updated = Date.now();
    this.saveThreads();
    this.emit('msg', { threadId: thread.id, msg });
    this.emit('thread', thread);
    if (applied.length) this.emit('brain');
    this.pushStatus();
  }

  stop(agentId) {
    const l = this.live[agentId];
    if (l && l.child) {
      l.stopped = true;
      killTree(l.child);
    }
  }

  stopAll() {
    for (const id of Object.keys(this.live)) this.stop(id);
  }
}

module.exports = { Hub, IS_WIN, quoteCmd };
