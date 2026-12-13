// Team mode: several accounts work on one request in the same project.
//  1. The lead plans: it splits the request into tasks and gives each to the best member,
//     looking at strengths and how much plan quota each one has left.
//  2. Members work in parallel. A task waits for the tasks it depends on, and every member
//     sees the brain plus what the others are doing right now, so they stay out of each
//     other's files.
//  3. The lead reviews: it checks the pieces fit, fixes small gaps, and reports back.

const { getProvider, short, titleFrom } = require('./providers');
const { uid } = require('./store');
const { stamp } = require('./brain');
const { teamEta } = require('./links');

const MAX_TASKS = 8;
const MAX_FIX_ROUNDS = 2;
const FENCE_RE = /```[a-z-]*\s*([\s\S]*?)```/gi;
// The lead ends a reply with this line when the request is only a question for it to answer.
const DIRECT_TAG = 'HIVEMIND-ANSWERED';
const DIRECT_RE = /^[ \t>*_`]*HIVEMIND-ANSWERED[ \t*_`.]*$/im;
const PLAN_BLOCK_RE = /```(?:hivemind-plan|json)?\s*[\[{][\s\S]*?"(?:tasks|agent|member|assignee)"[\s\S]*?```/gi;

function clip(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

// Cuts the first balanced {...} or [...] that starts at i.
function balanced(text, i) {
  const open = text[i];
  const close = open === '{' ? '}' : ']';
  let depth = 0, inStr = false, esc = false;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return text.slice(i, j + 1);
  }
  return null;
}

// Lenient JSON: drops comments and trailing commas that models like to add.
function looseJson(t) {
  const clean = String(t).replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(clean); } catch { return undefined; }
}

