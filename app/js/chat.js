/* global effortChipHtml, effortMenu, mpRender, ensureModels, modelInfo, prettyModel, effortName, EFFORT, S, MOD, memChip, memoryBox, projStep, forecast, cloneDialog, $, $$, esc, icon, call, fail, toast, setting, agent, prov, logo, md, Fx, hive, openMenu, closeMenu, setTitle, openThread, go, ago, dur, fmtN, wsName, askBox, confirmBox, seg, segInd, wireSeg, debounce, windows, untilTxt, openPanel, panelHtml, wirePanel, P, renderThreads */
// Chat: the message list, the team run card and the composer.
// Messages are patched in place by id, so streaming never re-draws the page.

// ---------- composer state ----------
const C = {
  mode: localStorage.getItem('mode') || 'solo',
  agentId: localStorage.getItem('agentId') || '',
  teamIds: JSON.parse(localStorage.getItem('teamIds') || '[]'),
  leadId: localStorage.getItem('leadId') || '',
  model: {}, effort: {},
  atts: [],
  skill: null, // { name, desc } suggested for the draft
  skillOff: false,
  slash: { open: false, items: [], sel: 0, cache: {} },
  models: {},
};
const saveC = () => {
  localStorage.setItem('mode', C.mode);
  localStorage.setItem('agentId', C.agentId);
  localStorage.setItem('teamIds', JSON.stringify(C.teamIds));
  localStorage.setItem('leadId', C.leadId);
};
function curAgent() {
  const t = S.thread;
  const pref = (t && t.agentId) || C.agentId;
  return S.agents.find((a) => a.id === pref) || S.agents[0] || null;
}
function teamList() {
  const ids = C.teamIds.filter((id) => S.agents.some((a) => a.id === id));
  return ids.length >= 2 ? ids : S.agents.slice(0, 4).map((a) => a.id);
}
const busyHere = () => !!(S.thread && S.thread.messages.some((m) => m.status === 'running' || (m.role === 'team' && !['done', 'error', 'stopped'].includes(m.status))));

function composerHtml(ctx = {}) {
  return `<div class="dock-in">
    <div class="ctx" id="ctx">${ctxHtml()}</div>
    <div class="composer ${C.mode === 'team' ? 'team-mode' : ''}" id="composer">
      ${Fx.mascots()}
      <div id="cStatus"></div>
      <div class="c-atts" id="cAtts" style="display:none"></div>
      <textarea class="draft" id="draft" rows="1" placeholder="${C.mode === 'team' ? 'Describe what the team should build…' : 'Ask anything, or type / for commands'}"></textarea>
      <div class="c-tools">
        <div class="left">
          <button class="round" id="cAttach" title="Attach files">${icon('plus', 16)}</button>
          <button class="round mic" id="cMic" title="Speak (${MOD} M)">${icon('mic', 16)}</button>
          ${seg([['solo', 'Solo', 'solo'], ['team', 'Team', 'team']], C.mode, 'sm')}
          <span id="cPick"></span>
        </div>
        <div class="right"><span id="cSkill"></span><button class="send" id="send" disabled title="Send">${icon('send', 17)}</button></div>
      </div>
    </div>
    <div class="under" id="under"></div>
  </div>`;
}

function ctxHtml() {
  const t = S.thread;
  const ws = t ? t.workspace : (C.ws || (S.config && S.config.defaultWorkspace));
  let h = `<button class="chip" id="wsBtn" title="${esc(ws)}">${icon('folder', 14)}<span>${esc(wsName(ws))}</span>${icon('down', 12)}</button>`;
  h += `<button class="chip" id="memBtn" title="Project memory: notes every account reads in this folder">${icon('bookmark', 14)}<span>Memory</span><em id="memCount"></em></button>`;
  if (t) h += `<button class="chip" id="gitBtn">${icon('branch', 14)}<span id="gitTxt">git</span></button>`;
  if (t && t.preview && t.preview.url) h += `<button class="chip on" data-panel="preview">${icon('device', 14)}<span>Preview</span></button>`;
  if (t && t.expo && t.expo.url) h += `<button class="chip on" data-panel="expo">${icon('qr', 14)}<span>Expo Go</span></button>`;
  return h;
}

// The composer keeps only the thinking chip; model and team live in the title bar (picker.js).
function pickHtml() {
  if (!S.agents.length) return `<button class="pick" data-go="settings:accounts">${icon('plus', 15)}<b>Add account</b></button>`;
  return effortChipHtml();
}

function underHtml() {
  if (setting('composerUsage') === false || !S.agents.length) return '';
  const list = C.mode === 'team' ? teamList().map(agent).filter(Boolean) : [curAgent()].filter(Boolean);
  return list.slice(0, 4).map((a) => {
    const live = S.agents.find((x) => x.id === a.id) || a;
    const w = windows(live);
    const p = (x) => (x && x.used != null ? Math.round(x.used) : null);
    const h5 = p(w.h5), d7 = p(w.d7);
    const cls = (v) => (v >= 90 ? 'bad' : v >= (setting('warnPct') || 80) ? 'warn' : '');
    return `<span class="u">${logo(live.provider, 'xs')}${list.length === 1 ? esc(live.name) : ''}${h5 != null ? `<span class="hide-sm">5h</span><span class="bar"><i class="${cls(h5)}" style="width:${h5}%"></i></span>${h5}%` : ''}${d7 != null ? `<span class="hide-sm">week</span><span class="bar"><i class="${cls(d7)}" style="width:${d7}%"></i></span>${d7}%` : ''}${h5 == null && d7 == null ? '<span>no plan numbers yet</span>' : ''}${fcTxt(w, list.length === 1)}</span>`;
  }).join('');
}

// The pace line: when the 5-hour window runs out at this rate, else when it resets.
function fcTxt(w, room) {
  const f = forecast(w.h5, 5 * 3600e3) || forecast(w.d7, 7 * 86400e3);
  if (f && f.hit) return `<span class="fc">${icon('warn', 11)}${esc(f.txt)}</span>`;
  if (room && w.h5 && w.h5.resetsAt) return `<span class="hide-sm">· resets in ${untilTxt(w.h5.resetsAt)}</span>`;
  return '';
}

