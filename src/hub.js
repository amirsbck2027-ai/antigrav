// The hub runs agents, keeps chat threads, and tells the window what is going on.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');
const { getProvider, LIMIT_RE, short, cleanOutput, friendlyError, tidyStep, titleFrom } = require('./providers');
const { readJson, writeJson, uid } = require('./store');
const { syncShared, scan, expandSlash } = require('./abilities');
const { Team } = require('./team');

const IMG_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;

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

// Short-reply style for every agent. Saves output tokens; code stays exact.
const CAVEMAN = {
  lite: 'Reply style: brief. No filler, no pleasantries, no repeating the question. Keep every fact.',
  full: 'Reply style: caveman. Short words, short sentences, drop filler and most articles. Keep every fact. Code, commands, paths, file contents, commit messages and error text stay normal and exact.',
  ultra: 'Reply style: ultra caveman. Fewest words that keep the facts. Fragments fine. At most 3 short bullets of prose. Code, commands, paths, file contents, commit messages and error text stay normal and exact.',
};
// For every account, whatever the reply style: the app already shows each step, so the last words
// are the result only.
const FINISH_NOTE = '=== How to end your reply: give only the result or the answer, in 1 to 3 short lines. ' +
  'Do not recap what you did, which files you read or changed, or which commands you ran: the user already sees every step. ' +
  'No closing summary, no offers of more help, no questions unless you need an answer to go on. ' +
  'Longer is fine only for what the user asked to see, like code, a plan or a list. ===';
// CLIs only: a dev server never ends, so it goes to the chat's terminal, started by the user.
const SERVER_NOTE = '=== Dev servers: never run a command that keeps running (npx expo start, npm run dev, npm start, a watch mode) yourself; it never ends and blocks you. ' +
  'Instead put the command alone in a code block whose language is hivemind-run, for example:\n```hivemind-run\nnpx expo start --tunnel\n```\n' +
  'The user gets a button that starts it in this chat\'s terminal, and the app shows the Expo Go QR code and link in the chat. ' +
  'For Expo, use --tunnel so a phone on another network can open it. ===';
const { findExpo } = require('./links');

function styleNote(level) {
  const t = CAVEMAN[level];
  return t ? `=== ${t} ===` : '';
}

class Hub extends EventEmitter {
  constructor({ dataDir, brain, usage, getConfig, githubEnv }) {
    super();
    this.dataDir = dataDir;
    this.brain = brain;
    this.usage = usage;
    this.getConfig = getConfig;
    this.threadsFile = path.join(dataDir, 'threads.json');
    this.threads = readJson(this.threadsFile, []);
    this.live = {}; // agentId -> status shown in the app: the newest run, or how the last one ended
    // msgId -> one running CLI turn. A CLI account can work in several chats at once
    // (each chat has its own session); a web chat drives one page, so it runs one turn at a time.
    this.runs = new Map();
    this.terminal = []; // shared terminal feed for every agent
    this.waiters = new Map(); // msgId -> resolve, for code that awaits a run
    this.team = new Team(this);
    this.web = null; // set by main.js: drives Gemini / ChatGPT web chats
    // Returns { env, note } when agents may use GitHub, else null. Set by main.js.
    this.githubEnv = githubEnv || (() => null);
    // Where a chat's folder really is on this machine. Hivemind in Colab maps the computer's folders to its clones.
    this.wsPath = (p) => p;
    // Anything left "running" from a crash is not running now.
    for (const t of this.threads) {
      // Names made by older versions from the raw first message: tidy them, unless you renamed the chat.
      const first = t.messages.find((m) => m.role === 'user');
      if (first && t.title === short(String(first.text || '').replace(/\s+/g, ' '), 48)) t.title = titleFrom(first.text);
      for (const m of t.messages) {
        if (Array.isArray(m.steps)) m.steps = m.steps.map(tidyStep);
        if (m.status === 'running') m.status = 'error', m.error = 'App closed during run';
        if (m.role === 'team' && !['done', 'error', 'stopped'].includes(m.status)) {
          m.status = 'stopped';
          for (const x of m.tasks || []) if (x.status === 'running' || x.status === 'pending') x.status = 'stopped';
        }
      }
    }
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
    for (const k of ['title', 'workspace', 'agentId', 'pinned']) if (k in patch) t[k] = patch[k];
    this.saveThreads();
    this.emit('thread', t);
    return t;
  }

