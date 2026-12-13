// Adapters for each AI CLI. Each adapter knows:
//  - how to build the command line for one headless turn
//  - how to turn one stdout line into UI events
//  - how to open a sign-in console for that account
// Prompt text always goes in on stdin, so no shell quoting problems on Windows.

const LIMIT_RE = /rate.?limit|usage limit|limit reached|quota|resource[_ ]exhausted|too many requests|\b429\b|hit your limit/i;

function short(v, n = 160) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// The one value that says what a tool call was about (a file, a search, a link), never raw JSON.
// Keys are matched without case or underscores, since CLIs spell them differently (Path, file_path).
const DETAIL_KEYS = ['filepath', 'path', 'absolutepath', 'targetfile', 'notebookpath', 'file', 'filename', 'directorypath', 'searchpath',
  'pattern', 'query', 'searchquery', 'url', 'command', 'commandline', 'description', 'title', 'prompt', 'action', 'name'];
const FILE_KEYS = ['filepath', 'path', 'absolutepath', 'targetfile', 'notebookpath', 'file', 'filename'];
const flatKeys = (input) => {
  const m = new Map();
  for (const [k, v] of Object.entries(input)) m.set(k.toLowerCase().replace(/[_-]/g, ''), v);
  return m;
};
function toolDetail(input) {
  if (input == null) return '';
  if (typeof input !== 'object') return short(input);
  const m = flatKeys(input);
  for (const k of DETAIL_KEYS) { const v = m.get(k); if (typeof v === 'string' && v.trim()) return short(v); }
  for (const v of m.values()) if (typeof v === 'string' && v.trim() && v.length < 200) return short(v);
  return '';
}

function touchedFrom(input) {
  if (!input || typeof input !== 'object') return [];
  const m = flatKeys(input);
  const out = [];
  for (const k of FILE_KEYS) if (typeof m.get(k) === 'string') out.push(m.get(k));
  return [...new Set(out)];
}

// ---------------- Claude Code ----------------
const claude = {
  id: 'claude',
  label: 'Claude Code',
  defaultCli: 'claude',
  supportsResume: true,
  profileEnv(agent, profileDir) {
    return agent.useDefaultLogin ? {} : { CLAUDE_CONFIG_DIR: profileDir };
  },
  buildArgs(agent, { resumeId, github, effort } = {}) {
    const mode = { safe: 'default', auto_edit: 'acceptEdits', full: 'bypassPermissions' }[agent.approval] || 'acceptEdits';
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode];
    // Headless runs cannot answer permission prompts, so allow git and gh up front.
    if (github && agent.approval !== 'full') {
      const tools = agent.approval === 'safe' ? 'Bash(git status:*),Bash(git log:*),Bash(git diff:*),Bash(gh pr view:*),Bash(gh issue view:*)' : 'Bash(git:*),Bash(gh:*)';
      args.push('--allowedTools', process.platform === 'win32' ? `"${tools}"` : tools);
    }
    if (agent.model) args.push('--model', agent.model);
    if (effort && /^(low|medium|high|xhigh|max)$/.test(effort)) args.push('--effort', effort);
    if (resumeId) args.push('--resume', resumeId);
    return args;
  },
  parseLine(obj) {
    const ev = [];
    if (!obj || typeof obj !== 'object') return ev;
    switch (obj.type) {
      case 'system':
        if (obj.subtype === 'init') ev.push({ kind: 'session', sessionId: obj.session_id, model: obj.model });
        break;
      case 'assistant': {
        const content = (obj.message && obj.message.content) || [];
        for (const c of content) {
          if (c.type === 'text' && c.text) ev.push({ kind: 'text', text: c.text });
          else if (c.type === 'thinking' && c.thinking) ev.push({ kind: 'thinking', text: c.thinking });
          else if (c.type === 'tool_use') {
            if (c.name === 'Bash' || c.name === 'PowerShell') {
              ev.push({ kind: 'command', id: c.id, command: (c.input && c.input.command) || '' });
            } else {
              ev.push({ kind: 'tool', id: c.id, name: c.name, detail: toolDetail(c.input), touched: touchedFrom(c.input) });
            }
          }
        }
        break;
      }
      case 'user': {
        const content = (obj.message && obj.message.content) || [];
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c.type === 'tool_result') {
              let text = c.content;
              if (Array.isArray(text)) text = text.map((x) => x.text || '').join('\n');
              ev.push({ kind: 'output', id: c.tool_use_id, text: String(text || ''), isError: !!c.is_error });
            }
          }
        }
        break;
      }
      case 'rate_limit_event':
        ev.push({ kind: 'limit', info: obj.rate_limit_info || obj });
        break;
      case 'result': {
        const u = obj.usage || {};
        ev.push({
          kind: 'done',
          sessionId: obj.session_id,
          isError: !!obj.is_error,
          errorText: obj.is_error ? short(obj.result || obj.subtype, 400) : '',
          usage: {
            input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0),
            output: u.output_tokens || 0,
            cached: u.cache_read_input_tokens || 0,
          },
          cost: obj.total_cost_usd || 0,
        });
        break;
      }
    }
    return ev;
  },
  models: ['fable', 'opus', 'sonnet', 'haiku'],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  strengths: 'careful multi-file coding, refactors, architecture and code review',
  loginCommand: 'claude',
  loginHint: 'In the window that opens, type /login and finish sign-in in the browser. Then close it.',
  usageCommand: 'claude',
  usageHint: 'Type /usage to see the official plan limits for this account.',
};