function asTasks(j) {
  const list = Array.isArray(j) ? j : j && (j.tasks || j.plan || (j.team && j.team.tasks));
  if (!Array.isArray(list)) return null;
  const out = list.filter((t) => t && typeof t === 'object').map((t, i) => ({
    id: String(t.id != null ? t.id : i + 1).replace(/^#/, ''),
    agent: t.agent || t.member || t.assignee || t.owner || t.who || '',
    title: t.title || t.name || t.task || '',
    details: t.details || t.description || t.desc || t.instructions || '',
    after: [].concat(t.after || t.dependsOn || t.depends_on || t.deps || []).map((x) => String(x).replace(/^#/, '')),
  })).filter((t) => t.title || t.details);
  return out.length ? out : null;
}

// Finds the plan in the lead's answer: a fenced block, or bare JSON anywhere.
function parsePlan(text) {
  text = String(text || '');
  const tries = [];
  for (const m of text.matchAll(FENCE_RE)) tries.push(m[1]);
  for (const key of ['{"tasks"', '{ "tasks"', '"tasks"']) {
    let i = text.indexOf(key);
    if (key === '"tasks"' && i >= 0) i = text.lastIndexOf('{', i);
    if (i >= 0) tries.push(balanced(text, i));
  }
  for (const t of tries) {
    if (!t) continue;
    const s = t.trim();
    const start = s.search(/[{[]/);
    if (start < 0) continue;
    const j = looseJson(balanced(s, start) || s.slice(start));
    const tasks = asTasks(j);
    if (tasks) return tasks;
  }
  return null;
}

function stripPlan(text) {
  let s = String(text || '').replace(PLAN_BLOCK_RE, '');
  const i = s.search(/\{\s*"tasks"/);
  if (i >= 0) {
    const b = balanced(s, i);
    if (b) s = s.slice(0, i) + s.slice(i + b.length);
  }
  return s.trim();
}

const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// "Codex #1", "codex 1", "Codex1" and "codex" all find the member "Codex 1".
function matchMember(members, name) {
  const k = norm(name);
  if (!k) return null;
  return members.find((a) => norm(a.name) === k)
    || members.find((a) => norm(a.name).includes(k) || k.includes(norm(a.name)))
    || members.find((a) => norm(a.provider) === k || k.includes(norm(a.provider)));
}

// Makes sure every working member gets something to do.
// 1. Members with no task take an independent task from whoever has the most.
// 2. Anyone still idle checks the work of the others.
function balance(tasks, members, usable, makeId) {
  const idle = () => usable.filter((a) => !tasks.some((t) => t.agentId === a.id));
  const load = (id) => tasks.filter((t) => t.agentId === id).length;
  for (const a of idle()) {
    const donors = tasks
      .filter((t) => load(t.agentId) > 1 && !tasks.some((o) => o.after.includes(t.id) && o.agentId === t.agentId))
      .sort((x, y) => load(y.agentId) - load(x.agentId));
    const t = donors[0];
    if (!t) break;
    t.movedFrom = t.agentName;
    Object.assign(t, { agentId: a.id, agentName: a.name, color: a.color });
  }
  const builds = tasks.filter((t) => !t.check).map((t) => t.id);
  for (const a of idle()) {
    if (tasks.length >= MAX_TASKS) break;
    const web = a.web;
    tasks.push({
      id: makeId(), check: true,
      title: web ? 'Read the results and point out gaps' : 'Check the others\' work, run it, fix what is broken',
      details: web
        ? 'You cannot open files. Read the results of the other tasks below and list problems, missing pieces and better ideas.'
        : 'When the tasks you waited for are done, read their changes, run the build or tests if the project has them, and fix small bugs you find. Do not rewrite working code.',
      after: builds.slice(), agentId: a.id, agentName: a.name, color: a.color,
    });
  }
  return tasks;
}

// A short question or chat line that needs no project work, like "are you done?" or "thanks".
// Used as a backup when the lead answers without the tag, so the team does not start for nothing.
const WORK_RE = /\b(fix|build|make|add|create|implement|write|rewrite|change|update|remove|delete|deploy|test|run|install|refactor|rename|move|set ?up|setup|port|migrate|generate|design|improve|optimi[sz]e|clean|finish|continue|redo|code|ship|merge|edit|replace|convert|upgrade|debug|split|translate)\b/i;
function simpleAsk(goal) {
  const s = String(goal || '').trim();
  if (!s || s.length > 160 || s.split('\n').length > 2 || /```/.test(s)) return false;
  if (WORK_RE.test(s)) return false;
  return /\?\s*$/.test(s) || /^(hi|hey|hello|yo|thanks|thank you|thx|ok|okay|cool|nice|great|good job|well done)\b/i.test(s);
}

// Used when the lead gives no plan at all: the lead builds, everyone else checks.
function autoSplit(goal, lead, usable) {
  const others = usable.filter((a) => a.id !== lead.id);
  const tasks = [{ id: '1', title: short(goal.replace(/\s+/g, ' '), 80), details: goal, after: [], agentId: lead.id, agentName: lead.name, color: lead.color }];
  others.slice(0, MAX_TASKS - 1).forEach((a, i) => {
    const kind = a.web ? ['Review the plan and result', 'Read the result of task #1 and list problems, risks and missing pieces.']
      : i % 2 === 0 ? ['Tests and edge cases', 'After task #1, add or run tests for the new work, find edge cases and fix the bugs you find.']
        : ['Review and polish', 'After task #1, review the changes, tidy names and docs, and fix small problems.'];
    tasks.push({ id: String(i + 2), title: kind[0], details: kind[1], after: ['1'], agentId: a.id, agentName: a.name, color: a.color });
  });
  return tasks;
}

class Team {
  constructor(hub) {
    this.hub = hub;
    this.runs = new Map(); // threadId -> { stopped, msg }
  }

  members(ids) {
    const cfg = this.hub.getConfig();
    return ids.map((id) => cfg.agents.find((a) => a.id === id)).filter(Boolean)
      .map((a) => ({ ...a, web: !!getProvider(a.provider).web }));
  }

  quotaText(agentId) {
    const p = this.hub.usage.data.plans[agentId];
    if (!p || !p.windows || !p.windows.length) return 'plan usage unknown';
    return p.windows.slice(0, 3).map((w) => `${w.label} ${Math.round(w.used)}% used`).join(', ');
  }

  usable(agent) {
    const peak = this.hub.usage.planPeak(agent.id, agent.model);
    const max = +((this.hub.getConfig().settings || {}).teamMaxPct) || 98;
    return !(peak && peak.used >= max && (!peak.resetsAt || peak.resetsAt > Date.now()));
  }

  roster(members, leadId) {
    return members.map((a) => {
      const p = getProvider(a.provider);
      const pick = this.picks && this.picks[a.id];
      const model = (pick && pick.model) || a.model;
      return `- "${a.name}" (${p.label}${model ? `, model ${model}` : ''})${a.id === leadId ? ' [lead, you]' : ''}: good at ${p.strengths}.${p.web ? ' Web chat: cannot open, run or edit files. Give it writing, research or review of results only.' : ''} ${this.quotaText(a.id)}.${this.usable(a) ? '' : ' AT PLAN LIMIT, do not assign.'}`;
    }).join('\n');
  }

  start({ threadId, agentIds, leadId, text, picks }) {
    const hub = this.hub;
    const thread = hub.thread(threadId);
    if (!thread) throw new Error('Chat not found.');
    if (this.runs.has(threadId)) throw new Error('A team is already working in this chat. Stop it first.');
    const members = this.members([...new Set(agentIds || [])]);
    if (members.length < 2) throw new Error('Pick at least two accounts for team mode.');
    const lead = members.find((a) => a.id === leadId) || members.find((a) => this.usable(a)) || members[0];
    if (hub.busy(lead.id, threadId)) throw new Error(`${lead.name} (the lead) is busy. Wait or pick another lead.`);

    const userMsg = { id: uid('m_'), role: 'user', text, t: Date.now(), team: true, toName: `Team · ${members.map((a) => a.name).join(', ')}` };
    const team = {
      id: uid('m_'), role: 'team', t: Date.now(), status: 'planning', goal: text,
      leadId: lead.id, leadName: lead.name,
      members: members.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider })),
      tasks: [], note: null, error: '', round: 0, events: [],
    };
    thread.messages.push(userMsg, team);
    if (thread.title === 'New chat') thread.title = titleFrom(text);
    thread.agentId = lead.id;
    thread.team = { agentIds: members.map((a) => a.id), leadId: lead.id };
    thread.updated = Date.now();
    hub.saveThreads();
    hub.emit('thread', thread);

    const run = { stopped: false, msg: team, thread, picks: picks && typeof picks === 'object' ? picks : {} };
    this.runs.set(threadId, run);
    this.flow(run, members, lead).catch((e) => {
      team.status = 'error';
      team.error = e.message || String(e);
    }).finally(() => {
      this.runs.delete(threadId);
      if (run.stopped && team.status !== 'done') team.status = 'stopped';
      for (const x of team.tasks) if (x.status === 'pending' || x.status === 'running') x.status = run.stopped ? 'stopped' : x.status;
      team.ended = Date.now();
      this.writeNote(team, thread);
      this.update(run);
      hub.emit('thread', thread);
    });
    return { ok: true, msgId: team.id };
  }

  update(run) {
    run.msg.updated = Date.now();
    run.msg.etaAt = ['running'].includes(run.msg.status) ? teamEta(run.msg.tasks) : null;
    this.hub.saveThreads();
    this.hub.emit('msg', { threadId: run.thread.id, msg: run.msg });
  }

  // Adds an assistant message for one phase and runs it.
  async turn(run, agent, phase, prompt, extra = {}) {
    const hub = this.hub;
    const thread = run.thread;
    // Wait only if this account cannot start here: a web chat answering elsewhere,
    // or the same account still running in this chat. Work in other chats does not block.
    while (hub.busy(agent.id, thread.id)) {
      if (run.stopped) return null;
      await new Promise((r) => setTimeout(r, 800));
    }
    if (run.stopped) return null;
    const msg = hub.newAssistant(agent, { team: { teamId: run.msg.id, phase, ...extra } });
    thread.messages.push(msg);
    thread.updated = Date.now();
    hub.saveThreads();
    hub.emit('thread', thread);
    const p = getProvider(agent.provider);
    const resumeId = p.supportsResume ? thread.sessions[agent.id] : null;
    const label = phase === 'plan' ? `Plan the team's work: ${run.msg.goal}` : phase === 'review' ? 'Review the team\'s work' : extra.taskTitle || 'Team task';
    hub.prepare(agent, thread, '');
    const pick = run.picks[agent.id] || {};
    const model = typeof pick.model === 'string' ? pick.model.slice(0, 80) : '';
    const effort = typeof pick.effort === 'string' ? pick.effort : '';
    return hub.startRun(agent, thread, msg, prompt, { resumeId, model, effort, approval: phase === 'plan' ? 'safe' : undefined, task: label });
  }

  // Short timeline shown on the team card: who got what, hand-offs, fix rounds.
  event(run, text) {
    run.msg.events.push({ t: Date.now(), text });
    if (run.msg.events.length > 40) run.msg.events.shift();
  }

  planPrompt(run, members, lead, ctx) {
    const usable = members.filter((a) => this.usable(a));
    const min = Math.min(MAX_TASKS, Math.max(2, usable.length));
    return [
      ctx,
      '',
      '=== TEAM MODE: YOU ARE THE LEAD (ORCHESTRATOR) ===',
      `The user picked ${members.length} AI accounts to work together on one project in: ${run.thread.workspace}`,
      'Team members:',
      this.roster(members, lead.id),
      '',
      'Right now your only job is to PLAN and hand out work. Look at the project if you need to, but do not change any files and do not do the work yourself.',
      `Split the request into ${min} to ${MAX_TASKS} tasks. Every member that is not at its plan limit must get at least one task: the user wants all of them working.`,
      'Members work at the same time, so give work that touches the same files to the same member, or make a task wait with "after".',
      'Match tasks to strengths and to how much plan quota each member has left. You may give tasks to yourself too.',
      `Use these exact member names in "agent": ${members.map((a) => JSON.stringify(a.name)).join(', ')}.`,
      'First read the request. If it is only a question or a chat line that needs no project work (for example "are you done?", "what changed?", "how does X work?" or "thanks"), do NOT plan and do not start the team:',
      `answer it yourself, short and clear (you may look at the project to answer), then end your reply with the line ${DIRECT_TAG} on its own.`,
      'Otherwise reply with a short plan for the user, then end with exactly one block like this (the block is code: keep it exact and complete, even in a short reply style):',
      '```hivemind-plan',
      '{"tasks":[{"id":"1","agent":"<member name>","title":"<short title>","details":"<what to do and which files>","after":[]}]}',
      '```',
      '',
      '=== USER REQUEST ===',
      run.msg.goal,
    ].join('\n');
  }

  // Turns the lead's raw task list into real tasks with owners.
  assign(run, raw, members, lead, firstId = 1) {
    const usable = members.filter((a) => this.usable(a));
    const pool = usable.length ? usable : members;
    let rr = 0;
    let n = firstId;
    const seen = new Set((run.msg.tasks || []).map((t) => t.id));
    const idMap = {};
    const tasks = raw.slice(0, MAX_TASKS).map((t, i) => {
      let a = matchMember(members, t.agent);
      if (!a || !this.usable(a)) a = pool[rr++ % pool.length];
      let id = String(t.id || i + 1);
      if (seen.has(id)) { const nid = String(n); idMap[id] = nid; id = nid; }
      while (seen.has(id)) id = String(++n);
      seen.add(id);
      n = Math.max(n, (+id || 0) + 1);
      return {
        id, title: short(String(t.title || t.details || `Task ${i + 1}`), 120), details: String(t.details || t.title || ''),
        after: t.after.map((x) => idMap[x] || x),
        agentId: a.id, agentName: a.name, color: a.color, status: 'pending', msgId: null, brainId: null, round: run.msg.round,
      };
    });
    const ids = new Set([...tasks.map((t) => t.id), ...(run.msg.tasks || []).map((t) => t.id)]);
    for (const t of tasks) t.after = t.after.filter((x) => ids.has(x) && x !== t.id);
    return { tasks, usable: pool, nextId: () => { while (seen.has(String(n))) n++; seen.add(String(n)); return String(n++); } };
  }

  async flow(run, members, lead) {
    const hub = this.hub;
    const team = run.msg;
    const thread = run.thread;
    this.picks = run.picks;
    const brainCtx = (agent) => hub.brain.context({ agent, others: hub.othersWorking(agent.id) });

    // ---- 1. plan: the lead hands out the work ----
    const planMsg = await this.turn(run, lead, 'plan', this.planPrompt(run, members, lead, brainCtx(lead)));
    if (!planMsg || run.stopped) return;
    if (planMsg.status === 'error') throw new Error(`${lead.name} could not plan: ${planMsg.error}`);
    let raw = parsePlan(planMsg.text);
    const tagged = DIRECT_RE.test(planMsg.text || '');
    // A simple question: the lead already answered it, so the team does not start.
    if (planMsg.status === 'done' && (tagged || (!raw && simpleAsk(team.goal)))) {
      const answer = stripPlan(String(planMsg.text || '').replace(DIRECT_RE, '')).trim() || 'Done.';
      planMsg.text = answer;
      planMsg.team = { ...planMsg.team, phase: 'answer' };
      hub.saveThreads();
      hub.emit('msg', { threadId: thread.id, msg: planMsg });
      team.direct = true;
      team.tasks = [];
      team.summary = clip(answer, 4000);
      team.status = 'done';
      this.event(run, `${lead.name} answered directly. No team work needed.`);
      return;
    }
    planMsg.text = stripPlan(planMsg.text) || 'Plan ready.';
    hub.emit('msg', { threadId: thread.id, msg: planMsg });
    if (!raw) {
      // One more try: ask only for the block.
      this.event(run, `${lead.name} gave no task list. Asking again.`);
      this.update(run);
      const again = await this.turn(run, lead, 'plan', [
        '=== TEAM MODE: YOU ARE THE LEAD ===',
        'Your last answer had no task list, so the team cannot start.',
        `Members: ${members.map((a) => JSON.stringify(a.name)).join(', ')}. Give every member at least one task.`,
        'Reply with ONLY this block, filled in. No other text.',
        '```hivemind-plan',
        '{"tasks":[{"id":"1","agent":"<member name>","title":"<short title>","details":"<what to do>","after":[]}]}',
        '```',
        '',
        `User request: ${team.goal}`,
      ].join('\n'), { retry: true });
      if (!again || run.stopped) return;
      raw = again.status === 'done' ? parsePlan(again.text) : null;
      again.text = stripPlan(again.text) || (raw ? 'Task list ready.' : 'No task list.');
      hub.emit('msg', { threadId: thread.id, msg: again });
    }
    const usableNow = members.filter((a) => this.usable(a));
    let tasks;
    if (raw) {
      const x = this.assign(run, raw, members, lead);
      tasks = balance(x.tasks, members, x.usable, x.nextId);
    } else {
      this.event(run, 'No task list from the lead. Hivemind split the work itself.');
      tasks = autoSplit(team.goal, this.usable(lead) ? lead : usableNow[0] || lead, usableNow.length ? usableNow : members)
        .map((t) => ({ ...t, status: 'pending', msgId: null, brainId: null, round: 0 }));
    }
    for (const t of tasks) {
      t.status = 'pending';
      if (t.movedFrom) this.event(run, `#${t.id} moved from ${t.movedFrom} to ${t.agentName} so everyone works.`);
      if (t.check) this.event(run, `${t.agentName} will check the others' work (#${t.id}).`);
    }
    this.event(run, `${lead.name} handed out ${tasks.length} tasks to ${new Set(tasks.map((t) => t.agentId)).size} members.`);
    team.tasks = tasks;
    team.status = 'running';
    this.writeNote(team, thread);
    this.update(run);

    // ---- 2. work, then let the lead review and hand out fixes ----
    for (;;) {
      await this.work(run, members, team.tasks.filter((t) => t.status === 'pending'), brainCtx);
      if (run.stopped) return;
      team.status = 'reviewing';
      this.update(run);
      const reviewer = this.usable(lead) ? lead : members.find((a) => this.usable(a)) || lead;
      const canFix = team.round < MAX_FIX_ROUNDS;
      const rm = await this.turn(run, reviewer, 'review', this.reviewPrompt(run, members, reviewer, brainCtx(reviewer), canFix), { round: team.round });
      if (!rm || run.stopped) return;
      const fixes = canFix && rm.status === 'done' ? parsePlan(rm.text) : null;
      if (fixes) {
        rm.text = stripPlan(rm.text) || 'Some fixes needed.';
        hub.emit('msg', { threadId: thread.id, msg: rm });
        team.round++;
        const x = this.assign(run, fixes.slice(0, 4), members, lead, team.tasks.length + 1);
        for (const t of x.tasks) {
          t.fix = true;
          t.title = t.title.startsWith('Fix') ? t.title : `Fix: ${t.title}`;
          this.event(run, `${reviewer.name} sent a fix to ${t.agentName}: ${t.title}`);
        }
        team.tasks.push(...x.tasks);
        team.status = 'running';
        this.writeNote(team, thread);
        this.update(run);
        continue;
      }
      team.summary = clip(rm.text, 4000);
      team.status = rm.status === 'done' ? 'done' : 'error';
      if (rm.status !== 'done') team.error = rm.error || 'Review failed.';
      return;
    }
  }

  // Runs pending tasks, in parallel where they do not wait on each other.
  async work(run, members, list, brainCtx) {
    const hub = this.hub;
    const all = run.msg.tasks;
    for (const t of list) if (!t.brainId) t.brainId = hub.brain.addTask(`[Team] ${t.title} → ${t.agentName}`, run.msg.leadName);
    hub.emit('brain');
    const running = new Map();
    const finished = (t) => !t || ['done', 'error', 'stopped'].includes(t.status);
    while (!run.stopped) {
      const ready = list.filter((t) => t.status === 'pending' && t.after.every((d) => finished(all.find((x) => x.id === d))));
      for (const t of ready) {
        if ([...running.values()].some((r) => r.task.agentId === t.agentId)) continue;
        const agent = members.find((a) => a.id === t.agentId);
        t.status = 'running';
        t.startedAt = Date.now();
        this.update(run);
        const p = this.turn(run, agent, 'task', this.taskPrompt(run, agent, t, brainCtx(agent)), { taskId: t.id, taskTitle: t.title })
          .then((m) => ({ t, m }));
        running.set(t.id, { task: t, p });
      }
      if (!running.size) break;
      const { t, m } = await Promise.race([...running.values()].map((r) => r.p));
      running.delete(t.id);
      t.endedAt = Date.now();
      if (!m) { t.status = 'stopped'; continue; }
      t.msgId = m.id;
      t.result = clip(m.text || m.error, 3000);
      t.status = m.status === 'done' ? 'done' : 'error';
      if (t.status === 'done') hub.brain.completeTask(t.brainId, t.agentName);
      // Out of quota or crashed: hand the task to someone else once.
      if (t.status === 'error' && !t.rerouted && !run.stopped && m.error !== 'Stopped by you.') {
        const fits = (a) => a.id !== t.agentId && this.usable(a) && !(a.web && !t.check);
        const other = members.find((a) => fits(a) && !hub.busy(a.id, run.thread.id)) || members.find(fits);
        if (other) {
          this.event(run, `${t.agentName} failed #${t.id}. ${other.name} takes over.`);
          t.rerouted = t.agentName;
          Object.assign(t, { agentId: other.id, agentName: other.name, color: other.color, status: 'pending' });
        }
      }
      hub.emit('brain');
      this.update(run);
    }
    if (run.stopped) return;
    for (const t of list) if (t.status === 'pending') Object.assign(t, { status: 'error', result: 'Skipped: it waited on a task that never ran.' });
  }

  reviewPrompt(run, members, reviewer, ctx, canFix) {
    const team = run.msg;
    return [
      ctx,
      '',
      `=== TEAM MODE: FINAL REVIEW${team.round ? ` AFTER FIX ROUND ${team.round}` : ''} (you are the lead) ===`,
      `Goal from the user: ${team.goal}`,
      `Project folder: ${run.thread.workspace}`,
      '',
      'What each member did:',
      ...team.tasks.map((t) => `--- #${t.id} ${t.title} [${t.agentName}${t.rerouted ? `, taken over from ${t.rerouted}` : ''}] ${t.status.toUpperCase()} ---\n${clip(t.result || '(no answer)', 2500)}`),
      '',
      'Check that the pieces fit together. If the project has a build or tests, run them.',
      'Fix small integration problems yourself.',
      ...(canFix ? [
        'If bigger work is still broken or missing, hand it back instead: end your reply with a hivemind-plan block of fix tasks (at most 4) for the members best suited to them. Members:',
        members.map((a) => JSON.stringify(a.name)).join(', '),
        'Only add that block when real work is left. Otherwise do not add it.',
      ] : []),
      'When nothing is left, end with the result only: 1 to 3 short lines on what now works and anything left for the user. Do not list who did what, the tasks, files or commands.',
    ].join('\n');
  }

  taskPrompt(run, agent, t, ctx) {
    const team = run.msg;
    const deps = t.after.map((d) => team.tasks.find((x) => x.id === d)).filter(Boolean);
    return [
      ctx,
      '',
      '=== TEAM MODE ===',
      `You are "${agent.name}", one member of a team working at the same time in: ${run.thread.workspace}`,
      `Lead: ${team.leadName}. Goal from the user: ${team.goal}`,
      '',
      'Whole plan:',
      ...team.tasks.map((x) => `#${x.id} [${x.agentName}] ${x.title} (${x.id === t.id ? 'YOUR TASK' : x.status})`),
      '',
      `=== YOUR TASK #${t.id}: ${t.title} ===`,
      t.details,
      ...(deps.length ? ['', 'Results of the tasks you waited for:', ...deps.map((d) => `#${d.id} by ${d.agentName}: ${clip(d.result || '(none)', 1500)}`)] : []),
      '',
      'Rules:',
      ...(agent.web ? [
        '- You are a web chat and cannot open the project. Work only from the text above.',
        '- Give a clear, usable answer the lead can act on.',
      ] : [
        '- Do only your task. Other members are changing other parts right now.',
        '- Do not edit files that belong to another running task, and never undo their changes.',
        '- When you finish, say which files you changed and anything the others must know.',
        `- End with: BRAIN:DONE ${t.brainId}`,
      ]),
    ].join('\n');
  }

  // One note per team run, linked into the brain graph.
  writeNote(team, thread) {
    try {
      const day = stamp().slice(0, 10);
      if (!team.note) team.note = `team/${day} ${short(team.goal.replace(/[\\/:*?"<>|#^[\]\n]+/g, ' ').trim(), 40).replace(/…$/, '')}.md`.replace(/\s+/g, ' ');
      const lines = [
        `# Team: ${short(team.goal.replace(/\n/g, ' '), 80)}`,
        '',
        `Lead: (${team.leadName}) · Members: ${team.members.map((m) => `(${m.name})`).join(' ')} · Status: ${team.status}`,
        `Project: [[project]] · Tasks: [[tasks]] · Folder: \`${thread.workspace}\``,
        '',
        '## Goal',
        team.goal,
        '',
        '## Plan',
        ...team.tasks.map((t) => `- [${t.status === 'done' ? 'x' : ' '}] #${t.id} ${t.title} → (${t.agentName})${t.after.length ? ` after #${t.after.join(', #')}` : ''} · ${t.status}`),
        ...(team.summary ? ['', '## Summary', team.summary] : []),
      ];
      this.hub.brain.write(team.note, lines.join('\n') + '\n');
    } catch {}
  }

  stop(threadId) {
    const run = this.runs.get(threadId);
    if (!run) return false;
    run.stopped = true;
    // Only this chat's runs: the same accounts may be working in other chats.
    this.hub.stopThread(threadId);
    return true;
  }

  stopAll() {
    for (const id of this.runs.keys()) this.stop(id);
  }
}

module.exports = { Team, parsePlan, stripPlan, balance, autoSplit, matchMember, simpleAsk };
