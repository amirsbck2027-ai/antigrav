// Makes every account work like the real app: same skills, slash commands, subagents,
// plugins, MCP servers and memory files the user set up for that CLI.
//
// Extra accounts run with their own sign-in folder. Without help they would start empty,
// so before each run we link the shared parts of the main install into the account's
// folder (directory junctions on Windows, no admin rights needed) and copy small files.
// Sign-in files are never shared.

const fs = require('fs');
const os = require('os');
const path = require('path');

const home = () => os.homedir();

// Where each CLI keeps its things, for the main install and for one account.
function roots(agent, profileDir, env = process.env) {
  const h = home();
  if (agent.provider === 'claude') {
    const main = env.CLAUDE_CONFIG_DIR || path.join(h, '.claude');
    const own = agent.useDefaultLogin ? main : profileDir;
    // ~/.claude.json sits next to ~/.claude for the main install, inside the folder otherwise.
    const mainJson = env.CLAUDE_CONFIG_DIR ? path.join(main, '.claude.json') : path.join(h, '.claude.json');
    const ownJson = agent.useDefaultLogin ? mainJson : path.join(profileDir, '.claude.json');
    return { main, own, mainJson, ownJson };
  }
  if (agent.provider === 'codex') {
    const main = env.CODEX_HOME || path.join(h, '.codex');
    return { main, own: agent.useDefaultLogin ? main : profileDir };
  }
  if (agent.provider === 'antigravity' || agent.provider === 'gemini') {
    // These accounts get their own home folder, so the CLI's folder is <home>/.gemini.
    const main = path.join(h, '.gemini');
    return { main, own: agent.useDefaultLogin ? main : path.join(profileDir, '.gemini'), mainHome: h, ownHome: agent.useDefaultLogin ? h : profileDir };
  }
  return null;
}

// What gets shared. Never the sign-in files.
const SHARE = {
  claude: { dirs: ['skills', 'commands', 'agents', 'plugins', 'output-styles'], files: ['CLAUDE.md', 'settings.json'] },
  codex: { dirs: ['skills', 'prompts', 'rules'], files: ['AGENTS.md'] },
  antigravity: { dirs: ['antigravity/skills', 'antigravity/global_workflows', 'skills'], files: ['GEMINI.md', 'antigravity/mcp_config.json', 'settings.json'] },
  gemini: { dirs: ['extensions', 'commands', 'skills'], files: ['GEMINI.md', 'settings.json'] },
};

const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