// ---------------- OpenAI Codex CLI ----------------
const codex = {
  id: 'codex',
  label: 'Codex CLI',
  defaultCli: 'codex',
  supportsResume: false, // history is handed over in the prompt instead
  profileEnv(agent, profileDir) {
    return agent.useDefaultLogin ? {} : { CODEX_HOME: profileDir };
  },
  buildArgs(agent, { effort, images = [], github } = {}) {
    const args = ['exec', '--json', '--skip-git-repo-check'];
    if (agent.approval === 'safe') args.push('--sandbox', 'read-only');
    else if (agent.approval === 'full') args.push('--dangerously-bypass-approvals-and-sandbox');
    else {
      args.push('--full-auto');
      // The workspace sandbox blocks the network; git push and gh need it.
      if (github) args.push('-c', 'sandbox_workspace_write.network_access=true');
    }
    if (agent.model) args.push('-m', agent.model);
    if (effort && /^(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/.test(effort)) args.push('-c', `model_reasoning_effort="${effort}"`);
    for (const img of images) args.push('-i', img);
    args.push('-'); // read prompt from stdin
    return args;
  },
  parseLine(obj) {
    const ev = [];
    if (!obj || typeof obj !== 'object') return ev;
    // New event format
    switch (obj.type) {
      case 'thread.started':
        ev.push({ kind: 'session', sessionId: obj.thread_id });
        return ev;
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const it = obj.item || {};
        const done = obj.type === 'item.completed';
        const t = it.type || it.item_type;
        if (t === 'agent_message' && done) ev.push({ kind: 'text', text: it.text || '' });
        else if (t === 'reasoning' && done) ev.push({ kind: 'thinking', text: it.text || '' });
        else if (t === 'command_execution') {
          if (obj.type === 'item.started') ev.push({ kind: 'command', id: it.id, command: it.command || '' });
          if (done) {
            ev.push({ kind: 'command', id: it.id, command: it.command || '', upsert: true });
            ev.push({ kind: 'output', id: it.id, text: it.aggregated_output || '', isError: it.exit_code != null && it.exit_code !== 0 });
          }
        } else if (t === 'file_change' && done) {
          const paths = (it.changes || []).map((c) => c.path);
          ev.push({ kind: 'tool', id: it.id, name: 'Edit', detail: short(paths.join(', ')), touched: paths });
        } else if (t === 'mcp_tool_call' && done) {
          ev.push({ kind: 'tool', id: it.id, name: `${it.server || 'mcp'}.${it.tool || ''}`, detail: '' });
        } else if (t === 'web_search' && done) {
          ev.push({ kind: 'tool', id: it.id, name: 'WebSearch', detail: short(it.query) });
        } else if (t === 'todo_list' && done) {
          ev.push({ kind: 'tool', id: it.id, name: 'Plan', detail: short((it.items || []).map((x) => x.text).join(' · ')) });
        } else if (t === 'error' && done) {
          ev.push({ kind: 'error', text: it.message || 'error' });
        }
        return ev;
      }
      case 'turn.completed': {
        const u = obj.usage || {};
        ev.push({ kind: 'done', usage: { input: (u.input_tokens || 0), output: u.output_tokens || 0, cached: u.cached_input_tokens || 0 }, cost: 0 });
        return ev;
      }
      case 'turn.failed':
        ev.push({ kind: 'done', isError: true, errorText: short((obj.error && obj.error.message) || 'turn failed', 400), usage: { input: 0, output: 0 } });
        return ev;
      case 'error':
        ev.push({ kind: 'error', text: obj.message || 'error' });
        return ev;
    }
    // Older event format: { id, msg: { type, ... } }
    const m = obj.msg;
    if (m && typeof m === 'object') {
      if (m.type === 'agent_message') ev.push({ kind: 'text', text: m.message || '' });
      else if (m.type === 'agent_reasoning') ev.push({ kind: 'thinking', text: m.text || '' });
      else if (m.type === 'exec_command_begin') ev.push({ kind: 'command', id: m.call_id, command: [].concat(m.command || []).join(' ') });
      else if (m.type === 'exec_command_end') ev.push({ kind: 'output', id: m.call_id, text: m.aggregated_output || m.stdout || m.stderr || '', isError: m.exit_code !== 0 });
      else if (m.type === 'token_count' && m.info && m.info.last_token_usage) {
        const u = m.info.last_token_usage;
        ev.push({ kind: 'usage', usage: { input: u.input_tokens || 0, output: u.output_tokens || 0 } });
      } else if (m.type === 'error') ev.push({ kind: 'error', text: m.message || 'error' });
    }
    return ev;
  },
  models: [],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  strengths: 'fast implementation, tests, scripts and debugging',
  loginCommand: 'codex login',
  loginHint: 'Finish ChatGPT sign-in in the browser that opens. Then close the window.',
  usageCommand: 'codex',
  usageHint: 'Type /status to see the official plan limits for this account.',
};