  duplicateThread(id) {
    const t = this.thread(id);
    if (!t) throw new Error('Chat not found.');
    const copy = JSON.parse(JSON.stringify(t));
    Object.assign(copy, { id: uid('t_'), title: `${t.title} (copy)`, pinned: false, sessions: {}, created: Date.now(), updated: Date.now() });
    copy.messages = copy.messages.filter((m) => m.status !== 'running');
    this.threads.unshift(copy);
    this.saveThreads();
    return copy;
  }

  deleteThread(id) {
    this.team.stop(id);
    this.stopThread(id);
    this.threads = this.threads.filter((t) => t.id !== id);
    this.saveThreads();
  }

  // Chats from another host of the same room (the computer, or Hivemind in Colab while it was off).
  // Adds chats this side has never seen and messages it is missing. Returns how many changed.
  mergeThreads(list) {
    if (!list || typeof list !== 'object') return 0;
    let changed = 0;
    for (const x of Object.values(list)) {
      if (!x || typeof x.id !== 'string' || !Array.isArray(x.messages)) continue;
      const msgs = x.messages.filter((m) => m && typeof m.id === 'string' && m.status !== 'running');
      let t = this.thread(x.id);
      if (!t) {
        if (!msgs.length) continue;
        const last = [...msgs].reverse().find((m) => m.agentId);
        t = { id: x.id, title: String(x.title || 'Chat'), workspace: x.workspace || this.getConfig().defaultWorkspace, agentId: last ? last.agentId : null, sessions: {}, messages: [], created: msgs[0].t || Date.now(), updated: Date.now(), merged: true };
        this.threads.unshift(t);
      }
      const have = new Set(t.messages.map((m) => m.id));
      const add = msgs.filter((m) => !have.has(m.id));
      if (!add.length) continue;
      t.messages.push(...add.map((m) => ({ ...m, merged: true })));
      t.messages.sort((a, b) => (a.t || 0) - (b.t || 0));
      t.updated = Math.max(t.updated || 0, ...add.map((m) => m.t || 0));
      if (t.title === 'New chat' && x.title) t.title = String(x.title);
      changed++;
      this.emit('thread', t);
    }
    if (changed) {
      this.threads.sort((a, b) => (b.updated || 0) - (a.updated || 0));
      this.saveThreads();
    }
    return changed;
  }