function composerAgentsChanged() {
  mpRender();
  const p = $('#cPick');
  if (!p) return;
  const h = pickHtml();
  if (p._h !== h) { p._h = h; p.innerHTML = h; }
  const u = $('#under');
  if (u) { const uh = underHtml(); if (u._h !== uh) { u._h = uh; u.innerHTML = uh; } }
  syncBusy();
}
function syncBusy() {
  const c = $('#composer');
  if (!c) return;
  const busy = busyHere();
  c.classList.toggle('busy', busy);
  const b = $('#send');
  const has = $('#draft').value.trim() || C.atts.length;
  b.classList.toggle('stop', busy && !has);
  b.innerHTML = icon(busy && !has ? 'stop' : 'send', 17);
  b.title = busy && !has ? 'Stop' : 'Send';
  b.disabled = !busy && !has;
  const mb = $('#mascots');
  if (mb) mb.classList.toggle('busy', S.agents.some((a) => a.state === 'working'));
  const st = $('#cStatus');
  const run = S.thread && [...S.thread.messages].reverse().find((m) => m.role === 'team' && !['done', 'error', 'stopped'].includes(m.status));
  const sh = run ? `<div class="c-status">${icon('team', 14)}<span class="grow">${teamLine(run)}</span></div>` : '';
  if (st._h !== sh) { st._h = sh; st.innerHTML = sh; }
}

function autoGrow(d) {
  d.style.height = 'auto';
  d.style.height = `${Math.min(d.scrollHeight, innerHeight * 0.4)}px`;
}

function drawAtts() {
  const el = $('#cAtts');
  if (!el) return;
  el.style.display = C.atts.length ? '' : 'none';
  el.innerHTML = C.atts.map((f, i) => `<span class="att">${icon(/\.(png|jpe?g|gif|webp)$/i.test(f) ? 'image' : 'file', 13)}<span>${esc(wsName(f))}</span><button data-rm="${i}" title="Remove">${icon('x', 12)}</button></span>`).join('');
}

const pickSkill = debounce(async () => {
  const d = $('#draft');
  const el = $('#cSkill');
  if (!d || !el) return;
  const text = d.value.trim();
  if (setting('skills') === 'off' || text.length < 12 || text.startsWith('/')) { C.skill = null; el.innerHTML = ''; return; }
  const list = await call('skills:pick', text).catch(() => []);
  if ($('#draft') !== d) return;
  C.skill = list[0] || null;
  C.skillList = list;
  el.innerHTML = C.skill ? `<button class="skill-pick ${C.skillOff ? 'off' : ''}" id="skillBtn" title="${esc(C.skill.desc)}">${icon('book', 13)}<span>${esc(C.skillOff ? 'No skill' : C.skill.name)}</span></button>` : '';
}, 450);