// ---------------- Google Antigravity CLI (agy) ----------------
// Google's replacement for Gemini CLI on personal plans (AI Pro / Ultra).
// Runs one turn with stream-json in and out; the prompt goes in as one JSON line on stdin.
function agyToolCommand(name, p) {
  if (!/command|shell|terminal|bash|exec/i.test(name || '')) return null;
  return p.command || p.CommandLine || p.commandLine || p.cmd || null;
}

// Antigravity's tool names, shown like the other CLIs' (Read, Edit, ...).
const AGY_TOOLS = {
  read_file: 'Read', view_file: 'Read', view_code_item: 'Read', view_file_outline: 'Read',
  edit_file: 'Edit', replace_file_content: 'Edit', multi_replace_file_content: 'Edit', write_to_file: 'Write', create_file: 'Write',
  list_dir: 'List', list_directory: 'List', find_by_name: 'Search', grep_search: 'Search', codebase_search: 'Search',
  search_web: 'WebSearch', read_url_content: 'WebFetch', manage_task: 'Plan', task_boundary: 'Plan',
};
const agyName = (n) => AGY_TOOLS[String(n || '').toLowerCase()] || String(n || 'tool').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const antigravity = {
  id: 'antigravity',
  label: 'Antigravity CLI',
  defaultCli: 'agy',
  supportsResume: true,
  keepStdinOpen: true,
  profileEnv(agent, profileDir) {
    // agy keeps settings under <home>/.gemini. Sign-in may live in the OS keyring, so
    // separate homes are best-effort for extra accounts.
    return agent.useDefaultLogin ? {} : { HOME: profileDir, USERPROFILE: profileDir };
  },
  resolveCli(cli) {
    if (cli !== 'agy' || process.platform !== 'win32' || !process.env.LOCALAPPDATA) return cli;
    const p = require('path').join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    return require('fs').existsSync(p) ? p : cli;
  },
  buildArgs(agent, { resumeId } = {}) {
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (agent.approval === 'full') args.push('--dangerously-skip-permissions');
    else args.push('--mode', agent.approval === 'safe' ? 'plan' : 'accept-edits');
    if (agent.model) args.push('--model', agent.model);
    if (resumeId) args.push('--conversation', resumeId);
    return args;
  },
  stdinPayload(prompt) {
    return JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';
  },
  parseLine(obj) {
    const ev = [];
    if (!obj || typeof obj !== 'object') return ev;
    if (obj.event === 'init') {
      const i = obj.init || {};
      ev.push({ kind: 'session', sessionId: obj.conversation_id, model: i.model });
    } else if (obj.event === 'step_update') {
      const s = obj.step_update || {};
      if (s.subagent_info) return ev;
      const id = `agy-${s.step_index}`;
      if (s.step_type === 'agent_response') {
        if (s.thinking_delta) ev.push({ kind: 'thinking', text: s.thinking_delta });
        if (s.text_delta) ev.push({ kind: 'text', text: s.text_delta, delta: true });
      } else if (s.step_type === 'tool') {
        const t = s.tool_info || {};
        const name = agyName(t.name || s.tool_name);
        const p = t.parameters || {};
        const cmd = agyToolCommand(name, p);
        if (cmd) ev.push({ kind: 'command', id, command: String(cmd) });
        else ev.push({ kind: 'tool', id, name, detail: toolDetail(p), touched: touchedFrom(p) });
        if (s.state === 'DONE' && (t.output != null || t.error)) {
          ev.push({ kind: 'output', id, text: String(t.output != null ? t.output : (t.error && t.error.message) || ''), isError: !!t.error });
        }
      }
    } else if (obj.event === 'result') {
      const r = obj.result || {};
      const u = r.usage || {};
      const bad = r.status && r.status !== 'SUCCESS';
      const errMsg = r.error && (r.error.message || r.error);
      ev.push({
        kind: 'done',
        sessionId: r.conversation_id,
        isError: !!bad,
        errorText: bad ? String(errMsg || `Antigravity ended with status ${r.status}`) : '',
        usage: { input: u.input_tokens || 0, output: (u.output_tokens || 0) + (u.thinking_tokens || 0) },
        cost: 0,
      });
    } else if (obj.event === 'error' || obj.error) {
      ev.push({ kind: 'error', text: String((obj.error && obj.error.message) || obj.message || obj.error) });
    }
    return ev;
  },
  // Shown until `agy models` answers. Gemini models use one quota pool, Claude and GPT models the other.
  models: ['Gemini 3 Pro', 'Gemini 3 Flash', 'Claude Sonnet 5.5', 'Claude Opus 5.5', 'GPT-OSS 120B'],
  efforts: [],
  strengths: 'Gemini, Claude and GPT models with separate quota pools, very large context, UI and web work, research',
  loginCommand: 'agy',
  loginHint: 'Pick Google sign-in and finish in the browser. Then type /quit.',
  usageCommand: 'agy usage',
  usageHint: 'Shows the official Antigravity quota for this account. Type agy and then /usage for more.',
};