function linkDir(src, dst) {
  if (!fs.existsSync(src) || exists(dst)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

// Copies a small file when the account has none, or when its copy came from us and the
// main one changed. A file the account edited itself is left alone.
function copyFile(src, dst, stamps, key) {
  let st;
  try { st = fs.statSync(src); } catch { return false; }
  if (!st.isFile() || st.size > 512 * 1024) return false;
  const ours = stamps[key];
  if (exists(dst)) {
    const dm = fs.statSync(dst).mtimeMs;
    if (!ours || Math.abs(dm - ours.dst) > 2000 || ours.src === st.mtimeMs) return false;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  stamps[key] = { src: st.mtimeMs, dst: fs.statSync(dst).mtimeMs };
  return true;
}

// Adds MCP servers from the main ~/.claude.json to the account's file. Account entries win.
function mergeClaudeMcp(mainJson, ownJson) {
  if (!fs.existsSync(ownJson) || !fs.existsSync(mainJson)) return false;
  let a;
  let b;
  try {
    a = JSON.parse(fs.readFileSync(mainJson, 'utf8'));
    b = JSON.parse(fs.readFileSync(ownJson, 'utf8'));
  } catch {
    return false;
  }
  const add = Object.entries(a.mcpServers || {}).filter(([k]) => !(b.mcpServers || {})[k]);
  if (!add.length) return false;
  b.mcpServers = { ...(b.mcpServers || {}), ...Object.fromEntries(add) };
  fs.writeFileSync(ownJson, JSON.stringify(b, null, 2));
  return true;
}

// Adds [mcp_servers.*] tables (and anything nested under them) the account's config.toml lacks.
function mergeCodexToml(mainToml, ownToml) {
  if (!fs.existsSync(mainToml)) return false;
  if (!fs.existsSync(ownToml)) {
    fs.mkdirSync(path.dirname(ownToml), { recursive: true });
    fs.copyFileSync(mainToml, ownToml);
    return true;
  }
  const main = fs.readFileSync(mainToml, 'utf8');
  const own = fs.readFileSync(ownToml, 'utf8');
  const blocks = [];
  let cur = null;
  for (const line of main.split(/\r?\n/)) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (h) {
      cur = /^mcp_servers\./.test(h[1].trim()) ? { name: h[1].trim(), lines: [line] } : null;
      if (cur) blocks.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  const missing = blocks.filter((b) => !own.includes(`[${b.name}]`));
  if (!missing.length) return false;
  fs.appendFileSync(ownToml, '\n' + missing.map((b) => b.lines.join('\n').trimEnd()).join('\n\n') + '\n');
  return true;
}

// Run before each turn and before sign-in. Cheap when nothing changed.
function syncShared(agent, profileDir, env = process.env) {
  if (agent.useDefaultLogin || agent.shareSetup === false) return [];
  const r = roots(agent, profileDir, env);
  const spec = SHARE[agent.provider];
  if (!r || !spec) return [];
  const done = [];
  const stampFile = path.join(profileDir, '.hivemind-share.json');
  let stamps = {};
  try { stamps = JSON.parse(fs.readFileSync(stampFile, 'utf8')); } catch {}
  try {
    for (const d of spec.dirs) if (linkDir(path.join(r.main, d), path.join(r.own, d))) done.push(d);
    for (const f of spec.files) if (copyFile(path.join(r.main, f), path.join(r.own, f), stamps, f)) done.push(f);
    if (agent.provider === 'claude' && mergeClaudeMcp(r.mainJson, r.ownJson)) done.push('mcpServers');
    if (agent.provider === 'codex' && mergeCodexToml(path.join(r.main, 'config.toml'), path.join(r.own, 'config.toml'))) done.push('config.toml');
    if (r.ownHome) {
      // These accounts get their own home, so git and tools still need the user's git identity.
      if (copyFile(path.join(r.mainHome, '.gitconfig'), path.join(r.ownHome, '.gitconfig'), stamps, '.gitconfig')) done.push('.gitconfig');
      for (const d of ['.agents/skills']) if (linkDir(path.join(r.mainHome, d), path.join(r.ownHome, d))) done.push(d);
    }
    fs.writeFileSync(stampFile, JSON.stringify(stamps));
  } catch {}
  return done;
}

// ---------------- scanning ----------------
function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([\w-]+):\s*(.*)$/.exec(line);
      if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
    }
  }
  out.body = m ? text.slice(m[0].length).trim() : text.trim();
  return out;
}

function firstLine(body) {
  return (body.split(/\r?\n/).find((l) => l.trim() && !/^#/.test(l)) || body.split(/\r?\n/)[0] || '').trim().slice(0, 160);
}

function readSafe(f, max = 64 * 1024) {
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
}

function listDir(d) {
  try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; }
}

// skills/<name>/SKILL.md
function scanSkills(dir, source, prefix = '') {
  const out = [];
  for (const e of listDir(dir)) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const file = path.join(dir, e.name, 'SKILL.md');
    const text = readSafe(file);
    if (text == null) continue;
    const fm = frontmatter(text);
    out.push({ kind: 'skill', name: prefix + (fm.name || e.name), desc: (fm.description || firstLine(fm.body)).slice(0, 200), source, file });
  }
  return out;
}

// commands/**/*.md, names use ':' for sub folders like Claude Code does.
function scanCommands(dir, source, kind = 'command', prefix = '', depth = 0) {
  const out = [];
  for (const e of listDir(dir)) {
    const p = path.join(dir, e.name);
    if ((e.isDirectory() || e.isSymbolicLink()) && depth < 2 && !e.name.endsWith('.md')) {
      out.push(...scanCommands(p, source, kind, `${prefix}${e.name}:`, depth + 1));
    } else if (e.name.endsWith('.md')) {
      const text = readSafe(p);
      if (text == null) continue;
      const fm = frontmatter(text);
      out.push({ kind, name: prefix + e.name.replace(/\.md$/, ''), desc: (fm.description || firstLine(fm.body)).slice(0, 200), source, file: p, args: fm['argument-hint'] || '' });
    }
  }
  return out;
}

function mcpFromJson(file, source, key = 'mcpServers') {
  const text = readSafe(file, 4 * 1024 * 1024);
  if (!text) return [];
  try {
    const j = JSON.parse(text);
    return Object.entries(j[key] || {}).map(([name, v]) => ({ kind: 'mcp', name, desc: (v && (v.url || v.command || v.type)) || '', source }));
  } catch {
    return [];
  }
}

function mcpFromToml(file, source) {
  const text = readSafe(file, 1024 * 1024);
  if (!text) return [];
  const names = new Set();
  for (const m of text.matchAll(/^\s*\[mcp_servers\.("?)([^\].".]+)\1\s*\]/gm)) names.add(m[2]);
  return [...names].map((name) => ({ kind: 'mcp', name, desc: '', source }));
}

