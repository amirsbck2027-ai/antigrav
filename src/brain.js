// The shared brain: a folder of plain markdown files every agent reads before it works
// and writes to after. Open the same folder in Obsidian to browse or edit it.
//
//   project.md     facts and goals the user wants every agent to know
//   decisions.md   binding decisions (append only)
//   tasks.md       task board with ids, e.g. "- [ ] T3 add login page"
//   notes.md       notes agents leave for each other
//   activity/YYYY-MM-DD.md   what every agent did, in time order

const fs = require('fs');
const path = require('path');

const MARKER_RE = /^\s*BRAIN:(DECISION|NOTE|TASK|DONE|FACT|PAGE)\b[:\s]*(.+?)\s*$/gim;
const LINK_RE = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const MDLINK_RE = /\]\(([^)\s]+\.md)\)/g;
const SKIP_DIRS = new Set(['.obsidian', '.git', 'node_modules', '.trash']);

// "Login flow" -> "Login flow.md", keeps it a plain, safe file name.
function pageFile(title) {
  const clean = String(title).replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean ? `pages/${clean}.md` : null;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function day(d = new Date()) {
  return stamp(d).slice(0, 10);
}

class Brain {
  constructor(dir) {
    this.setDir(dir);
  }

  setDir(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'activity'), { recursive: true });
    const seed = {
      'README.md': '# Hivemind brain\n\nShared memory for all agents. Edit project.md to tell every AI about your project.\n\n- [[project]]\n- [[decisions]]\n- [[tasks]]\n- [[notes]]\n',
      'project.md': '# Project\n\nWrite facts, goals and rules here. Every agent reads this before each turn.\n',
      'decisions.md': '# Decisions\n\nBinding unless the user changes them.\n\n',
      'tasks.md': '# Tasks\n\n',
      'notes.md': '# Notes\n\n',
    };
    for (const [name, body] of Object.entries(seed)) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) fs.writeFileSync(f, body);
    }
  }

  file(name) {
    return path.join(this.dir, name);
  }

  read(name) {
    try {
      return fs.readFileSync(this.file(name), 'utf8');
    } catch {
      return '';
    }
  }

  // Any .md path inside the brain folder, sub folders allowed.
  safeName(name) {
    const n = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!/\.md$/i.test(n) || n.split('/').some((p) => p === '..' || p === '' || p.startsWith('.'))) throw new Error('bad brain file name');
    return n;
  }

  write(name, text) {
    const n = this.safeName(name);
    fs.mkdirSync(path.dirname(this.file(n)), { recursive: true });
    fs.writeFileSync(this.file(n), text);
  }

  // Every note in the vault, newest first.
  list() {
    const out = [];
    const walk = (rel, depth) => {
      let ents = [];
      try { ents = fs.readdirSync(path.join(this.dir, rel), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= 800) return;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && depth < 5) walk(r, depth + 1); } else if (/\.md$/i.test(e.name)) {
          let st;
          try { st = fs.statSync(path.join(this.dir, r)); } catch { continue; }
          out.push({ path: r, name: e.name.replace(/\.md$/i, ''), folder: rel, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    walk('', 0);
    return out.sort((a, b) => b.mtime - a.mtime);
  }

  // Notes, [[links]] between them, missing notes they point at, and which agents wrote where.
  graph(agentNames = []) {
    const files = this.list();
    const byName = new Map();
    for (const f of files) {
      const k = f.name.toLowerCase();
      if (!byName.has(k) || f.folder === '') byName.set(k, f.path);
      byName.set(f.path.toLowerCase().replace(/\.md$/, ''), f.path);
    }
    const nodes = files.map((f) => ({ id: f.path, name: f.name, folder: f.folder, size: f.size, mtime: f.mtime, type: 'note' }));
    const links = [];
    const ghosts = new Map();
    const seen = new Set();
    const mentions = [];
    const agentRes = agentNames.map((n) => ({ n, re: new RegExp(`(\\*\\*|\\()${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\*\\*|\\))`) }));
    for (const f of files) {
      if (f.size > 1024 * 1024) continue;
      const text = this.read(f.path);
      const add = (target) => {
        const t = target.trim().replace(/\.md$/i, '').replace(/^\.\//, '');
        if (!t) return;
        let to = byName.get(t.toLowerCase()) || byName.get(path.posix.join(f.folder, t).toLowerCase());
        if (!to) {
          to = `ghost:${t.toLowerCase()}`;
          if (!ghosts.has(to)) ghosts.set(to, { id: to, name: t.split('/').pop(), folder: '', type: 'ghost' });
        }
        const key = `${f.path}>${to}`;
        if (to !== f.path && !seen.has(key)) { seen.add(key); links.push({ source: f.path, target: to }); }
      };
      for (const m of text.matchAll(LINK_RE)) add(m[1]);
      for (const m of text.matchAll(MDLINK_RE)) if (!/^https?:/.test(m[1])) add(decodeURIComponent(m[1]));
      for (const a of agentRes) if (a.re.test(text)) mentions.push({ agent: a.n, note: f.path });
    }
    return { nodes: [...nodes, ...ghosts.values()], links, mentions };
  }

  // A page agents or the user made. Appends if it exists.
  addPage(title, text, by) {
    const f = pageFile(title);
    if (!f) return null;
    if (!fs.existsSync(this.file(f))) this.write(f, `# ${title.trim()}\n\nPart of [[project]].\n\n`);
    this.append(f, `- ${text}  _(${by}, ${stamp()})_`);
    return f;
  }

  append(name, line) {
    fs.appendFileSync(this.file(name), line.endsWith('\n') ? line : line + '\n');
  }

  log(agentName, text) {
    const f = path.join('activity', day() + '.md');
    const full = this.file(f);
    if (!fs.existsSync(full)) fs.writeFileSync(full, `# Activity ${day()}\n\nDaily log for [[tasks]], [[decisions]] and [[notes]].\n\n`);
    const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 300);
    fs.appendFileSync(full, `- ${stamp().slice(11)} **${agentName}** ${clean}\n`);
  }

  recentActivity(n = 25) {
    const dir = this.file('activity');
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
    } catch {}
    const lines = [];
    for (let i = files.length - 1; i >= 0 && lines.length < n; i--) {
      const body = fs.readFileSync(path.join(dir, files[i]), 'utf8').split('\n').filter((l) => l.startsWith('- '));
      const dayTag = files[i].replace('.md', '');
      for (let j = body.length - 1; j >= 0 && lines.length < n; j--) lines.unshift(`${dayTag} ${body[j].slice(2)}`);
    }
    return lines;
  }

  openTasks() {
    return this.read('tasks.md').split('\n').filter((l) => /^- \[ \]/.test(l));
  }

  nextTaskId() {
    const ids = [...this.read('tasks.md').matchAll(/\bT(\d+)\b/g)].map((m) => +m[1]);
    return 'T' + ((ids.length ? Math.max(...ids) : 0) + 1);
  }

  addTask(text, by) {
    const id = this.nextTaskId();
    this.append('tasks.md', `- [ ] ${id} ${text}  _(by ${by}, ${stamp()})_`);
    return id;
  }

  completeTask(ref, by) {
    const lines = this.read('tasks.md').split('\n');
    const idMatch = /\bT\d+\b/.exec(ref);
    const needle = ref.toLowerCase();
    let hit = false;
    for (let i = 0; i < lines.length && !hit; i++) {
      if (!/^- \[ \]/.test(lines[i])) continue;
      const ok = idMatch ? new RegExp(`\\b${idMatch[0]}\\b`).test(lines[i]) : lines[i].toLowerCase().includes(needle);
      if (ok) {
        lines[i] = lines[i].replace('- [ ]', '- [x]') + `  _(done by ${by})_`;
        hit = true;
      }
    }
    if (hit) fs.writeFileSync(this.file('tasks.md'), lines.join('\n'));
    return hit;
  }

  // Pull BRAIN:* lines out of an answer, apply them, and return the cleaned text.
  applyMarkers(text, agentName) {
    const applied = [];
    const cleaned = String(text || '').replace(MARKER_RE, (_, kind, body) => {
      kind = kind.toUpperCase();
      if (kind === 'DECISION') this.append('decisions.md', `- [${stamp()}] (${agentName}) ${body}`);
      else if (kind === 'NOTE') this.append('notes.md', `- [${stamp()}] (${agentName}) ${body}`);
      else if (kind === 'FACT') this.append('project.md', `- ${body}  _(${agentName})_`);
      else if (kind === 'TASK') body = this.addTask(body, agentName) + ' ' + body;
      else if (kind === 'DONE') this.completeTask(body, agentName);
      else if (kind === 'PAGE') {
        const m = /^(.+?)\s*(?:\||::| - )\s*([\s\S]+)$/.exec(body);
        const f = m ? this.addPage(m[1], m[2], agentName) : null;
        if (f) body = `[[${f.replace(/^pages\//, '').replace(/\.md$/, '')}]] ${m[2]}`;
      }
      applied.push({ kind, text: body });
      this.log(agentName, `${kind.toLowerCase()}: ${body}`);
      return '';
    });
    return { text: cleaned.replace(/\n{3,}/g, '\n\n').trim(), applied };
  }

  lastLines(name, n) {
    return this.read(name).split('\n').filter((l) => l.startsWith('- ')).slice(-n);
  }

  // The context block every agent gets in front of its prompt.
  context({ agent, others }) {
    const project = this.read('project.md').trim().slice(0, 6000);
    const decisions = this.lastLines('decisions.md', 30);
    const tasks = this.openTasks().slice(0, 30);
    const notes = this.lastLines('notes.md', 15);
    const activity = this.recentActivity(25);
    const pages = this.list().filter((f) => !f.folder.startsWith('activity')).slice(0, 60).map((f) => f.path.replace(/\.md$/, ''));
    const live = others.length
      ? others.map((o) => `- ${o.name} (${o.provider}) is WORKING in ${o.workspace || '?'} on: "${o.task}"` +
          (o.touched && o.touched.length ? `; files touched: ${o.touched.slice(-8).join(', ')}` : '')).join('\n')
      : '- (no other agent is working right now)';
    return [
      '=== HIVEMIND SHARED BRAIN ===',
      `You are "${agent.name}" (${agent.provider}), one of several AI agents working for the same user through the Hivemind app.`,
      'The brain below is shared memory between all agents. Follow these rules:',
      '1. Treat Decisions as binding. Do not contradict them unless the user tells you to.',
      '2. Do not edit files another agent is working on right now (see LIVE). Coordinate through the brain instead.',
      '3. If you notice a conflict with earlier work, say so plainly instead of silently overwriting it.',
      `4. Full brain folder (markdown, read it if you need more): ${this.dir}`,
      '',
      '--- PROJECT (project.md) ---',
      project || '(empty)',
      '',
      '--- DECISIONS (latest) ---',
      decisions.join('\n') || '(none yet)',
      '',
      '--- OPEN TASKS ---',
      tasks.join('\n') || '(none)',
      '',
      '--- NOTES FROM OTHER AGENTS ---',
      notes.join('\n') || '(none)',
      '',
      '--- LIVE: OTHER AGENTS RIGHT NOW ---',
      live,
      '',
      '--- RECENT ACTIVITY ---',
      activity.join('\n') || '(none)',
      '',
      '--- NOTES IN THE BRAIN (read any that matter) ---',
      pages.join(', ') || '(none)',
      '',
      '--- HOW TO WRITE TO THE BRAIN ---',
      'At the very end of your reply, add plain lines (not inside code blocks) for anything other agents must know:',
      'BRAIN:DECISION <a choice that others must follow>',
      'BRAIN:TASK <work that still needs doing>',
      'BRAIN:DONE <task id like T4>',
      'BRAIN:NOTE <useful info for other agents>',
      'BRAIN:FACT <a lasting fact about the project>',
      'BRAIN:PAGE <Page title> | <knowledge for a topic page, e.g. how auth works>',
      'Link related ideas with [[Page title]] so the brain stays connected.',
      'Only write what matters. Skip these lines if nothing new.',
      '=== END BRAIN ===',
    ].join('\n');
  }
}

module.exports = { Brain, stamp };
