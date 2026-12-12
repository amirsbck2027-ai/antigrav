// Team mode: several accounts work on one request in the same project.
//  1. The lead plans: it splits the request into tasks and gives each to the best member,
//     looking at strengths and how much plan quota each one has left.
//  2. Members work in parallel. A task waits for the tasks it depends on, and every member
//     sees the brain plus what the others are doing right now, so they stay out of each
//     other's files.
//  3. The lead reviews: it checks the pieces fit, fixes small gaps, and reports back.

const { getProvider, short } = require('./providers');
const { uid } = require('./store');
const { stamp } = require('./brain');

const MAX_TASKS = 8;
const PLAN_RE = /```(?:hivemind-plan|json)?\s*(\{[\s\S]*?"tasks"[\s\S]*?\})\s*```/i;

function clip(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

// Finds the plan JSON in the lead's answer, even without a code fence.
function parsePlan(text) {
  const tries = [];
  const m = PLAN_RE.exec(text || '');
  if (m) tries.push(m[1]);
  const i = String(text || '').indexOf('{"tasks"');
  if (i >= 0) tries.push(text.slice(i, text.lastIndexOf('}') + 1));
  for (const t of tries) {
    try {
      const j = JSON.parse(t);
      if (Array.isArray(j.tasks) && j.tasks.length) return j.tasks;
    } catch {}
  }
  return null;
}

function stripPlan(text) {
  return String(text || '').replace(PLAN_RE, '').replace(/\{"tasks"[\s\S]*\}\s*$/, '').trim();
}

class Team {
  constructor(hub) {
    this.hub = hub;
    this.runs = new Map(); // threadId -> { stopped, msg }
  }

  members(ids) {
    const cfg = this.hub.getConfig();
    return ids.map((id) => cfg.agents.find((a) => a.id === id)).filter(Boolean);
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
      return `- "${a.name}" (${p.label}${a.model ? `, model ${a.model}` : ''})${a.id === leadId ? ' [lead]' : ''}: good at ${p.strengths}. ${this.quotaText(a.id)}.${this.usable(a) ? '' : ' AT PLAN LIMIT, do not assign.'}`;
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
    if (hub.busy(lead.id)) throw new Error(`${lead.name} (the lead) is busy. Wait or pick another lead.`);

    const userMsg = { id: uid('m_'), role: 'user', text, t: Date.now(), team: true, toName: `Team · ${members.map((a) => a.name).join(', ')}` };
    const team = {
      id: uid('m_'), role: 'team', t: Date.now(), status: 'planning', goal: text,
      leadId: lead.id, leadName: lead.name,
      members: members.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider })),
      tasks: [], note: null, error: '',
    };
    thread.messages.push(userMsg, team);
    if (thread.title === 'New chat') thread.title = short(text.replace(/\s+/g, ' '), 48);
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
    this.hub.saveThreads();
    this.hub.emit('msg', { threadId: run.thread.id, msg: run.msg });
  }

  // Adds an assistant message for one phase and runs it.
  async turn(run, agent, phase, prompt, extra = {}) {
    const hub = this.hub;
    const thread = run.thread;
    while (hub.busy(agent.id)) {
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

  async flow(run, members, lead) {
    const hub = this.hub;
    const team = run.msg;
    const thread = run.thread;
    const brainCtx = (agent) => hub.brain.context({ agent, others: hub.othersWorking(agent.id) });

    // ---- 1. plan ----
    const planPrompt = [
      brainCtx(lead),
      '',
      '=== TEAM MODE: YOU ARE THE LEAD ===',
      `The user picked a team of AI accounts to work together on one project in: ${thread.workspace}`,
      'Team members:',
      this.roster(members, lead.id),
      '',
      'Right now your only job is to PLAN. Look at the project if you need to, but do not change any files.',
      `Split the request into 2 to ${MAX_TASKS} tasks and give each one to the member best suited to it.`,
      'Members work at the same time, so give work that touches the same files to the same member, or make a task wait with "after".',
      'Spread the work by strengths and by how much plan quota each member has left. You may give tasks to yourself too.',
      'Reply with a short plan for the user, then end with exactly one block like this:',
      '```hivemind-plan',
      '{"tasks":[{"id":"1","agent":"<member name>","title":"<short title>","details":"<what to do and which files>","after":[]}]}',
      '```',
      '',
      '=== USER REQUEST ===',
      team.goal,
    ].join('\n');
    const planMsg = await this.turn(run, lead, 'plan', planPrompt);
    if (!planMsg || run.stopped) return;
    if (planMsg.status === 'error') throw new Error(`${lead.name} could not plan: ${planMsg.error}`);

    const raw = parsePlan(planMsg.text) || [];
    planMsg.text = stripPlan(planMsg.text) || 'Plan ready.';
    hub.emit('msg', { threadId: thread.id, msg: planMsg });
    // "Codex #1", "codex 1" and "Codex1" all mean the member "Codex 1".
    const norm = (x) => String(x || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const byName = (n) => {
      const k = norm(n);
      return members.find((a) => norm(a.name) === k) || members.find((a) => k && (norm(a.name).includes(k) || k.includes(norm(a.name))));
    };
    let rr = 0;
    const usable = members.filter((a) => this.usable(a));
    const pool = usable.length ? usable : members;
    const tasks = (raw.length ? raw : [{ id: '1', agent: lead.name, title: short(team.goal, 80), details: team.goal }]).slice(0, MAX_TASKS).map((t, i) => {
      let a = byName(t.agent);
      if (!a || !this.usable(a)) a = pool[rr++ % pool.length];
      return {
        id: String(t.id || i + 1), title: short(String(t.title || `Task ${i + 1}`), 120), details: String(t.details || t.title || ''),
        after: [].concat(t.after || t.dependsOn || t.depends_on || []).map(String),
        agentId: a.id, agentName: a.name, color: a.color, status: 'pending', msgId: null, brainId: null,
      };
    });
    const ids = new Set(tasks.map((t) => t.id));
    for (const t of tasks) t.after = t.after.filter((x) => ids.has(x) && x !== t.id);
    for (const t of tasks) t.brainId = hub.brain.addTask(`[Team] ${t.title} → ${t.agentName}`, lead.name);
    team.tasks = tasks;
    team.status = 'running';
    this.writeNote(team, thread);
    hub.emit('brain');
    this.update(run);

    // ---- 2. work, in parallel where possible ----
    const running = new Map();
    const finished = (t) => ['done', 'error', 'stopped'].includes(t.status);
    while (!run.stopped) {
      const ready = tasks.filter((t) => t.status === 'pending' && t.after.every((d) => finished(tasks.find((x) => x.id === d))));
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
        const other = members.find((a) => a.id !== t.agentId && this.usable(a) && !hub.busy(a.id)) || members.find((a) => a.id !== t.agentId && this.usable(a));
        if (other) {
          t.rerouted = t.agentName;
          Object.assign(t, { agentId: other.id, agentName: other.name, color: other.color, status: 'pending' });
        }
      }
      hub.emit('brain');
      this.update(run);
    }
    if (run.stopped) return;
    for (const t of tasks) if (t.status === 'pending') Object.assign(t, { status: 'error', result: 'Skipped: it waited on a task that never ran.' });

    // ---- 3. review ----
    team.status = 'reviewing';
    this.update(run);
    const reviewer = this.usable(lead) ? lead : members.find((a) => this.usable(a)) || lead;
    const review = [
      brainCtx(reviewer),
      '',
      '=== TEAM MODE: FINAL REVIEW (you are the lead) ===',
      `Goal from the user: ${team.goal}`,
      `Project folder: ${thread.workspace}`,
      '',
      'What each member did:',
      ...tasks.map((t) => `--- #${t.id} ${t.title} [${t.agentName}${t.rerouted ? `, taken over from ${t.rerouted}` : ''}] ${t.status.toUpperCase()} ---\n${clip(t.result || '(no answer)', 2500)}`),
      '',
      'Check that the pieces fit together. If the project has a build or tests, run them.',
      'Fix small integration problems yourself. Then give the user a short final summary: what was built, who did what, and anything left to do.',
    ].join('\n');
    const rm = await this.turn(run, reviewer, 'review', review);
    if (!rm || run.stopped) return;
    team.summary = clip(rm.text, 4000);
    team.status = 'done';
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
      '- Do only your task. Other members are changing other parts right now.',
      '- Do not edit files that belong to another running task, and never undo their changes.',
      '- When you finish, say which files you changed and anything the others must know.',
      `- End with: BRAIN:DONE ${t.brainId}`,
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
    for (const t of run.msg.tasks) if (t.status === 'running') this.hub.stop(t.agentId);
    const lead = this.hub.live[run.msg.leadId];
    if (lead && lead.threadId === threadId) this.hub.stop(run.msg.leadId);
    return true;
  }

  stopAll() {
    for (const id of this.runs.keys()) this.stop(id);
  }
}

module.exports = { Team, parsePlan, stripPlan };