  threadList() {
    return this.threads.map((t) => ({
      id: t.id, title: t.title, updated: t.updated, workspace: t.workspace, pinned: !!t.pinned, agentId: t.agentId,
      team: t.messages.some((m) => m.role === 'team'),
      running: t.messages.some((m) => m.status === 'running'),
      empty: !t.messages.length,
      n: t.messages.length,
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
      const peak = this.usage.planPeak(a.id, a.model);
      if (state === 'idle' && peak && peak.used >= 100 && (!peak.resetsAt || peak.resetsAt > Date.now())) state = 'limited';
      return {
        id: a.id, name: a.name, provider: a.provider, accountLabel: a.accountLabel, color: a.color, model: a.model || '',
        state, task: l.task || '', threadId: l.threadId || null, startedAt: l.startedAt || null,
        threads: this.runsOf(a.id).map((r) => r.threadId), runs: this.runsOf(a.id).length,
        lastLine: l.lastLine || '', touched: (l.touched || []).slice(-10), lastError: l.lastError || '',
        usage: u,
        // Web chats: true / false once the page was looked at, null before that.
        signedIn: this.web && this.web.signed && a.id in this.web.signed ? !!this.web.signed[a.id] : null,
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
  runsOf(agentId) {
    return [...this.runs.values()].filter((r) => r.agentId === agentId && r.state === 'working');
  }

  othersWorking(exceptId, exceptMsgId) {
    const cfg = this.getConfig();
    return [...this.runs.values()]
      .filter((l) => l.state === 'working' && l.agentId !== exceptId && l.msg && l.msg.id !== exceptMsgId)
      .map((l) => {
        const a = cfg.agents.find((x) => x.id === l.agentId) || {};
        const t = this.thread(l.threadId) || {};
        return { name: a.name, provider: a.provider, workspace: t.workspace, task: short(l.task, 120), touched: l.touched };
      });
  }

  buildPrompt(agent, thread, userText, resumeId, attachments) {
    const web = getProvider(agent.provider).web;
    // A web chat that goes on in the same conversation already saw the brain; keep follow-ups short.
    const parts = web && resumeId
      ? ['(Same Hivemind chat as before. Keep using BRAIN: lines for anything worth saving.)']
      : [this.brain.context({ agent, others: this.othersWorking(agent.id) })];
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
        if (m.role === 'team') {
          parts.push(`TEAM PLAN (lead ${m.leadName}): ${m.tasks.map((x) => `#${x.id} [${x.agentName}] ${x.title} (${x.status})`).join('; ')}`);
          continue;
        }
        const who = m.role === 'user' ? 'USER' : `ASSISTANT (${m.agentName})`;
        let body = m.text || '';
        if (m.steps && m.steps.length) {
          const cmds = m.steps.filter((s) => s.type === 'command').map((s) => `$ ${s.command}`).slice(-6);
          if (cmds.length) body += `\n[commands run: ${cmds.join(' | ')}]`;
        }
        parts.push(`${who}: ${clip(body, 2500)}`);
      }
    }
    if (web && !resumeId) {
      parts.push('', 'NOTE: you are answering in a web chat. You cannot open or change files. Anything you need from a file is in this message. Still use the BRAIN: lines so your work is saved.');
    }
    parts.push('', this.userBlock(userText, attachments));
    return parts.join('\n');
  }

  // Text sent to the CLI for one chat turn: brain, chat history, files, request.
  userBlock(text, attachments) {
    const parts = [];
    if (attachments && attachments.length) {
      parts.push('=== ATTACHED FILES (open and use them) ===', ...attachments.map((f) => `- ${f}`), '');
    }
    parts.push('=== USER REQUEST ===', text);
    return parts.join('\n');
  }

  prepare(agent, thread, text) {
    if (getProvider(agent.provider).web) return { text, label: null };
    const profileDir = path.join(this.dataDir, 'profiles', agent.id);
    fs.mkdirSync(profileDir, { recursive: true });
    syncShared(agent, profileDir);
    if (!String(text).startsWith('/')) return { text, label: null };
    const x = expandSlash(agent, text, scan(agent, profileDir, thread.workspace).items);
    return x || { text, label: null };
  }

  send({ threadId, agentId, text, attachments = [], model, effort, approval }) {
    const cfg = this.getConfig();
    const agent = cfg.agents.find((a) => a.id === agentId);
    if (!agent) throw new Error('Pick an agent first.');
    const thread = this.thread(threadId);
    if (!thread) throw new Error('Chat not found.');
    if (this.busy(agentId, threadId)) throw new Error(getProvider(agent.provider).web ? `${agent.name} is answering in another chat. Wait, stop it, or pick another account.` : `${agent.name} is still working in this chat. Wait, stop it, or pick another account.`);
    const provider = getProvider(agent.provider);
    const files = (attachments || []).filter((f) => typeof f === 'string' && fs.existsSync(f));

    const userMsg = { id: uid('m_'), role: 'user', text, t: Date.now(), to: agentId, toName: agent.name, attachments: files };
    thread.messages.push(userMsg);
    if (thread.title === 'New chat') thread.title = titleFrom(text);
    const prevAgent = thread.agentId;
    thread.agentId = agentId;
    thread.updated = Date.now();

    const msg = this.newAssistant(agent, {
      handover: prevAgent && prevAgent !== agentId ? (cfg.agents.find((a) => a.id === prevAgent) || {}).name || 'another agent' : null,
    });
    thread.messages.push(msg);
    this.saveThreads();
    this.emit('thread', thread);

    const x = this.prepare(agent, thread, text);
    if (x.label) userMsg.command = x.label;
    const resumeId = provider.supportsResume ? thread.sessions[agentId] : null;
    let ask = x.text;
    let promptFiles = files;
    if (provider.web && files.length) {
      // Web chats cannot open files, so text files go in the message itself.
      const parts = files.map((f) => {
        if (IMG_RE.test(f)) return `[Image not sent to a web chat: ${path.basename(f)}]`;
        try {
          const st = fs.statSync(f);
          const body = fs.readFileSync(f, 'utf8').slice(0, 40000);
          return `--- FILE ${path.basename(f)}${st.size > 40000 ? ' (first 40k chars)' : ''} ---\n${body}`;
        } catch { return `[Could not read ${path.basename(f)}]`; }
      });
      ask = `${x.text}\n\n${parts.join('\n\n')}`;
      promptFiles = [];
    }
    const prompt = this.buildPrompt(agent, thread, ask, resumeId, promptFiles);
    const appr = ['safe', 'auto_edit', 'full'].includes(approval) ? approval : undefined;
    this.startRun(agent, thread, msg, prompt, { resumeId, model, effort, approval: appr, images: files.filter((f) => IMG_RE.test(f)), task: text });
    return { ok: true, msgId: msg.id };
  }

  newAssistant(agent, extra = {}) {
    return {
      id: uid('m_'), role: 'assistant', agentId: agent.id, agentName: agent.name, color: agent.color, provider: agent.provider,
      t: Date.now(), text: '', thinking: '', steps: [], brain: [], status: 'running', error: '', ...extra,
    };
  }

  // True when this account cannot take a new turn now. A web chat runs one turn at a time.
  // A CLI account is only busy in a chat where it is already running (same session).
  busy(agentId, threadId) {
    const agent = this.getConfig().agents.find((a) => a.id === agentId);
    const runs = this.runsOf(agentId);
    if (!runs.length) return false;
    if (!agent || getProvider(agent.provider).web || !threadId) return true;
    return runs.some((r) => r.threadId === threadId);
  }

  // Runs one CLI turn. Resolves with the finished message.
  startRun(agent, thread, msg, prompt, opts = {}) {
    const provider = getProvider(agent.provider);
    const done = new Promise((resolve) => this.waiters.set(msg.id, resolve));
    const style = [styleNote((this.getConfig().settings || {}).caveman), FINISH_NOTE, provider.web ? '' : SERVER_NOTE].filter(Boolean).join('\n');
    prompt = provider.web ? `${prompt}\n\n${style}` : `${style}\n\n${prompt}`;
    if (provider.web) { this.startWeb(agent, thread, msg, prompt, opts); return done; }
    const threadId = thread.id;
    const run = { ...agent, model: opts.model || agent.model, approval: opts.approval || agent.approval };
    if (run.model && !msg.model) msg.model = run.model;
    const gh = this.githubEnv();
    if (gh && gh.note) prompt = `${gh.note}\n\n${prompt}`;
    const profileDir = path.join(this.dataDir, 'profiles', agent.id);
    fs.mkdirSync(profileDir, { recursive: true });
    let promptFile = null;
    if (provider.promptFile) {
      promptFile = path.join(profileDir, `prompt-${msg.id}.md`);
      fs.writeFileSync(promptFile, prompt);
    }
    const args = provider.buildArgs(run, { resumeId: opts.resumeId, effort: opts.effort, images: opts.images || [], github: !!gh, promptFile });
    // cloudEnv: the one login Hivemind in Colab gave this account (its own token or key).
    const env = { ...process.env, ...provider.profileEnv(agent, profileDir), ...(agent.cloudEnv || {}), ...((gh && gh.env) || {}), HIVEMIND_AGENT: agent.name };
    const cli = provider.resolveCli ? provider.resolveCli(agent.cliPath || provider.defaultCli) : (agent.cliPath || provider.defaultCli);
    const wsDir = this.wsPath(thread.workspace);
    const cwd = wsDir && fs.existsSync(wsDir) ? wsDir : require('os').homedir();
    const text = opts.task || msg.taskTitle || '';

    const live = (this.live[agent.id] = {
      state: 'working', agentId: agent.id, task: short(text, 200), threadId, startedAt: Date.now(), lastLine: 'starting…', touched: [], msg,
      usage: { input: 0, output: 0, cost: 0 }, gotDone: false, stderr: '', raw: '', promptFile,
    });
    this.runs.set(msg.id, live);
    this.brain.log(agent.name, `started in ${cwd}: "${short(text, 140)}"`);
    this.term(agent, threadId, 'info', `Started in ${cwd}`);
    this.term(agent, threadId, 'log', `${cli} ${args.join(' ')}`);
    this.pushStatus();

    let child;
    try {
      child = spawn(IS_WIN ? quoteCmd(cli) : cli, args, { cwd, env, shell: IS_WIN, windowsHide: true });
    } catch (e) {
      this.finish(agent, thread, msg, `Could not start "${cli}": ${e.message}`);
      return done;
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
    const payload = promptFile ? '' : provider.stdinPayload ? provider.stdinPayload(prompt) : prompt;
    if (provider.keepStdinOpen) {
      // Stream-input CLIs end the session when stdin closes, so close it after the turn's result.
      child.stdin.write(payload);
      live.endInput = () => { try { child.stdin.end(); } catch {} };
    } else child.stdin.end(payload);
    return done;
  }

  // One turn in a web chat (Gemini app or ChatGPT app), typed into the real page.
  async startWeb(agent, thread, msg, prompt, opts) {
    const text = opts.task || msg.taskTitle || '';
    const live = (this.live[agent.id] = {
      state: 'working', agentId: agent.id, task: short(text, 200), threadId: thread.id, startedAt: Date.now(), lastLine: 'opening the chat…', touched: [], msg,
      usage: { input: 0, output: 0, cost: 0 }, web: true,
    });
    this.runs.set(msg.id, live);
    this.brain.log(agent.name, `started a web chat turn: "${short(text, 140)}"`);
    this.term(agent, thread.id, 'info', `Sending to ${getProvider(agent.provider).label}`);
    this.pushStatus();
    if (!this.web) return this.finish(agent, thread, msg, 'Web chats are not available here.');
    let pushTimer = null;
    let r;
    try {
      r = await this.web.run(agent, {
        prompt,
        resumeUrl: opts.resumeId || null,
        onText: (t) => {
          msg.text = t;
          live.lastLine = short(t.trim().split('\n').pop(), 140);
          if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; this.emit('msg', { threadId: thread.id, msg }); this.pushStatusSoon(); }, 120);
        },
        onStatus: (s) => { live.lastLine = s; msg.note = s; this.emit('msg', { threadId: thread.id, msg }); this.pushStatusSoon(); },
      });
    } catch (e) {
      r = { error: e.message || String(e) };
    }
    clearTimeout(pushTimer);
    delete msg.note;
    if (r.text != null) msg.text = r.text;
    if (r.url) thread.sessions[agent.id] = r.url;
    if (r.sent) this.usage.notePrompt(agent);
    if (r.limited) {
      this.usage.setLimit(agent.id, { source: 'web', status: 'rejected', message: short(r.limited, 300) });
      live.limited = true;
      if (!r.error) r.error = r.limited;
    }
    this.finish(agent, thread, msg, live.stopped ? 'Stopped by you.' : r.error || '');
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
        msg.steps.push({ type: 'tool', id: ev.id || uid(), name: ev.name, detail: ev.detail, output: null, ...(ev.touched && ev.touched.length ? { files: ev.touched.slice(0, 6) } : {}) });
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
          const expo = findExpo(ev.text);
          if (expo) this.setExpo(thread.id, expo, msg.agentName || agent.name);
          if (step.type === 'command') this.term(agent, thread.id, ev.isError ? 'error' : 'output', ev.text);
        }
        break;
      }
      case 'usage':
        live.usage.input += ev.usage.input;
        live.usage.output += ev.usage.output;
        live.usage.cached = (live.usage.cached || 0) + (ev.usage.cached || 0);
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
      case 'done': {
        const expo = findExpo(msg.text);
        if (expo) this.setExpo(thread.id, expo, msg.agentName || agent.name);
      }
        live.gotDone = true;
        if (live.endInput) live.endInput();
        if (ev.sessionId) thread.sessions[agent.id] = ev.sessionId;
        if (ev.usage) live.usage = { input: ev.usage.input || live.usage.input, output: ev.usage.output || live.usage.output, cached: ev.usage.cached || live.usage.cached || 0, cost: ev.cost || 0 };
        if (ev.isError) live.doneError = friendlyError(ev.errorText) || ev.errorText || 'The agent reported an error.';
        break;
    }
    this.pushStatusSoon();
  }

