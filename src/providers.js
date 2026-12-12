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

function toolDetail(input) {
  if (!input || typeof input !== 'object') return short(input);
  return short(
    input.file_path || input.path || input.absolute_path || input.pattern ||
    input.url || input.query || input.description || input.prompt || input
  );
}

function touchedFrom(input) {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const k of ['file_path', 'path', 'absolute_path', 'notebook_path']) {
    if (typeof input[k] === 'string') out.push(input[k]);
  }
  return out;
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
  buildArgs(agent, { resumeId }) {
    const mode = { safe: 'default', auto_edit: 'acceptEdits', full: 'bypassPermissions' }[agent.approval] || 'acceptEdits';
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', mode];
    if (agent.model) args.push('--model', agent.model);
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
          },
          cost: obj.total_cost_usd || 0,
        });
        break;
      }
    }
    return ev;
  },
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
  buildArgs(agent) {
    const args = ['exec', '--json', '--skip-git-repo-check'];
    if (agent.approval === 'safe') args.push('--sandbox', 'read-only');
    else if (agent.approval === 'full') args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('--full-auto');
    if (agent.model) args.push('-m', agent.model);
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
        ev.push({ kind: 'done', usage: { input: (u.input_tokens || 0), output: u.output_tokens || 0 }, cost: 0 });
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
  loginCommand: 'codex login',
  loginHint: 'Finish ChatGPT sign-in in the browser that opens. Then close the window.',
  usageCommand: 'codex',
  usageHint: 'Type /status to see the official plan limits for this account.',
};

// ---------------- Google Gemini CLI ----------------
// Uses your Google account (Google AI Pro / Ultra, the same plan family as Antigravity).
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
  loginCommand: 'gemini',
  loginHint: 'Pick "Login with Google" and finish in the browser. Then type /quit.',
  usageCommand: 'gemini',
  usageHint: 'Type /stats to see usage for this session/account.',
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
  loginCommand: '',
  loginHint: '',
  usageCommand: '',
  usageHint: '',
};

const PROVIDERS = { claude, codex, gemini, custom };

function getProvider(id) {
  return PROVIDERS[id] || custom;
}

module.exports = { PROVIDERS, getProvider, LIMIT_RE, short };
