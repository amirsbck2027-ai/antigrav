// Hivemind Remote: the phone side. Talks to the desktop app over /api with the paired cookie.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const app = $('#app');
  const S = { agents: [], threads: [], thread: null, view: 'home', mode: 'solo', pick: localStorage.getItem('pick') || '', team: JSON.parse(localStorage.getItem('team') || 'null'), host: '', online: false, sending: false };
  const esc = window.esc;
  const logo = (p, size = 'sm') => (window.Logos ? window.Logos.tile(p, size) : '');
  const I = {
    back: '<path d="M10 3 5 8l5 5"/>', send: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>', stop: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor"/>',
    plus: '<path d="M8 3v10M3 8h10"/>', team: '<circle cx="5.5" cy="6" r="2.2"/><circle cx="11" cy="6.5" r="1.8"/><path d="M1.8 13c.5-2.2 2-3.4 3.7-3.4s3.2 1.2 3.7 3.4M9.6 10c1.6-.4 3.6.4 4.3 2.6"/>',
    chat: '<path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a2 2 0 0 1-1.5-2z"/>', crown: '<path d="m2.5 5 2.8 2.2L8 3.5l2.7 3.7L13.5 5l-1 6.5h-9z"/>',
    check: '<path d="m3.5 8.5 3 3 6-7"/>', down: '<path d="m4 6 4 4 4-4"/>', logo: '<path d="M8 1.5 13.6 4.75v6.5L8 14.5 2.4 11.25v-6.5z"/><circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none"/>',
    bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>', x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  };
  const icon = (n, s = 16) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${I[n] || ''}</svg>`;
  const ago = (t) => {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  };
  const agent = (id) => S.agents.find((a) => a.id === id);
  const vib = (n = 8) => { try { navigator.vibrate && navigator.vibrate(n); } catch {} };

  async function api(path, body) {
    const r = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' } : { credentials: 'same-origin' });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { S.unpaired = true; render(); }
    if (!r.ok || j.error) throw new Error(j.error || `Error ${r.status}`);
    return j;
  }

  function toast(t, bad) {
    const el = document.createElement('div');
    el.className = `toast ${bad ? 'bad' : ''}`;
    el.textContent = t;
    document.body.appendChild(el);
    setTimeout(() => el.classList.add('out'), 2600);
    setTimeout(() => el.remove(), 3100);
  }

  // ---------- live updates ----------
  let es;
  function connect() {
    if (es) es.close();
    es = new EventSource('/api/events');
    es.addEventListener('hello', (e) => { Object.assign(S, JSON.parse(e.data)); S.online = true; render(); });
    es.addEventListener('threads', (e) => { S.threads = JSON.parse(e.data); if (S.view === 'home') renderList(); });
    es.addEventListener('agents', (e) => { S.agents = JSON.parse(e.data); renderAgents(); });
    es.addEventListener('msg', (e) => {
      const { threadId, msg } = JSON.parse(e.data);
      if (!S.thread || S.thread.id !== threadId) return;
      const i = S.thread.messages.findIndex((m) => m.id === msg.id);
      if (i >= 0) S.thread.messages[i] = msg; else S.thread.messages.push(msg);
      paintMsg(msg, i < 0);
      composerState();
    });
    es.onerror = () => { S.online = false; dot(); };
    es.onopen = () => { S.online = true; dot(); };
  }
  const dot = () => { const d = $('#live'); if (d) d.className = `live ${S.online ? 'on' : ''}`; };

  // ---------- views ----------
  function render() {
    if (S.unpaired) {
      app.innerHTML = `<div class="pair"><div class="p-logo">${icon('logo', 34)}</div><h1>Pair this phone</h1>
        <p>Open Hivemind on your computer, go to <b>Settings → Remote control</b>, and scan the QR code.</p></div>`;
      return;
    }
    if (S.view === 'chat' && S.thread) return renderChat();
    app.innerHTML = `<header class="top"><div class="brand">${icon('logo', 18)}<span>Hivemind</span><i id="live" class="live ${S.online ? 'on' : ''}"></i></div>
        <span class="host">${esc(S.host || '')}</span></header>
      <section class="agents" id="agents"></section>
      <div class="sec-h"><span>Chats</span><button class="new" id="newBtn">${icon('plus', 14)}New</button></div>
      <section class="list" id="list"></section>`;
    $('#newBtn').onclick = () => { vib(); openChat(null); };
    renderAgents();
    renderList();
  }

  function renderAgents() {
    const el = $('#agents');
    if (!el) { if (S.view === 'chat') composerState(); return; }
    el.innerHTML = S.agents.map((a, i) => `<div class="ag ${a.state}" style="--c:${a.color};--i:${i}">${logo(a.provider)}<div class="ag-t"><b>${esc(a.name)}</b>
      <small>${a.state === 'working' ? `<span class="shim">${esc(a.lastLine || 'working…')}</span>` : a.state === 'limited' ? 'At plan limit' : 'Ready'}</small></div><i class="st"></i></div>`).join('')
      || '<div class="empty">No accounts yet. Add one on your computer.</div>';
  }

  function renderList() {
    const el = $('#list');
    if (!el) return;
    el.innerHTML = S.threads.map((t, i) => `<button class="th" data-id="${t.id}" style="--i:${i}">
        <span class="th-ic ${t.running ? 'run' : ''}">${icon(t.team ? 'team' : 'chat', 15)}</span>
        <span class="th-t"><b>${esc(t.title)}</b><small>${t.running ? '<span class="shim">Working…</span>' : esc((agent(t.agentId) || {}).name || '')}</small></span>
        <span class="th-ago">${ago(t.updated)}</span></button>`).join('') || '<div class="empty">No chats yet.</div>';
    el.querySelectorAll('.th').forEach((b) => (b.onclick = () => { vib(); openChat(b.dataset.id); }));
  }

  async function openChat(id) {
    S.view = 'chat';
    if (!id) {
      S.thread = { id: null, title: 'New chat', messages: [] };
      return renderChat();
    }
    S.thread = { id, title: (S.threads.find((t) => t.id === id) || {}).title || '', messages: [], loading: true };
    renderChat();
    try {
      S.thread = await api(`thread/${id}`);
      if (S.thread.team && S.thread.team.agentIds) { S.team = { ids: S.thread.team.agentIds, lead: S.thread.team.leadId }; }
      S.mode = S.thread.messages.some((m) => m.role === 'team') ? 'team' : 'solo';
      if (S.thread.messages.length && !S.pick) S.pick = S.thread.messages.filter((m) => m.agentId).pop()?.agentId || '';
      renderChat();
    } catch (e) { toast(e.message, true); }
  }

  function back() {
    vib();
    S.view = 'home';
    S.thread = null;
    app.classList.add('slide-back');
    render();
    setTimeout(() => app.classList.remove('slide-back'), 400);
  }

  function renderChat() {
    const t = S.thread;
    app.innerHTML = `<div class="chat">
      <header class="top chat-top"><button class="ib" id="backBtn">${icon('back', 18)}</button>
        <div class="ct"><b>${esc(t.title || 'New chat')}</b><small id="ctSub"></small></div><i id="live" class="live ${S.online ? 'on' : ''}"></i></header>
      <main class="msgs" id="msgs">${t.loading ? '<div class="skel"></div><div class="skel s2"></div>' : ''}</main>
      <footer class="composer" id="composer">
        <div class="who" id="who"></div>
        <div class="box"><textarea id="input" rows="1" placeholder="Message…"></textarea>
          <button class="sendb" id="sendBtn" aria-label="Send">${icon('send', 18)}</button></div>
      </footer></div>`;
    $('#backBtn').onclick = back;
    const msgs = $('#msgs');
    for (const m of t.messages) msgs.insertAdjacentHTML('beforeend', msgHtml(m));
    msgs.scrollTop = msgs.scrollHeight;
    const input = $('#input');
    input.oninput = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 140)}px`; };
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } };
    $('#sendBtn').onclick = () => (busy() ? stop() : send());
    composerState();
  }

  const busy = () => {
    const t = S.thread;
    if (!t || !t.id) return false;
    return t.messages.some((m) => m.status === 'running' || (m.role === 'team' && ['planning', 'running', 'reviewing'].includes(m.status)));
  };

  function teamSel() {
    const ids = (S.team && S.team.ids || []).filter(agent);
    const pick = ids.length >= 2 ? ids : S.agents.filter((a) => a.state !== 'limited').map((a) => a.id);
    const lead = S.team && pick.includes(S.team.lead) ? S.team.lead : (pick.find((id) => agent(id).provider === 'claude') || pick[0]);
    return { ids: pick, lead };
  }

  function composerState() {
    const who = $('#who');
    if (!who) return;
    const team = S.mode === 'team';
    if (!agent(S.pick)) S.pick = (S.agents.find((a) => a.state !== 'limited') || S.agents[0] || {}).id || '';
    const sel = teamSel();
    who.innerHTML = `<div class="seg ${team ? 'is-team' : ''}"><i class="ind"></i>
        <button data-m="solo" class="${team ? '' : 'on'}">${icon('chat', 13)}Solo</button>
        <button data-m="team" class="${team ? 'on' : ''}">${icon('team', 13)}Team</button></div>
      <button class="pickb" id="pickBtn">${team
        ? `<span class="faces">${sel.ids.slice(0, 4).map((id) => logo(agent(id).provider, 'xs')).join('')}</span><span>${sel.ids.length} accounts</span>`
        : agent(S.pick) ? `${logo(agent(S.pick).provider, 'xs')}<span>${esc(agent(S.pick).name)}</span>` : '<span>Pick account</span>'}${icon('down', 13)}</button>`;
    who.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => {
      if (b.dataset.m === 'team' && S.agents.length < 2) return toast('Team needs two accounts.', true);
      vib(); S.mode = b.dataset.m; composerState();
    }));
    $('#pickBtn').onclick = () => { vib(); sheet(); };
    const b = busy();
    const sb = $('#sendBtn');
    sb.classList.toggle('stop', b);
    sb.innerHTML = icon(b ? 'stop' : 'send', 18);
    $('#input').placeholder = team ? 'What should the team build?' : `Message ${(agent(S.pick) || {}).name || ''}…`;
    const sub = $('#ctSub');
    if (sub) {
      const tm = S.thread.messages.filter((m) => m.role === 'team').pop();
      sub.innerHTML = b ? `<span class="shim">${tm && ['planning', 'running', 'reviewing'].includes(tm.status) ? teamLine(tm) : 'Working…'}</span>` : esc(String(S.thread.workspace || '').split(/[\\/]/).filter(Boolean).pop() || '');
    }
  }

  function teamLine(m) {
    const done = m.tasks.filter((t) => ['done', 'error', 'stopped'].includes(t.status)).length;
    return m.status === 'planning' ? `${m.leadName} is planning` : m.status === 'reviewing' ? `${m.leadName} is reviewing` : `${done} of ${m.tasks.length} tasks done`;
  }

  // Bottom sheet: pick the account (solo) or the members and lead (team).
  function sheet() {
    const team = S.mode === 'team';
    const sel = teamSel();
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    const rows = () => S.agents.map((a, i) => {
      const on = team ? sel.ids.includes(a.id) : S.pick === a.id;
      return `<button class="row ${on ? 'on' : ''} ${a.state}" data-id="${a.id}" style="--i:${i};--c:${a.color}">${logo(a.provider)}<span class="r-t"><b>${esc(a.name)}</b><small>${a.state === 'working' ? 'Working' : a.state === 'limited' ? 'At plan limit' : 'Ready'}</small></span>
        ${team ? `<span class="crown ${sel.lead === a.id ? 'on' : ''}" data-lead="${a.id}" title="Lead">${icon('crown', 15)}</span>` : ''}<span class="tick">${icon('check', 14)}</span></button>`;
    }).join('');
    wrap.innerHTML = `<div class="sheet"><i class="grab"></i><h3>${team ? 'Team members' : 'Who answers'}</h3>
      ${team ? '<p class="hint">Tap to add or remove. Crown picks the lead who plans and reviews.</p>' : ''}
      <div class="rows">${rows()}</div><button class="done" id="sheetDone">Done</button></div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('in'));
    const close = () => { wrap.classList.remove('in'); setTimeout(() => wrap.remove(), 320); composerState(); };
    wrap.onclick = (e) => {
      if (e.target === wrap || e.target.id === 'sheetDone') return close();
      const lead = e.target.closest('[data-lead]');
      if (lead) { vib(); sel.lead = lead.dataset.lead; if (!sel.ids.includes(sel.lead)) sel.ids.push(sel.lead); save(); return redraw(); }
      const r = e.target.closest('.row');
      if (!r) return;
      vib();
      if (!team) { S.pick = r.dataset.id; localStorage.setItem('pick', S.pick); return close(); }
      const id = r.dataset.id;
      if (sel.ids.includes(id)) { if (sel.ids.length <= 2) return toast('A team needs two accounts.', true); sel.ids = sel.ids.filter((x) => x !== id); if (sel.lead === id) sel.lead = sel.ids[0]; } else sel.ids.push(id);
      save(); redraw();
    };
    const save = () => { S.team = { ids: sel.ids, lead: sel.lead }; localStorage.setItem('team', JSON.stringify(S.team)); };
    const redraw = () => { $('.rows', wrap).innerHTML = rows(); };
  }

  async function send() {
    const input = $('#input');
    const text = input.value.trim();
    if (!text || S.sending) return;
    vib(12);
    S.sending = true;
    const team = S.mode === 'team';
    const sel = teamSel();
    try {
      const r = await api('send', team ? { threadId: S.thread.id, text, mode: 'team', agentIds: sel.ids, leadId: sel.lead } : { threadId: S.thread.id, text, mode: 'solo', agentId: S.pick });
      input.value = '';
      input.style.height = 'auto';
      if (!S.thread.id) { await openChat(r.threadId); } else { const t = await api(`thread/${r.threadId}`); S.thread = t; renderChat(); }
    } catch (e) { toast(e.message, true); } finally { S.sending = false; }
  }

  async function stop() {
    vib(20);
    try { await api('stop', { threadId: S.thread.id }); toast('Stopping…'); } catch (e) { toast(e.message, true); }
  }

  // ---------- messages ----------
  function msgHtml(m) {
    if (m.role === 'user') return `<div class="m u" data-id="${m.id}"><div class="bub">${esc(m.text || '')}</div><small>${esc(m.toName || '')}</small></div>`;
    if (m.role === 'team') return teamHtml(m);
    const a = agent(m.agentId);
    const run = m.status === 'running';
    const tag = m.team ? `<span class="tag">${m.team.phase === 'plan' ? `${icon('crown', 11)}Lead · plan` : m.team.phase === 'review' ? `${icon('crown', 11)}Lead · review` : `#${esc(m.team.taskId)} ${esc(m.team.taskTitle || '')}`}</span>` : '';
    return `<div class="m a ${run ? 'run' : ''} ${m.error ? 'err' : ''}" data-id="${m.id}" style="--c:${m.color || (a && a.color) || '#8ea3d4'}">
      <div class="a-h">${logo(m.provider || (a && a.provider))}<b>${esc(m.agentName || '')}</b>${tag}</div>
      ${m.steps && m.steps.length ? `<div class="steps">${m.steps.map((s) => `<div class="stp ${s.done ? 'ok' : 'go'} ${s.err ? 'bad' : ''}"><i></i>${esc(s.label)}</div>`).join('')}</div>` : ''}
      ${m.text ? `<div class="md">${window.md(m.text)}</div>` : run ? `<div class="think"><i></i><i></i><i></i>${m.thinking ? `<span>${esc(m.thinking.split('\n').pop())}</span>` : ''}</div>` : ''}
      ${m.error ? `<div class="errt">${esc(m.error)}</div>` : ''}</div>`;
  }

  function teamHtml(m) {
    const live = ['planning', 'running', 'reviewing'].includes(m.status);
    const done = m.tasks.filter((t) => t.status === 'done').length;
    const pct = m.tasks.length ? Math.round((done / m.tasks.length) * 100) : m.status === 'planning' ? 8 : 100;
    return `<div class="m team ${m.status}" data-id="${m.id}"><div class="tc">
      <div class="tc-h"><span class="orb ${live ? 'live' : ''}">${icon('team', 15)}</span><div><b>Team run</b><small>Lead ${esc(m.leadName)} · ${esc(live ? teamLine(m) : m.status)}</small></div></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="tasks">${m.tasks.map((t) => `<div class="tk ${t.status}" style="--c:${t.color}"><i class="d"></i><span class="tt">${t.fix ? 'Fix · ' : t.check ? 'Check · ' : ''}${esc(t.title)}</span><span class="tw">${esc(t.agentName)}</span></div>`).join('') || '<div class="tk pending"><i class="d"></i><span class="tt shim">Lead is splitting the work…</span></div>'}</div>
      ${m.events && m.events.length ? `<div class="evs">${m.events.slice(-3).map((e) => `<div>${esc(e.text)}</div>`).join('')}</div>` : ''}
      ${m.summary && !live ? `<div class="md sum">${window.md(m.summary)}</div>` : ''}${m.error ? `<div class="errt">${esc(m.error)}</div>` : ''}</div></div>`;
  }

  function paintMsg(m, isNew) {
    const box = $('#msgs');
    if (!box) return;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const old = box.querySelector(`[data-id="${m.id}"]`);
    if (old) {
      old.outerHTML = msgHtml(m);
      const el = box.querySelector(`[data-id="${m.id}"]`);
      if (el) el.classList.add('still');
    } else box.insertAdjacentHTML('beforeend', msgHtml(m));
    if (near || isNew) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }

  // ---------- start ----------
  (async () => {
    try {
      Object.assign(S, await api('state'));
      S.online = true;
    } catch {}
    render();
    if (!S.unpaired) connect();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !S.unpaired) {
        connect();
        if (S.view === 'chat' && S.thread && S.thread.id) api(`thread/${S.thread.id}`).then((t) => { S.thread = t; renderChat(); }).catch(() => {});
      }
    });
  })();
})();