// ---------------- Google Gemini CLI ----------------
// Personal Google plans no longer work here (Google moved them to Antigravity CLI).
// Still works with a paid Gemini API key or a Code Assist Standard/Enterprise license.
const gemini = {
  id: 'gemini',
  label: 'Gemini CLI',
  defaultCli: 'gemini',
  supportsResume: false,
  profileEnv(agent, profileDir) {
    // Gemini CLI keeps its login in <home>/.gemini, so give each account its own home.
    return agent.useDefaultLogin ? {} : { HOME: profileDir, USERPROFILE: profileDir };
  },
  buildArgs(agent) {
    const args = [];
    if (!agent.plainOutput) args.push('--output-format', 'stream-json');
    const mode = { safe: 'default', auto_edit: 'auto_edit', full: 'yolo' }[agent.approval] || 'auto_edit';
    args.push('--approval-mode', mode);
    if (agent.model) args.push('-m', agent.model);
    return args;
  },
  parseLine(obj) {
    const ev = [];
    if (!obj || typeof obj !== 'object') return ev;
    switch (obj.type) {
      case 'init':
        ev.push({ kind: 'session', sessionId: obj.session_id, model: obj.model });
        break;
      case 'message':
        if (obj.role === 'assistant' && obj.content) ev.push({ kind: 'text', text: obj.content, delta: !!obj.delta });
        break;
      case 'tool_use': {
        const p = obj.parameters || {};
        if (obj.tool_name === 'run_shell_command') ev.push({ kind: 'command', id: obj.tool_id, command: p.command || '' });
        else ev.push({ kind: 'tool', id: obj.tool_id, name: obj.tool_name, detail: toolDetail(p), touched: touchedFrom(p) });
        break;
      }
      case 'tool_result':
        ev.push({ kind: 'output', id: obj.tool_id, text: String(obj.output || (obj.error && obj.error.message) || ''), isError: obj.status === 'error' });
        break;
      case 'error':
        ev.push({ kind: 'error', text: obj.message || 'error' });
        break;
      case 'result': {
        const s = obj.stats || {};
        ev.push({
          kind: 'done',
          isError: obj.status === 'error',
          errorText: obj.status === 'error' ? short((obj.error && obj.error.message) || 'error', 400) : '',
          usage: { input: s.input_tokens || s.input || 0, output: s.output_tokens || s.output || 0 },
          cost: 0,
        });
        break;
      }
    }
    return ev;
  },
  models: [],
  efforts: [],
  strengths: 'large context reading and summaries',
  loginCommand: 'gemini',
  loginHint: 'Pick "Login with Google" and finish in the browser. Then type /quit.',
  usageCommand: 'gemini',
  usageHint: 'Type /stats to see usage for this session/account.',
};