function claudePlugins(dir) {
  const out = [];
  const file = path.join(dir, 'plugins', 'installed_plugins.json');
  const text = readSafe(file, 2 * 1024 * 1024);
  if (!text) return out;
  let j;
  try { j = JSON.parse(text); } catch { return out; }
  const map = j.plugins || j;
  for (const [key, val] of Object.entries(map || {})) {
    const entry = Array.isArray(val) ? val[0] : val;
    const name = key.split('@')[0];
    out.push({ kind: 'plugin', name, desc: key, source: 'plugin' });
    const at = entry && (entry.installPath || entry.path);
    if (at && fs.existsSync(at)) {
      out.push(...scanSkills(path.join(at, 'skills'), `plugin ${name}`, `${name}:`));
      out.push(...scanCommands(path.join(at, 'commands'), `plugin ${name}`, 'command', `${name}:`));
      out.push(...scanCommands(path.join(at, 'agents'), `plugin ${name}`, 'agent', `${name}:`));
    }
  }
  return out;
}

function memoryFiles(list) {
  return list.filter((f) => fs.existsSync(f)).map((f) => ({ kind: 'memory', name: path.basename(f), desc: f, source: 'memory' }));
}

// Everything this account can use, from its own folder, the shared main install and the project.
function scan(agent, profileDir, workspace, env = process.env) {
  const r = roots(agent, profileDir, env);
  if (!r) return { items: [] };
  const share = !agent.useDefaultLogin && agent.shareSetup !== false;
  const dirs = [...new Set([r.own, ...(share ? [r.main] : [])])];
  const ws = workspace && fs.existsSync(workspace) ? workspace : null;
  const items = [];
  if (agent.provider === 'claude') {
    for (const d of dirs) {
      items.push(...scanSkills(path.join(d, 'skills'), 'personal'), ...scanCommands(path.join(d, 'commands'), 'personal'),
        ...scanCommands(path.join(d, 'agents'), 'personal', 'agent'), ...claudePlugins(d));
    }
    items.push(...mcpFromJson(r.ownJson, 'personal'));
    if (share) items.push(...mcpFromJson(r.mainJson, 'personal'));
    if (ws) {
      items.push(...scanSkills(path.join(ws, '.claude', 'skills'), 'project'), ...scanCommands(path.join(ws, '.claude', 'commands'), 'project'),
        ...scanCommands(path.join(ws, '.claude', 'agents'), 'project', 'agent'), ...mcpFromJson(path.join(ws, '.mcp.json'), 'project'));
    }
    items.push(...memoryFiles([path.join(r.own, 'CLAUDE.md'), ...(ws ? [path.join(ws, 'CLAUDE.md'), path.join(ws, '.claude', 'CLAUDE.md')] : [])]));
  } else if (agent.provider === 'codex') {
    for (const d of dirs) {
      items.push(...scanSkills(path.join(d, 'skills'), 'personal'), ...scanCommands(path.join(d, 'prompts'), 'personal'), ...mcpFromToml(path.join(d, 'config.toml'), 'personal'));
    }
    items.push(...scanSkills(path.join(home(), '.agents', 'skills'), 'personal'));
    if (ws) items.push(...scanSkills(path.join(ws, '.codex', 'skills'), 'project'), ...scanSkills(path.join(ws, '.agents', 'skills'), 'project'));
    items.push(...memoryFiles([path.join(r.own, 'AGENTS.md'), ...(ws ? [path.join(ws, 'AGENTS.md')] : [])]));
  } else {
    for (const d of dirs) {
      items.push(...scanSkills(path.join(d, 'antigravity', 'skills'), 'personal'), ...scanSkills(path.join(d, 'skills'), 'personal'),
        ...scanCommands(path.join(d, 'antigravity', 'global_workflows'), 'personal', 'workflow'), ...scanCommands(path.join(d, 'commands'), 'personal'),
        ...mcpFromJson(path.join(d, 'antigravity', 'mcp_config.json'), 'personal'), ...mcpFromJson(path.join(d, 'settings.json'), 'personal'));
    }
    items.push(...scanSkills(path.join(home(), '.agents', 'skills'), 'personal'));
    if (ws) {
      for (const base of ['.agent', '.agents', '.gemini']) {
        items.push(...scanSkills(path.join(ws, base, 'skills'), 'project'), ...scanCommands(path.join(ws, base, 'workflows'), 'project', 'workflow'));
      }
    }
    items.push(...memoryFiles([path.join(r.own, 'GEMINI.md'), ...(ws ? [path.join(ws, 'GEMINI.md'), path.join(ws, 'AGENTS.md')] : [])]));
  }
  // Same name from two places: keep the first (account or project beats main install).
  const seen = new Set();
  const uniq = items.filter((it) => {
    const k = `${it.kind}:${it.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { items: uniq, shared: share };
}

// Turns "/name args" into a prompt that works in headless mode for every CLI.
// Command and workflow files are expanded here; skills are named so the CLI loads them.
function expandSlash(agent, text, items) {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(String(text).trim());
  if (!m) return null;
  const name = m[1];
  const args = (m[2] || '').trim();
  const it = items.find((x) => x.name === name && ['command', 'workflow', 'skill', 'agent'].includes(x.kind)) ||
    items.find((x) => x.name.split(':').pop() === name && ['command', 'workflow', 'skill', 'agent'].includes(x.kind));
  if (!it) return null;
  if (it.kind === 'skill') {
    const ref = agent.provider === 'codex' ? `$${it.name}` : `the "${it.name}" skill`;
    return { text: `Use ${ref} for this.${args ? `\n\n${args}` : ''}`, label: `/${it.name}` };
  }
  if (it.kind === 'agent') {
    return { text: `Use the "${it.name}" subagent for this.${args ? `\n\n${args}` : ''}`, label: `/${it.name}` };
  }
  const body = frontmatter(readSafe(it.file, 256 * 1024) || '').body;
  const parts = args.split(/\s+/).filter(Boolean);
  let out = body.replace(/\$ARGUMENTS/g, args).replace(/\$(\d)/g, (_, n) => parts[+n - 1] || '');
  if (args && !/\$ARGUMENTS|\$\d/.test(body)) out += `\n\n${args}`;
  return { text: out, label: `/${it.name}` };
}

module.exports = { syncShared, scan, expandSlash, roots, frontmatter, mergeCodexToml, mergeClaudeMcp };