function wireComposer(ctx = {}) {
  const d = $('#draft');
  const dock = $('#dock');
  composerAgentsChanged();
  drawAtts();
  wireSeg($('#composer'), (v) => {
    C.mode = v; saveC();
    $('#composer').classList.toggle('team-mode', v === 'team');
    d.placeholder = v === 'team' ? 'Describe what the team should build…' : 'Ask anything, or type / for commands';
    composerAgentsChanged();
  });
  requestAnimationFrame(() => segInd($('#composer')));
  d.oninput = () => { autoGrow(d); syncBusy(); slashUpdate(); pickSkill(); };
  d.onkeydown = (e) => {
    const sl = C.slash;
    if (sl.open && sl.items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sl.sel = (sl.sel + (e.key === 'ArrowDown' ? 1 : sl.items.length - 1)) % sl.items.length; slashDraw(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); slashPick(sl.sel); return; }
      if (e.key === 'Escape') { e.stopPropagation(); slashClose(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      const mod = e.ctrlKey || e.metaKey;
      if (setting('sendKey') === 'mod-enter' && !mod) return;
      e.preventDefault();
      sendNow();
    }
  };
  d.onblur = () => setTimeout(slashClose, 150);
  d.onpaste = (e) => {
    const files = [...((e.clipboardData || {}).files || [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) {
      const r = new FileReader();
      r.onload = async () => {
        try { const x = await call('attach:saveImage', { data: r.result, ext: (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg') }); C.atts.push(x.path); drawAtts(); syncBusy(); } catch (er) { fail(er); }
      };
      r.readAsDataURL(f);
    }
  };
  dock.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('#send')) return sendNow();
    if (t.closest('#cAttach')) { const f = await hive.pickFiles(); if (f.length) { C.atts.push(...f); drawAtts(); syncBusy(); } return; }
    const rm = t.closest('[data-rm]');
    if (rm) { C.atts.splice(+rm.dataset.rm, 1); drawAtts(); syncBusy(); return; }
    if (t.closest('#pickEffort')) return effortMenu(t.closest('#pickEffort'));
    if (t.closest('#skillBtn')) return skillMenu(t.closest('#skillBtn'));
    if (t.closest('#wsBtn')) return wsMenu(t.closest('#wsBtn'));
    if (t.closest('#memBtn')) return memoryBox(S.thread ? S.thread.workspace : C.ws || S.config.defaultWorkspace);
    if (t.closest('#cMic')) return voiceToggle();
    if (t.closest('#gitBtn')) return gitMenu(t.closest('#gitBtn'));
    const pn = t.closest('[data-panel]');
    if (pn) return openPanel(pn.dataset.panel);
    const g = t.closest('[data-go]');
    if (g) return go(g.dataset.go);
    const m = t.closest('.mascots .m');
    if (m) Fx.heart(m.classList.contains('ember') ? 'ember' : 'iris');
    const sp = t.closest('[data-slash]');
    if (sp) slashPick(+sp.dataset.slash);
  });
  autoGrow(d);
  if (S.thread) gitRefresh();
  memChip(S.thread ? S.thread.workspace : C.ws || S.config.defaultWorkspace);
}

// Puts text in the message box, ready to send.
function setDraft(text) {
  const d = $('#draft');
  if (!d) return;
  d.value = text;
  d.dispatchEvent(new Event('input'));
  d.focus();
  d.setSelectionRange(d.value.length, d.value.length);
}

// ---------- voice ----------
const VOICE = { on: false, rec: null };
function voiceUi(on) {
  VOICE.on = on;
  const b = $('#cMic');
  if (b) { b.classList.toggle('listening', on); b.title = on ? 'Stop listening' : `Speak (${MOD} M)`; }
  const c = $('#composer');
  if (c) c.classList.toggle('listening', on);
}
function voiceAdd(base, text) {
  const d = $('#draft');
  if (!d) return;
  d.value = base + (base && !/\s$/.test(base) && text ? ' ' : '') + text;
  autoGrow(d);
  syncBusy();
}
async function voiceToggle() {
  if (VOICE.on) { voiceUi(false); if (VOICE.rec) { try { VOICE.rec.stop(); } catch {} VOICE.rec = null; } return; }
  const d = $('#draft');
  if (!d) return;
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const winNative = hive.tauri && /Win/.test(navigator.platform);
  if (!winNative && !Rec) return toast('Speech input is not available on this system.', { err: true });
  voiceUi(true);
  if (!winNative) {
    const rec = new Rec();
    VOICE.rec = rec;
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    const base = d.value;
    rec.onresult = (e) => { let t = ''; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; voiceAdd(base, t.trim()); };
    rec.onerror = (e) => { if (e.error !== 'aborted' && e.error !== 'no-speech') toast(e.error === 'not-allowed' ? 'Microphone access was blocked.' : `Speech input stopped: ${e.error}`, { err: true }); };
    rec.onend = () => { if (VOICE.rec === rec) { VOICE.rec = null; voiceUi(false); } };
    try { rec.start(); } catch (er) { voiceUi(false); fail(er); }
    return;
  }
  // Windows: the system speech engine, one phrase at a time until two quiet turns.
  let quiet = 0;
  while (VOICE.on && quiet < 2) {
    const r = await call('voice:once', { lang: navigator.language || 'en-US' }).catch((e) => { fail(e); return null; });
    if (!r) break;
    if (!VOICE.on) break;
    if (r.text) { quiet = 0; const dd = $('#draft'); if (dd) voiceAdd(dd.value, r.text); } else quiet++;
  }
  voiceUi(false);
}

// ---------- pickers ----------
function teamMenu(btn, o = {}) {
  const draw = () => {
    const ids = teamList();
    return [
      { head: 'Team members' },
      ...S.agents.map((a) => ({ label: a.name, sub: prov(a.provider).label, logo: a.provider, on: ids.includes(a.id), keep: true, fn: () => {
        const cur = teamList();
        C.teamIds = cur.includes(a.id) ? cur.filter((x) => x !== a.id) : [...cur, a.id];
        if (C.teamIds.length < 2) toast('A team needs at least two accounts.');
        saveC(); composerAgentsChanged(); reopen();
      } })),
      'sep', { head: 'Lead (plans and checks)' },
      ...ids.map(agent).filter(Boolean).map((a) => ({ label: a.name, logo: a.provider, on: (C.leadId || ids[0]) === a.id, keep: true, fn: () => { C.leadId = a.id; saveC(); composerAgentsChanged(); reopen(); } })),
    ];
  };
  const opts = o.down ? {} : { up: true };
  const reopen = () => { const b = $('#mpBtn') || btn; if (b && b.isConnected) openMenu(b, draw(), opts); };
  openMenu(btn, draw(), opts);
}
function skillMenu(btn) {
  const list = C.skillList || [];
  openMenu(btn, [
    { head: 'Skill for this message' },
    ...list.map((k) => ({ label: k.name, sub: k.desc, icon: 'book', on: !C.skillOff && C.skill && C.skill.name === k.name, fn: () => { C.skill = k; C.skillOff = false; pickSkillDraw(); } })),
    { label: 'No skill', icon: 'x', on: C.skillOff, fn: () => { C.skillOff = true; pickSkillDraw(); } },
    'sep', { label: 'Skill library', icon: 'settings', fn: () => go('settings:skills') },
  ], { up: true, alignRight: true });
}
function pickSkillDraw() {
  const el = $('#cSkill');
  if (el && C.skill) el.innerHTML = `<button class="skill-pick ${C.skillOff ? 'off' : ''}" id="skillBtn" title="${esc(C.skill.desc)}">${icon('book', 13)}<span>${esc(C.skillOff ? 'No skill' : C.skill.name)}</span></button>`;
}
async function wsMenu(btn) {
  const t = S.thread;
  const cur = t ? t.workspace : C.ws || S.config.defaultWorkspace;
  const recent = [...new Set([S.config.defaultWorkspace, ...(S.config.recent || []), ...S.threads.map((x) => x.workspace)].filter(Boolean))].slice(0, 8);
  const set = async (p) => {
    if (!p) return;
    call('recent:add', p).then((r) => { S.config.recent = r; }).catch(() => {});
    if (t) { await call('thread:update', { id: t.id, patch: { workspace: p } }).catch(fail); t.workspace = p; }
    else C.ws = p;
    $('#ctx').innerHTML = ctxHtml();
    if (t) gitRefresh();
    memChip(p);
  };
  openMenu(btn, [
    { head: 'Working folder' },
    ...recent.map((p) => ({ label: wsName(p), sub: p, icon: 'folder', on: p === cur, fn: () => set(p) })),
    'sep',
    { label: 'Choose folder…', icon: 'plus', fn: async () => set(await hive.pickFolder('Pick the working folder')) },
    ...(t ? [] : [{ label: 'Clone from GitHub…', icon: 'github', fn: cloneDialog }]),
    ...(cur ? [{ label: 'Open in file explorer', icon: 'external', fn: () => hive.openPath(cur) }] : []),
  ], { up: true });
}
async function gitRefresh() {
  const t = S.thread;
  if (!t) return;
  const g = await call('git:info', t.workspace).catch(() => null);
  if (!S.thread || S.thread.id !== t.id) return;
  S.git = g;
  const el = $('#gitTxt');
  if (el) el.textContent = g && g.repo ? `${g.branch || 'detached'}${g.changed ? ` · ${g.changed} changed` : ''}` : 'No git';
  const n = $('#chgN');
  if (n) n.textContent = g && g.changed ? (g.changed > 99 ? '99+' : String(g.changed)) : '';
}
function gitMenu(btn) {
  const g = S.git || {};
  const cwd = S.thread && S.thread.workspace;
  if (!g.repo) {
    return openMenu(btn, [{ label: 'Start git here', icon: 'branch', fn: () => call('git:init', cwd).then(gitRefresh).catch(fail) }, { label: 'GitHub for this project', icon: 'github', fn: () => openPanel('github') }], { up: true });
  }
  openMenu(btn, [
    { head: g.github || 'Branches' },
    ...(g.branches || []).slice(0, 10).map((b) => ({ label: b, icon: 'branch', on: b === g.branch, fn: () => call('git:checkout', { cwd, branch: b }).then(gitRefresh).catch(fail) })),
    'sep',
    { label: 'New branch…', icon: 'plus', fn: async () => { const b = await askBox('New branch', 'Branch name', '', 'Create'); if (b) call('git:checkout', { cwd, branch: b, create: true }).then(gitRefresh).catch(fail); } },
    { label: 'See changes and commit', icon: 'diff', fn: () => openPanel('changes') },
    { label: 'GitHub for this project', icon: 'github', fn: () => openPanel('github') },
  ], { up: true });
}

// ---------- slash commands ----------
async function slashUpdate() {
  const d = $('#draft');
  const v = d.value;
  const m = /^\/([\w:.-]*)$/.exec(v);
  if (!m || C.mode === 'team') return slashClose();
  const a = curAgent();
  if (!a) return;
  if (!C.slash.cache[a.id]) C.slash.cache[a.id] = (await call('abilities:scan', { id: a.id, workspace: S.thread && S.thread.workspace }).catch(() => ({ items: [] }))).items || [];
  const q = m[1].toLowerCase();
  C.slash.items = C.slash.cache[a.id].filter((x) => x.kind === 'command' || x.kind === 'skill').filter((x) => !q || x.name.toLowerCase().includes(q)).slice(0, 30);
  C.slash.sel = 0;
  C.slash.open = !!C.slash.items.length;
  slashDraw();
}
function slashDraw() {
  let p = $('#slashPop');
  if (!C.slash.open) { if (p) p.remove(); return; }
  if (!p) { p = document.createElement('div'); p.className = 'pop'; p.id = 'slashPop'; $('#composer').appendChild(p); }
  p.innerHTML = C.slash.items.map((x, i) => `<button class="pop-item ${i === C.slash.sel ? 'on' : ''}" data-slash="${i}">${icon(x.kind === 'skill' ? 'book' : 'hash', 14)}<b>/${esc(x.name)}</b><span>${esc(x.desc || '')}</span></button>`).join('');
  const on = p.querySelector('.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
function slashPick(i) {
  const x = C.slash.items[i];
  if (!x) return;
  const d = $('#draft');
  d.value = `/${x.name} `;
  slashClose();
  d.focus();
  syncBusy();
}
function slashClose() { C.slash.open = false; const p = $('#slashPop'); if (p) p.remove(); }

// ---------- send ----------
async function sendNow() {
  const d = $('#draft');
  const text = d.value.trim();
  if (!text && !C.atts.length) {
    if (busyHere() && S.thread) { call('team:stop', S.thread.id).catch(() => {}); S.thread.messages.filter((m) => m.status === 'running').forEach((m) => call('agent:stop', { id: m.agentId, threadId: S.thread.id }).catch(() => {})); }
    return;
  }
  const rem = /^\/remember\s+([\s\S]+)/i.exec(text);
  if (rem) {
    const cwd = S.thread ? S.thread.workspace : C.ws || S.config.defaultWorkspace;
    try { await call('memory:add', { cwd, line: rem[1].trim() }); d.value = ''; autoGrow(d); syncBusy(); toast(`Saved to ${wsName(cwd)} memory.`, { icon: 'bookmark' }); memChip(cwd); } catch (e) { fail(e); }
    return;
  }
  if (!S.agents.length) { toast('Add an account first.', { err: true }); return go('settings:accounts'); }
  const ids = teamList();
  if (C.mode === 'team' && ids.length < 2) return toast('Pick at least two accounts for team mode.', { err: true });
  let t = S.thread;
  const atts = C.atts.slice();
  const skill = C.skillOff ? '' : C.skill ? C.skill.name : null;
  if (VOICE.on) voiceToggle();
  d.placeholder = C.mode === 'team' ? 'Describe what the team should build…' : 'Ask anything, or type / for commands';
  d.value = '';
  C.atts = [];
  C.skill = null; C.skillOff = false;
  $('#cSkill').innerHTML = '';
  drawAtts();
  autoGrow(d);
  syncBusy();
  try {
    if (!t) {
      const a = curAgent();
      t = await call('thread:new', { workspace: C.ws || S.config.defaultWorkspace, agentId: C.mode === 'solo' && a ? a.id : null });
      t.messages = t.messages || [];
      S.open[t.id] = t;
      C.ws = null;
      await openThread(t.id);
    }
    if (C.mode === 'team') {
      await call('team:send', { threadId: t.id, agentIds: ids, leadId: ids.includes(C.leadId) ? C.leadId : ids[0], text: atts.length ? `${text}\n\nFiles:\n${atts.map((f) => `- ${f}`).join('\n')}` : text, picks: {} });
    } else {
      const a = curAgent();
      await call('chat:send', { threadId: t.id, agentId: a.id, text, attachments: atts, model: C.model[a.id] || '', effort: C.effort[a.id] || '', skill });
    }
  } catch (e) {
    fail(e);
    const dd = $('#draft');
    if (dd && !dd.value) { dd.value = text; C.atts = atts; drawAtts(); autoGrow(dd); syncBusy(); }
  }
}

// ---------- the chat view ----------
const V = { stick: true, els: new Map(), pending: new Set(), raf: 0, shown: new Set() };

function renderChat(t) {
  setTitle(`<b id="tName" title="Rename">${esc(t.title || 'New chat')}</b>`,
    `<button class="icon-btn" data-panel="preview" title="Phone preview">${icon('device', 17)}</button>
     <button class="icon-btn badged" data-panel="changes" title="Changes in this folder">${icon('diff', 17)}<em id="chgN"></em></button>
     <button class="icon-btn hide-sm" data-panel="github" title="GitHub for this project">${icon('github', 17)}</button>
     <button class="icon-btn hide-sm" data-panel="term" title="Terminal">${icon('terminal', 17)}</button>
     <button class="icon-btn" id="chatMore" title="More">${icon('more', 17)}</button>`);
  const main = $('#main');
  main.innerHTML = `<div class="chat"><div class="chat-main">
      <div class="msgs" id="msgs"><div class="msgs-in" id="msgsIn"></div></div>
      <button class="to-bottom" id="toBottom" title="Jump to the latest">${icon('down', 16)}</button>
      <div class="dock" id="dock">${composerHtml()}</div>
    </div><div id="panelSlot"></div></div>`;
  V.els.clear();
  V.stick = true;
  const inner = $('#msgsIn');
  const frag = document.createDocumentFragment();
  for (const m of t.messages) {
    const el = msgEl(m);
    if (el) frag.appendChild(el);
  }
  inner.appendChild(frag);
  if (!t.messages.length) inner.innerHTML = '';
  const box = $('#msgs');
  box.scrollTop = box.scrollHeight;
  const tb = $('#toBottom');
  box.onscroll = () => { V.stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80; tb.classList.toggle('show', box.scrollHeight - box.scrollTop - box.clientHeight > 320); };
  const dk = $('#dock');
  new ResizeObserver(() => { const cm = dk.parentElement; if (cm) cm.style.setProperty('--dock-h', `${dk.offsetHeight}px`); }).observe(dk);
  tb.onclick = () => { box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' }); V.stick = true; };
  // Keep the bottom in view while content above grows (pictures, code blocks).
  new ResizeObserver(() => { if (V.stick) box.scrollTop = box.scrollHeight; }).observe(inner);
  box.addEventListener('click', msgClick);
  $('#tActs').onclick = (e) => {
    const pn = e.target.closest('[data-panel]');
    if (pn) return openPanel(pn.dataset.panel, true);
    if (e.target.closest('#chatMore')) chatMore(e.target.closest('#chatMore'));
  };
  $('#tName').onclick = async () => { const v = await askBox('Rename chat', 'Name', t.title); if (v) { t.title = v; $('#tName').textContent = v; call('thread:update', { id: t.id, patch: { title: v } }).catch(fail); } };
  wireComposer();
  if (P.open) openPanel(P.tab); else chatLinks(true);
  setTimeout(() => { const d = $('#draft'); if (d && innerWidth > 640) d.focus(); }, 30);
}

function chatMore(btn) {
  const t = S.thread;
  openMenu(btn, [
    { label: 'Terminal', icon: 'terminal', fn: () => openPanel('term') },
    { label: 'GitHub for this project', icon: 'github', fn: () => openPanel('github') },
    { label: 'Project memory', icon: 'bookmark', fn: () => memoryBox(t.workspace) },
    'sep',
    { label: 'Open folder', icon: 'folder', fn: () => hive.openPath(t.workspace) },
    { label: 'Copy chat as text', icon: 'copy', fn: () => hive.copy(t.messages.filter((m) => m.text).map((m) => `${m.role === 'user' ? 'You' : m.agentName || 'AI'}: ${m.text}`).join('\n\n')).then(() => toast('Copied.')) },
    { label: 'Duplicate', icon: 'copy', fn: () => call('thread:duplicate', t.id).then((n) => openThread(n.id)).catch(fail) },
    'sep',
    { label: 'Delete chat', icon: 'trash', danger: true, fn: async () => { if (await confirmBox('Delete this chat?', 'Files in the folder stay.', 'Delete', true)) { await call('thread:delete', t.id).catch(fail); go('home'); } } },
  ], { alignRight: true });
}

// When a dev server link shows up, offer the preview (and open it once on wide windows).
function chatLinks(auto) {
  const t = S.thread;
  if (!t) return;
  const c = $('#ctx');
  if (c) { c.innerHTML = ctxHtml(); gitRefresh(); memChip(t.workspace); }
  if (auto && t.preview && t.preview.url && !P.open && innerWidth > 1100 && !P.seen[t.id + t.preview.url]) {
    P.seen[t.id + t.preview.url] = 1;
    openPanel('preview');
  }
  if (P.open && typeof panelLinks === 'function') panelLinks();
}

function chatAgentsChanged() { composerAgentsChanged(); }

// ---------- message elements ----------
function msgEl(m) {
  const el = document.createElement('div');
  el.className = `m ${m.role === 'user' ? 'm-user' : m.role === 'team' ? 'm-team' : 'm-ai'}`;
  el.dataset.id = m.id;
  // A team member's reply lives folded under the team card; a task row opens it.
  if (m.role === 'assistant' && m.team && m.team.teamId) {
    el.classList.add('sub');
    el.dataset.team = m.team.teamId;
    el.dataset.part = m.team.taskId || m.team.phase || '';
    if (V.shown.has(`${m.team.teamId}|${el.dataset.part}`) || V.shown.has(`${m.team.teamId}|*`)) el.classList.add('show');
  }
  V.els.set(m.id, el);
  paint(el, m, true);
  return el;
}
// Adds or patches one message. Called for every streamed update.
function chatMsg(m) {
  const inner = $('#msgsIn');
  if (!inner) return;
  let el = V.els.get(m.id);
  if (!el) {
    el = msgEl(m);
    el.classList.add('in');
    inner.appendChild(el);
    if (m.role === 'user') V.stick = true;
  } else {
    el._m = m;
    V.pending.add(el);
    if (!V.raf) V.raf = requestAnimationFrame(flush);
  }
  syncBusy();
}
function flush() {
  V.raf = 0;
  for (const el of V.pending) if (el.isConnected) paint(el, el._m);
  V.pending.clear();
  if (V.stick) { const b = $('#msgs'); if (b) b.scrollTop = b.scrollHeight; }
}

function paint(el, m, first) {
  el._m = m;
  if (m.role === 'user') { if (first) el.innerHTML = userHtml(m); return; }
  if (m.role === 'team') { const h = teamHtml(m); if (el._h !== h) { el._h = h; el.innerHTML = h; } return; }
  // Assistant: build the frame once, then patch the parts that changed.
  if (first || !el._frame) {
    el._frame = true;
    el.innerHTML = `${logo(m.provider, 'md')}<div class="m-main" style="min-width:0">
      <div class="m-head"><b>${esc(m.agentName || 'AI')}</b><span class="meta"></span><span class="acts"><button class="icon-btn sm" data-retry title="Try again">${icon('refresh', 14)}</button><button class="icon-btn sm" data-remember title="Save a note to project memory">${icon('bookmark', 14)}</button><button class="icon-btn sm" data-copy title="Copy">${icon('copy', 14)}</button></span></div>
      <div class="think"></div><div class="acts-line"></div><div class="steps"></div><div class="m-body md"></div><div class="m-errbox"></div><div class="m-foot"></div></div>`;
    el._p = { meta: $('.meta', el), think: $('.think', el), line: $('.acts-line', el), steps: $('.steps', el), body: $('.m-body', el), err: $('.m-errbox', el), foot: $('.m-foot', el) };
  }
  const p = el._p;
  const running = m.status === 'running';
  el.classList.toggle('running', running);
  el.classList.toggle('in-team', !!(m.team && m.team.teamId));
  const tm = m.team && m.team.taskTitle ? `#${esc(m.team.taskId || '')} ${esc(m.team.taskTitle)}` : m.team && m.team.phase === 'plan' ? 'planning' : m.team && m.team.phase === 'review' ? 'review' : '';
  set(p.meta, 'h', [tm, m.model ? (modelInfo(agent(m.agentId), m.model) || { name: prettyModel(m.model) }).name : '', m.effort ? effortName(m.effort) + (m.autoEffort ? ' (auto)' : '') : '', running ? '' : ago(m.t)].filter(Boolean).map(esc).join(' · '));
  const th = running && m.thinking && !m.text ? esc(m.thinking.slice(-400)) : '';
  set(p.think, 'h', th);
  p.think.style.display = th ? '' : 'none';
  // One quiet line for what it did, with the steps folded under it.
  const steps = m.steps || [];
  const sig = steps.map((s) => `${s.id}:${s.output == null ? 0 : 1}:${s.isError ? 1 : 0}`).join(',');
  if (p.steps._sig !== sig) {
    p.steps._sig = sig;
    p.steps.innerHTML = steps.map(stepHtml).join('');
  }
  const lineH = steps.length ? `${icon('right', 13, 'chev')}<span class="sum">${stepSummary(steps, running)}</span>` : '';
  set(p.line, 'h', lineH);
  p.line.style.display = steps.length ? '' : 'none';
  // Text: markdown is re-rendered only when it changed, at most once a frame.
  const txt = m.text || '';
  if (p.body._t !== txt) {
    p.body._t = txt;
    p.body.innerHTML = txt ? md(txt) : '';
  }
  if (!txt && running && !steps.length && !th) p.body.innerHTML = `<span class="typing"><span class="shine">Thinking</span><span class="t-sec" data-t0="${m.t || Date.now()}"></span></span>`, p.body._t = null;
  p.body.classList.toggle('live', running && !!txt);
  // The moment a reply finishes: footer pills rise in, the token count runs up.
  const justDone = el._wasRun && !running;
  el._wasRun = running;
  const err = m.status === 'error' && (m.error || m.errorDetail) ? `<div class="m-err">${icon('warn', 15)}<div>${esc(m.error || 'Something went wrong.')}${m.errorDetail ? `<div class="faint" style="margin-top:4px;white-space:pre-wrap;font-size:12px">${esc(m.errorDetail.slice(0, 600))}</div>` : ''}</div></div>` : '';
  set(p.err, 'h', err);
  const u = m.usage || {};
  const edited = steps.some((s) => (s.files || []).length || (s.type === 'tool' && /write|edit|patch|create/i.test(s.name || '')));
  const foot = running ? '' : [edited ? `<button class="pill link-pill" data-panel="changes">${icon('diff', 12)}View changes</button>` : '', m.ms ? `<span class="pill">${icon('clock', 12)}${dur(m.ms)}</span>` : '', u.input || u.output ? `<span class="pill">${fmtN((u.input || 0) + (u.output || 0))} tokens</span>` : '', m.skill ? `<span class="skill-tag">${icon('book', 11)}${esc(m.skill)}</span>` : '', m.status === 'stopped' ? '<span>stopped</span>' : ''].filter(Boolean).join('');
  set(p.foot, 'h', foot);
  p.foot.style.display = foot ? '' : 'none';
  if (justDone && m.status === 'done') {
    el.classList.remove('done-in');
    void el.offsetWidth;
    el.classList.add('done-in');
    setTimeout(() => el.classList.remove('done-in'), 1400);
    const tok = [...p.foot.querySelectorAll('.pill')].find((x) => /tokens$/.test(x.textContent));
    if (tok) countUp(tok, (u.input || 0) + (u.output || 0));
  }
}
// Runs a number up to its value, so a finished reply's token count lands with a little motion.
function countUp(el, n) {
  if (document.documentElement.dataset.motion === 'off' || n < 10) return;
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 700);
    el.textContent = `${fmtN(Math.round(n * (1 - Math.pow(1 - k, 3))))} tokens`;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
// One clock for every "Thinking · 4s" on screen.
setInterval(() => {
  for (const s of document.querySelectorAll('.t-sec[data-t0]')) {
    const sec = Math.max(0, Math.round((Date.now() - +s.dataset.t0) / 1000));
    const txt = sec < 1 ? '' : sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
    if (s.textContent !== txt) s.textContent = txt;
  }
}, 1000);
function set(el, k, v) { if (el['_' + k] !== v) { el['_' + k] = v; el.innerHTML = v; } }

function stepSummary(steps, running) {
  const cmds = steps.filter((s) => s.type === 'command').length;
  const files = new Set(steps.flatMap((s) => s.files || []));
  const edits = steps.filter((s) => s.type === 'tool' && /write|edit|patch|create/i.test(s.name || '')).length;
  const reads = steps.filter((s) => s.type === 'tool' && /read|view|grep|glob|search|list/i.test(s.name || '')).length;
  if (running) {
    const cur = [...steps].reverse().find((s) => s.output == null) || steps[steps.length - 1];
    const what = cur.type === 'command' ? cur.command : [cur.name, cur.detail].filter(Boolean).join(' ');
    return `<span class="now">${esc(String(what || '').slice(0, 120))}</span>`;
  }
  const parts = [];
  if (edits || files.size) parts.push(`edited ${Math.max(edits, files.size)} file${Math.max(edits, files.size) === 1 ? '' : 's'}`);
  if (cmds) parts.push(`ran ${cmds} command${cmds === 1 ? '' : 's'}`);
  if (reads) parts.push(`read ${reads}`);
  const other = steps.length - cmds - edits - reads;
  if (!parts.length || other > 0) parts.push(`${other > 0 && parts.length ? other : steps.length} step${(other > 0 && parts.length ? other : steps.length) === 1 ? '' : 's'}`);
  const s = parts.join(', ');
  return s[0].toUpperCase() + s.slice(1);
}
function stepHtml(s) {
  const st = s.output == null ? 'run' : s.isError ? 'err' : 'ok';
  const ic = st === 'run' ? '' : icon(st === 'err' ? 'x' : 'check', 12);
  const label = s.type === 'command' ? `<code>${esc(s.command || '')}</code>` : `<span>${esc(s.name || 'tool')}</span>${s.detail ? `<code>${esc(s.detail)}</code>` : ''}`;
  const out = s.output ? `<pre>${esc(String(s.output).slice(-4000))}</pre>` : '';
  return `<div class="step"><span class="s-ic ${st}">${ic}</span>${out ? `<details><summary>${label}</summary>${out}</details>` : label}</div>`;
}
function userHtml(m) {
  const atts = (m.attachments || []).map((f) => `<span class="att">${icon(/\.(png|jpe?g|gif|webp)$/i.test(f) ? 'image' : 'file', 13)}<span>${esc(wsName(f))}</span></span>`).join('');
  const to = m.team === true ? `${icon('team', 12)}to team` : m.toName ? `to ${esc(m.toName)}` : '';
  return `${to ? `<div class="to">${to}</div>` : ''}<div class="bubble">${esc(m.command ? `/${m.command} ${m.text}` : m.text)}</div>${atts ? `<div class="att-row">${atts}</div>` : ''}
    <div class="u-acts"><button class="icon-btn sm" data-uedit title="Edit in the message box">${icon('edit', 14)}</button><button class="icon-btn sm" data-ucopy title="Copy">${icon('copy', 14)}</button></div>`;
}

// ---------- the team run: a plain plan list ----------
function teamLine(m) {
  const tasks = m.tasks || [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const work = tasks.filter((t) => t.status === 'running').map((t) => t.agentName);
  if (m.status === 'planning' || !tasks.length) return `${esc(m.leadName || 'Lead')} is planning…`;
  if (m.status === 'reviewing') return `${esc(m.leadName || 'Lead')} is checking the work…`;
  return `${done} of ${tasks.length} done${work.length ? ` · ${esc([...new Set(work)].join(', '))} working` : ''}${m.etaAt ? ` · about ${untilTxt(m.etaAt)} left` : ''}`;
}
function teamHtml(m) {
  const tasks = m.tasks || [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const live = !['done', 'error', 'stopped'].includes(m.status);
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : live ? 4 : 100;
  const lead = agent(m.leadId) || { provider: 'custom' };
  const sub = live ? teamLine(m) : m.status === 'done' ? `${done} of ${tasks.length} done${m.ended && m.t ? ` · ${dur(m.ended - m.t)}` : ''}` : m.status === 'stopped' ? 'Stopped' : esc(m.error || 'Failed');
  const rows = tasks.map((t) => {
    const ic = t.status === 'done' ? icon('check', 11) : t.status === 'error' || t.status === 'stopped' ? icon('x', 10) : '';
    const time = t.startedAt ? dur((t.endedAt || Date.now()) - t.startedAt) : '';
    const after = (t.after || []).length ? `<small>after ${t.after.map((x) => `#${esc(x)}`).join(', ')}</small>` : '';
    return `<div class="task ${esc(t.status)} ${V.shown.has(`${m.id}|${t.id}`) ? 'open' : ''}" data-part="${esc(t.id)}" role="button" tabindex="0"><span class="tk-st">${ic}</span><div class="tk-t">${t.check ? '<span class="kind">Check</span>' : t.fix ? '<span class="kind fix">Fix</span>' : ''}<span>${esc(t.title)}</span>${after}</div>
      <div class="tk-who">${logo((agent(t.agentId) || {}).provider || 'custom', 'xs')}${esc(t.agentName)}<em>${time}</em></div></div>`;
  }).join('');
  const sum = !live && m.summary ? `<div class="run-sum md">${md(m.summary)}</div>` : '';
  const all = V.shown.has(`${m.id}|*`);
  const foot = `<div class="run-foot"><button class="link" data-showall="${m.id}">${all ? 'Hide the work' : 'Show the work'}</button><span class="faint">${[m.leadName ? `plan and check by ${esc(m.leadName)}` : '', tasks.length ? `${tasks.length} task${tasks.length > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}</span></div>`;
  return `<div class="run ${live ? 'live' : ''}">
    <div class="run-head"><div class="lead">${logo(lead.provider, 'md')}<div><div class="goal">${esc(m.direct ? m.leadName + ' answered' : m.goal || 'Team run')}</div><div class="sub">${m.round ? `Fix round ${m.round} · ` : ''}${sub}</div></div></div>
      ${live ? `<button class="btn sm ghost" data-stopteam>${icon('stop', 12)}Stop</button>` : ''}</div>
    <div class="run-prog"><i style="width:${pct}%"></i></div>
    ${teamFlow(m)}${rows ? `<div class="tasks">${rows}</div>` : ''}${sum}${foot}</div>`;
}

// A live map of the team run: the lead's plan, each task in the column its dependencies put it
// in, and the lead's check at the end. Lines light up and flow as work moves along them.
// When each node or line first finished, so its draw-in keeps playing smoothly across re-renders.
const FLOW_SEEN = new Map();
function flowFresh(m, key) {
  if (!FLOW_SEEN.has(key)) FLOW_SEEN.set(key, m.status === 'done' && Date.now() - (m.ended || 0) > 4000 ? 0 : Date.now());
  const age = Date.now() - FLOW_SEEN.get(key);
  return age < 650 ? ` new" style="--ad:-${age}ms` : '';
}
function teamFlow(m) {
  const tasks = m.tasks || [];
  if (!tasks.length) return '';
  const byId = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const depth = {};
  const dep = (t, seen = new Set()) => {
    const k = String(t.id);
    if (depth[k] != null) return depth[k];
    if (seen.has(k)) return 0;
    seen.add(k);
    const ups = (t.after || []).map((x) => byId[String(x)]).filter(Boolean);
    depth[k] = ups.length ? 1 + Math.max(...ups.map((u) => dep(u, seen))) : 0;
    return depth[k];
  };
  tasks.forEach((t) => dep(t));
  const cols = [];
  tasks.forEach((t) => { const d = depth[String(t.id)]; (cols[d] = cols[d] || []).push(t); });
  const st = m.status;
  const leadSt = st === 'planning' ? 'running' : 'done';
  const checkSt = st === 'reviewing' ? 'running' : st === 'done' ? 'done' : ['error', 'stopped'].includes(st) && tasks.every((t) => t.status === 'done') ? 'error' : 'pending';
  const GX = 74, GY = 38, R = 13, PAD = 20;
  const rows = Math.max(...cols.map((c) => c.length));
  const H = PAD * 2 + (rows - 1) * GY;
  const W = PAD * 2 + (cols.length + 1) * GX;
  const mid = H / 2;
  const pos = {};
  pos.lead = [PAD, mid];
  cols.forEach((c, ci) => c.forEach((t, ri) => { pos[String(t.id)] = [PAD + (ci + 1) * GX, mid + (ri - (c.length - 1) / 2) * GY]; }));
  pos.check = [PAD + (cols.length + 1) * GX, mid];
  const stOf = (k) => (k === 'lead' ? leadSt : k === 'check' ? checkSt : (byId[k] || {}).status || 'pending');
  const edges = [];
  tasks.forEach((t) => {
    const ups = (t.after || []).map(String).filter((x) => byId[x]);
    (ups.length ? ups : ['lead']).forEach((u) => edges.push([u, String(t.id)]));
  });
  const hasDown = new Set(edges.map((e) => e[0]));
  tasks.forEach((t) => { if (!hasDown.has(String(t.id))) edges.push([String(t.id), 'check']); });
  // Keep the flowing dashes in step across re-renders.
  const ph = `animation-delay:-${Date.now() % 900}ms`;
  const path = ([a, b]) => {
    const [x1, y1] = pos[a], [x2, y2] = pos[b];
    const dx = (x2 - x1) / 2;
    return `M${x1 + R} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2 - R} ${y2}`;
  };
  const eh = edges.map((e) => {
    const a = stOf(e[0]), b = stOf(e[1]);
    let cls = a === 'done' && b === 'done' ? 'lit' : a === 'done' && b === 'running' ? 'flow' : a === 'done' ? 'ready' : '';
    // Draw-in plays once, the first time a line lights up.
    const key = `${m.id}|${e[0]}>${e[1]}`;
    if (cls === 'lit') cls += flowFresh(m, key);
    return `<path class="fe ${cls}" d="${path(e)}" ${cls === 'flow' ? `style="${ph}"` : ''}/>`;
  }).join('');
  const node = (k, label, title, s, prov) => {
    const [x, y] = pos[k];
    const key = `${m.id}|${k}`;
    const fresh = s === 'done' ? flowFresh(m, key) : '';
    const mark = s === 'done' ? '<path class="fn-tick" d="M-4.5 0.5l3 3 6-6.5"/>' : s === 'error' || s === 'stopped' ? '<path class="fn-x" d="M-3.5 -3.5l7 7M3.5 -3.5l-7 7"/>' : `<text y="4">${esc(label)}</text>`;
    return `<g class="fn ${s}${fresh}" transform="translate(${x} ${y})" ${k !== 'lead' && k !== 'check' ? `data-part="${esc(k)}"` : ''}><title>${esc(title)}</title>${s === 'running' ? `<circle class="fn-halo" r="${R + 2}" style="${ph}"/>` : ''}<circle class="fn-base" r="${R}"/><circle class="fn-c" r="${R}"/>${mark}${prov ? `<circle class="fn-who" cx="${R - 3}" cy="${-R + 3}" r="3.5" style="fill:${esc(prov)}"/>` : ''}</g>`;
  };
  const color = (t) => (agent(t.agentId) || {}).color || '';
  const nh = [
    node('lead', 'P', `Plan · ${m.leadName || 'lead'}`, leadSt, ''),
    ...tasks.map((t) => node(String(t.id), `${t.id}`.slice(0, 3), `#${t.id} ${t.title} · ${t.agentName || ''} · ${t.status}`, t.status || 'pending', color(t))),
    node('check', '✓', `Check · ${m.leadName || 'lead'}`, checkSt, ''),
  ].join('');
  return `<div class="flow"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Team progress">${eh}${nh}</svg></div>`;
}

// ---------- clicks inside messages ----------
async function msgClick(e) {
  const t = e.target;
  const line = t.closest('.acts-line');
  if (line) { line.classList.toggle('open'); line.nextElementSibling.classList.toggle('open'); return; }
  const pn = t.closest('[data-panel]');
  if (pn) return openPanel(pn.dataset.panel);
  const rb = t.closest('[data-remember]');
  if (rb) {
    const m = rb.closest('.m')._m;
    const sel = String(getSelection() || '').trim();
    const first = sel || String(m.text || '').split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('```')) || '';
    const v = await askBox('Save to project memory', `A note every account in ${wsName(S.thread.workspace)} will read`, first.slice(0, 300), 'Save');
    if (v) call('memory:add', { cwd: S.thread.workspace, line: v }).then(() => { toast('Saved to memory.', { icon: 'bookmark' }); memChip(S.thread.workspace); }).catch(fail);
    return;
  }
  const rt = t.closest('[data-retry]');
  if (rt) return retryMenu(rt, rt.closest('.m')._m);
  const ue = t.closest('[data-uedit]');
  if (ue) { const m = ue.closest('.m')._m; setDraft(m.command ? `/${m.command} ${m.text}` : m.text); C.atts = (m.attachments || []).slice(); drawAtts(); syncBusy(); return; }
  const uc = t.closest('[data-ucopy]');
  if (uc) { const m = uc.closest('.m')._m; hive.copy(m.text || '').then(() => toast('Copied.')); return; }
  const cp = t.closest('[data-copy]');
  if (cp) { const m = cp.closest('.m')._m; hive.copy(m.text || '').then(() => toast('Copied.')); return; }
  const cc = t.closest('[data-codecopy]');
  if (cc) { hive.copy(cc.closest('pre').querySelector('code').textContent).then(() => { cc.textContent = 'Copied'; setTimeout(() => { cc.textContent = 'Copy'; }, 1200); }); return; }
  const run = t.closest('[data-run]');
  if (run) return startRun(run.dataset.run);
  if (t.closest('[data-stopteam]')) return call('team:stop', S.thread.id).catch(fail);
  const sa = t.closest('[data-showall]');
  if (sa) return toggleWork(sa.dataset.showall, '*');
  const row = t.closest('.m-team .task[data-part], .m-team .fn[data-part]');
  if (row) return toggleWork(row.closest('.m').dataset.id, row.dataset.part);
  const f = t.closest('[data-openfile]');
  if (f) {
    const r = await call('file:preview', { path: f.dataset.openfile, cwd: S.thread.workspace }).catch(() => null);
    if (r && r.path && !r.missing) hive.openPath(r.path); else toast('That file is not there.', { err: true });
  }
}
// Try again: the user message before this reply, sent again, as is or with another model or
// more thinking. ChatGPT's "Try again with…" for every account.
async function retryMenu(btn, m) {
  const t = S.thread;
  if (!t || !m) return;
  const i = t.messages.findIndex((x) => x.id === m.id);
  const u = [...t.messages.slice(0, i)].reverse().find((x) => x.role === 'user');
  if (!u) return toast('Nothing to send again.', { err: true });
  const a = agent(m.agentId) || curAgent();
  if (!a) return;
  const ml = (await ensureModels(a)) || { models: [] };
  const again = (model, effort) => {
    if (busyHere()) return toast('Wait for the current reply, or stop it first.', { err: true });
    call('chat:send', { threadId: t.id, agentId: a.id, text: u.command ? `/${u.command} ${u.text}` : u.text, attachments: u.attachments || [], model: model || '', effort: effort || '', skill: null }).catch(fail);
    V.stick = true;
  };
  const effs = (mm) => { const x = ml.models.find((z) => z.id === mm); return x && x.efforts ? x.efforts : ml.efforts || []; };
  const usedM = m.model || C.model[a.id] || '';
  const levels = effs(usedM);
  const up = levels[Math.min(levels.length - 1, Math.max(0, levels.indexOf(m.effort || 'medium')) + 1)];
  openMenu(btn, [
    { label: 'Try again', icon: 'refresh', sub: [m.model ? (modelInfo(a, m.model) || { name: prettyModel(m.model) }).name : '', m.effort ? effortName(m.effort) : ''].filter(Boolean).join(' · ') || 'Same settings', fn: () => again(m.model, m.effort) },
    ...(up && up !== m.effort ? [{ label: 'Think longer', bars: EFFORT[up] ? EFFORT[up][2] : 3, sub: effortName(up), fn: () => again(m.model, up) }] : []),
    ...(ml.models.length ? ['sep', { head: `Try again with · ${a.name}` }, ...ml.models.filter((x) => !/previous|legacy/i.test(x.desc || '')).slice(0, 6).map((x) => ({ label: x.name, sub: x.desc, on: x.id === m.model, fn: () => again(x.id, effs(x.id).includes(m.effort) ? m.effort : '') }))] : []),
  ], { alignRight: true });
}

// A dev server an AI suggested: run it in this chat's terminal; its link opens the preview.
function startRun(cmd) {
  openPanel('term');
  termRun(cmd);
}

// Shows or hides team replies under a run card: one task, or all of them ('*').
function toggleWork(teamId, part) {
  const key = `${teamId}|${part}`;
  const on = !V.shown.has(key);
  if (on) V.shown.add(key); else V.shown.delete(key);
  if (part === '*') [...V.shown].filter((k) => k.startsWith(`${teamId}|`) && k !== key).forEach((k) => V.shown.delete(k));
  const all = V.shown.has(`${teamId}|*`);
  let first = null;
  $$(`.m.sub[data-team="${teamId}"]`).forEach((el) => {
    const show = all || V.shown.has(`${teamId}|${el.dataset.part}`);
    if (show && !el.classList.contains('show') && !first) first = el;
    el.classList.toggle('show', show);
  });
  const card = V.els.get(teamId);
  if (card) { card._h = null; paint(card, card._m); }
  V.stick = false;
  if (first && part !== '*') first.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