// ---------------- GitHub Copilot CLI ----------------
// Uses a Copilot plan. Non-interactive mode takes the prompt as an argument, so Hivemind writes
// the full prompt to a file and points Copilot at it (long prompts break Windows command lines).
const copilot = {
  id: 'copilot',
  label: 'GitHub Copilot CLI',
  defaultCli: 'copilot',
  supportsResume: false,
  plainText: true,
  promptFile: true,
  profileEnv(agent, profileDir) {
    // Copilot keeps its sign-in under ~/.copilot. Separate homes give separate logins.
    return agent.useDefaultLogin ? {} : { HOME: profileDir, USERPROFILE: profileDir, XDG_CONFIG_HOME: profileDir };
  },
  buildArgs(agent, { promptFile, github, effort } = {}) {
    const ask = `Your full instructions are in the file ${promptFile}. Read that file first, then do what it says.`;
    const q = (s) => (process.platform === 'win32' ? `"${s}"` : s);
    const args = ['-p', q(ask)];
    if (agent.approval === 'full') args.push('--allow-all-tools');
    else if (agent.approval === 'auto_edit') {
      args.push('--allow-tool', 'write');
      if (github) args.push('--allow-tool', q('shell(git)'), '--allow-tool', q('shell(gh)'));
    }
    if (agent.model) args.push('--model', agent.model);
    if (effort && /^(none|minimal|low|medium|high|xhigh|max)$/.test(effort)) args.push('--reasoning-effort', effort);
    return args;
  },
  parseLine() { return []; },
  models: ['auto', 'claude-sonnet-5.5', 'gpt-6.2-sol'],
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  strengths: 'GitHub work: issues, pull requests, Actions, and code changes that end in a PR',
  loginCommand: 'copilot',
  loginHint: 'Type /login and finish GitHub sign-in in the browser. Then type /exit.',
  usageCommand: 'copilot',
  usageHint: 'Type /usage to see what this session used.',
};

// ---------------- Any other CLI ----------------
// Prompt goes in on stdin, stdout is shown as the answer.
const custom = {
  id: 'custom',
  label: 'Custom CLI',
  defaultCli: '',
  supportsResume: false,
  plainText: true,
  profileEnv() { return {}; },
  buildArgs(agent) {
    return (agent.extraArgs || '').split(/\s+/).filter(Boolean);
  },
  parseLine() { return []; },
  models: [],
  efforts: [],
  strengths: 'general help',
  loginCommand: '',
  loginHint: '',
  usageCommand: '',
  usageHint: '',
};