  // The Expo Go link for a chat, from a dev server's output or a reply. url '' clears it.
  setExpo(threadId, url, from = '') {
    const t = this.thread(threadId);
    if (!t) return;
    const cur = t.expo && t.expo.url;
    if (!url && !cur) return;
    if (url && url === cur) return;
    t.expo = url ? { url, from: String(from || '').slice(0, 60), at: Date.now() } : null;
    this.saveThreads();
    this.emit('expo', { threadId, expo: t.expo });
  }

  pushStatusSoon() {
    if (this._st) return;
    this._st = setTimeout(() => { this._st = null; this.pushStatus(); }, 250);
  }

  finish(agent, thread, msg, err) {
    const live = this.runs.get(msg.id) || this.live[agent.id] || {};
    live.state = 'ended';
    this.runs.delete(msg.id);
    // Pull BRAIN:* lines out of the answer and write them into the brain.
    const { text, applied } = this.brain.applyMarkers(msg.text, agent.name);
    msg.text = text;
    msg.brain = applied;
    msg.usage = live.usage;
    msg.ms = Date.now() - msg.t;
    if (!msg.model && agent.model) msg.model = agent.model;
    if (live.promptFile) try { fs.rmSync(live.promptFile, { force: true }); } catch {}
    if (live.usage && (live.usage.input || live.usage.output)) this.usage.record(agent.id, live.usage);

    if (err) {
      msg.status = 'error';
      msg.error = err;
      const limited = !!live.limited || LIMIT_RE.test(err) || LIMIT_RE.test(live.stderr || '');
      if (limited) this.usage.setLimit(agent.id, { source: 'error', status: 'rejected', message: short(err, 300) });
      // A resume id that fails once is likely stale. Start fresh next time.
      if (thread.sessions[agent.id] && /session|resume|conversation/i.test(err)) delete thread.sessions[agent.id];
      this.brain.log(agent.name, `failed: ${short(err, 160)}`);
      this.live[agent.id] = this.runsOf(agent.id).pop() || { state: limited ? 'limited' : 'error', lastError: err, lastLine: short(err, 140) };
    } else {
      msg.status = 'done';
      const lim = this.usage.data.limits[agent.id];
      if (lim && (lim.source === 'error' || lim.source === 'web')) this.usage.clearLimit(agent.id);
      this.brain.log(agent.name, `finished: ${short((text || '').replace(/\s+/g, ' '), 160) || '(no text)'}`);
      this.live[agent.id] = this.runsOf(agent.id).pop() || { state: 'idle', lastLine: short((text || '').split('\n').filter((l) => l.trim() && !/^\s*(```|BRAIN:)/.test(l)).pop() || '', 140) };
    }
    this.term(agent, thread.id, err ? 'error' : 'info', err || `Finished in ${Math.max(1, Math.round(msg.ms / 1000))}s`);
    thread.updated = Date.now();
    this.saveThreads();
    this.emit('msg', { threadId: thread.id, msg });
    this.emit('thread', thread);
    if (applied.length) this.emit('brain');
    this.pushStatus();
    this.emit('finished', agent.id);
    const w = this.waiters.get(msg.id);
    if (w) { this.waiters.delete(msg.id); w(msg); }
  }

  stopRun(l) {
    if (!l || l.state !== 'working') return;
    l.stopped = true;
    if (l.web) { if (this.web) this.web.stop(l.agentId); return; }
    if (l.child) killTree(l.child);
  }

  // Stops an account's runs: in one chat when threadId is given, else everywhere.
  stop(agentId, threadId) {
    for (const l of this.runsOf(agentId)) if (!threadId || l.threadId === threadId) this.stopRun(l);
  }

  stopThread(threadId) {
    for (const l of [...this.runs.values()]) if (l.threadId === threadId) this.stopRun(l);
  }

  stopAll() {
    this.team.stopAll();
    for (const l of [...this.runs.values()]) this.stopRun(l);
  }
}

module.exports = { Hub, IS_WIN, quoteCmd };