// ---------------- Web chat apps ----------------
// The normal Gemini and ChatGPT chat sites, signed in inside Hivemind. No CLI: main.js drives
// the page (webapps.js). They have no file access, so they get writing, research and review work.
function webProvider(id, label, site, strengths, hint) {
  return {
    id, label, web: true, site, defaultCli: '', supportsResume: true,
    profileEnv() { return {}; },
    buildArgs() { return []; },
    parseLine() { return []; },
    models: [], efforts: [], strengths,
    loginCommand: '', loginHint: hint, usageCommand: '', usageHint: '',
  };
}
const geminiWeb = webProvider('gemini-web', 'Gemini app', 'gemini',
  'research, writing, ideas, long documents and second opinions (web chat, cannot open or edit files)',
  'Choose Sign in. A small window opens once for your Google account.');
const chatgptWeb = webProvider('chatgpt-web', 'ChatGPT app', 'chatgpt',
  'writing, research, ideas, explanations and reviews (web chat, cannot open or edit files)',
  'Choose Sign in. A small window opens once for your OpenAI account.');

const PROVIDERS = { claude, codex, antigravity, gemini, copilot, 'gemini-web': geminiWeb, 'chatgpt-web': chatgptWeb, custom };

// Stderr lines that are never the real problem.
const NOISE_RE = /256-color|YOLO mode is enabled|Ripgrep is not available|Loaded cached credentials|DeprecationWarning|ExperimentalWarning|--trace-deprecation|^\s*at .+\(.+:\d+:\d+\)$/i;

function cleanOutput(text) {
  return String(text || '').split(/\r?\n/).filter((l) => l.trim() && !NOISE_RE.test(l)).join('\n').trim();
}

// Turns known CLI failures into a short, clear message. Returns null if unknown.
function friendlyError(text) {
  const t = String(text || '');
  if (/no longer supported for Gemini Code Assist|migrate to the Antigravity/i.test(t)) {
    return 'Google ended Gemini CLI for personal Google plans. Add this Google account as an Antigravity CLI account instead (Accounts → Add account → Antigravity CLI). Gemini CLI still works with a paid Gemini API key.';
  }
  if (/authentication required|not (signed|logged) in|please (log|sign) ?in|run .*\/login|invalid api key|unauthorized/i.test(t)) {
    return 'This account is not signed in. Open Accounts and choose Sign in.';
  }
  return null;
}

function getProvider(id) {
  return PROVIDERS[id] || custom;
}

// Steps saved by older versions can hold a raw tool name and its JSON input
// ("read_file {\"Path\":…}"). Show them like new ones: "Read _layout.tsx".
function tidyStep(s) {
  if (!s || s.type === 'command' || typeof s.name !== 'string') return s;
  let { name, detail } = s;
  if (AGY_TOOLS[name.toLowerCase()]) name = AGY_TOOLS[name.toLowerCase()];
  if (typeof detail === 'string' && /^\s*[{[]/.test(detail)) {
    try { detail = toolDetail(JSON.parse(detail)) || ''; } catch { detail = toolDetail({ v: detail.replace(/^[{\s"]+[A-Za-z_]+"?\s*:\s*"?/, '').replace(/["}\s]+$/, '').replace(/\\\\/g, '\\') }) || ''; }
  }
  return name === s.name && detail === s.detail ? s : { ...s, name, detail };
}

// A chat's name from its first message: plain words, no markdown, and not the
// "You are a senior engineer…" line that many prompts open with.
function titleFrom(text) {
  const plain = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = plain.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  const lead = /^(you are|you're|act as|as an? |hi\b|hey\b|hello\b|please\b|i want you)/i;
  const pick = parts.find((x) => !lead.test(x)) || parts[0] || plain || 'New chat';
  const one = pick.replace(/[.!?]+$/, '');
  if (one.length <= 48) return one;
  const cut = one.slice(0, 48);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 24 ? cut.lastIndexOf(' ') : 48)}…`;
}

module.exports = { PROVIDERS, getProvider, LIMIT_RE, short, cleanOutput, friendlyError, toolDetail, tidyStep, titleFrom };
