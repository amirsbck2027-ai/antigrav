/* global themeHtml, wireTheme, cloneDialog, $, $$, esc, icon, call, fail, toast, setting, saveSettings, hive, seg, segInd, wireSeg, modal, closeModal, confirmBox, setTitle, logo, prov, agent, windows, untilTxt, fmtN, ago, driftMark, debounce, MOD, renderFoot */
// Settings, split into pages: General, Appearance, Accounts, Usage, Skills, GitHub,
// Phone and Colab, Brain, About.

const PAGES = [
  ['general', 'General', 'sliders'],
  ['appearance', 'Appearance', 'palette'],
  ['accounts', 'Accounts', 'users'],
  ['usage', 'Usage and saver', 'gauge'],
  ['skills', 'Skills', 'book'],
  ['github', 'GitHub', 'github'],
  ['phone', 'Phone and Colab', 'phone'],
  ['brain', 'Brain', 'brain'],
  ['about', 'About', 'info'],
];

function renderSettings() {
  if (!PAGES.some((p) => p[0] === S.page)) S.page = 'general';
  const cur = PAGES.find((p) => p[0] === S.page);
  setTitle(`<b>Settings</b><span class="faint hide-sm">/ ${esc(cur[1])}</span>`);
  const main = $('#main');
  const keep = $('.set-body', main);
  const top = keep ? keep.scrollTop : 0;
  const same = main._page === S.page;
  main.innerHTML = `<div class="settings">
    <nav class="set-nav" id="setNav">${PAGES.map(([id, label, ic]) => `<button class="${id === S.page ? 'on' : ''}" data-page="${id}">${icon(ic, 16)}<span>${label}</span></button>`).join('')}</nav>
    <div class="set-body" id="setBody"><div class="set-in" id="setIn"><h1>${esc(cur[1])}</h1>${pageHtml(S.page)}</div></div></div>`;
  main._page = S.page;
  if (same) $('#setBody').scrollTop = top;
  $('#setNav').onclick = (e) => { const b = e.target.closest('[data-page]'); if (b) { S.page = b.dataset.page; renderSettings(); } };
  const on = $('#setNav .on');
  if (on && innerWidth <= 900) on.scrollIntoView({ inline: 'center', block: 'nearest' });
  wirePage(S.page, $('#setIn'));
  requestAnimationFrame(() => segInd($('#setIn')));
}

// ---------- building blocks ----------
const card = (title, body, sub = '') => `<section class="card">${title ? `<div class="card-head"><h3>${esc(title)}</h3>${sub ? `<p>${sub}</p>` : ''}</div>` : ''}${body}</section>`;
const row = (label, sub, ctrl) => `<div class="srow"><div class="t"><b>${esc(label)}</b>${sub ? `<span>${sub}</span>` : ''}</div><div class="c">${ctrl}</div></div>`;
const sw = (key, on) => `<button class="switch ${on ? 'on' : ''}" data-sw="${key}" role="switch" aria-checked="${on}"><i></i></button>`;
const segSet = (key, items, val) => `<div data-segkey="${key}">${seg(items.map((x) => (Array.isArray(x) ? x : [x, x[0].toUpperCase() + x.slice(1)])), String(val), 'sm')}</div>`;
function wireCommon(root) {
  root.addEventListener('click', (e) => {
    const s = e.target.closest('[data-sw]');
    if (s) {
      const on = !s.classList.contains('on');
      s.classList.toggle('on', on);
      s.setAttribute('aria-checked', on);
      saveSettings({ [s.dataset.sw]: on });
    }
  });
  $$('[data-segkey]', root).forEach((el) => wireSeg(el, (v) => {
    const k = el.dataset.segkey;
    const num = typeof setting(k) === 'number';
    saveSettings({ [k]: num ? +v : v });
  }));
}

function pageHtml(p) {
  const st = (S.config && S.config.settings) || {};
  switch (p) {
    case 'general': return card('', [
      row('Your name', 'Used in the greeting.', `<input class="input sm" id="userName" value="${esc(st.userName || '')}" placeholder="Name" maxlength="40" style="width:180px">`),
      row('Default folder', `<code>${esc(S.config.defaultWorkspace)}</code>`, `<button class="btn sm" id="pickWs">${icon('folder', 14)}Change</button>`),
      row('Send with', 'The other key adds a new line.', segSet('sendKey', [['enter', 'Enter'], ['mod-enter', `${MOD} Enter`]], st.sendKey)),
      row('Notify when done', 'A desktop notice when an answer finishes.', sw('notifyDone', st.notifyDone !== false)),
      row('Default permissions', 'For new accounts. Safe asks before edits; Full runs anything.', segSet('defaultApproval', [['safe', 'Safe'], ['auto_edit', 'Edits'], ['full', 'Full']], st.defaultApproval)),
      row('Reply style', 'Shorter answers use fewer tokens.', segSet('caveman', [['off', 'Normal'], ['lite', 'Lite'], ['full', 'Short'], ['ultra', 'Ultra']], st.caveman)),
      row('Step detail', 'How much of the work log shows.', segSet('steps', [['default', 'Simple'], ['verbose', 'Full']], st.steps)),
    ].join(''));
    case 'appearance': return card('Look', [
      row('Accent', '', `<div class="swatches" id="accents">${[['google', 'Google'], ['mono', 'Mono'], ['cobalt', 'Cobalt'], ['iris', 'Iris'], ['amber', 'Amber'], ['model', 'Per model']].map(([v, l]) => `<button class="swatch ${st.accent === v ? 'on' : ''}" data-accent="${v}" title="${l}"><i class="sw-${v}"></i></button>`).join('')}</div>`),
      row('Corners', '', segSet('radius', ['sharp', 'balanced', 'soft'], st.radius)),
      row('Density', '', segSet('density', ['comfortable', 'compact'], st.density)),
      row('Text size', '', segSet('fontSize', [['12.5', 'S'], ['13.5', 'M'], ['14.5', 'L'], ['15.5', 'XL']], st.fontSize)),
      row('Font', '', segSet('font', [['google', 'Sans'], ['system', 'System'], ['mono', 'Mono']], st.font)),
      row('Contrast', '', segSet('contrast', [['default', 'Default'], ['strong', 'Strong']], st.contrast)),
    ].join('')) + card('Theme', `<div id="themeBox">${themeHtml()}</div>`, 'Pick one, or change any colour. Changes show right away.') + card('Motion and glow', [
      row('Motion', 'Off keeps everything still.', segSet('motion', ['off', 'subtle', 'standard', 'ultra'], st.motion)),
      row('Glow', 'The colour ring while Drift works.', segSet('glow', [['0', 'Off'], ['35', 'Low'], ['70', 'Mid'], ['100', 'Full']], st.glow)),
      row('Horizon', 'The aurora behind every page.', segSet('horizon', ['subtle', 'balanced', 'vivid'], st.horizon)),
      row('Code rain', 'The glyph field in the background.', sw('glyphs', st.glyphs !== false)),
      row('Ember and Iris', 'The two pixel friends on the composer.', `${sw('mascots', st.mascots !== false)}<span class="mini-mascots">${Fx.sprite('ember', 2)}${Fx.sprite('iris', 2)}</span>`),
    ].join(''));
    case 'accounts': return accountsHtml();
    case 'usage': return usageHtml(st);
    case 'skills': return skillsHtml(st);
    case 'github': return githubSetHtml(st);
    case 'phone': return phoneHtml();
    case 'brain': return card('', [
      row('Brain folder', `<code>${esc(S.config.brainDir)}</code><br>Plain Markdown notes every account reads before it starts. Works as an Obsidian vault.`, `<button class="btn sm" id="pickBrain">${icon('folder', 14)}Change</button>`),
      row('Share setup between accounts', 'Skills, MCP servers and settings are copied into each account profile.', sw('shareSetup', st.shareSetup !== false)),
    ].join('')) + `<button class="btn" data-goto="brain">${icon('brain', 15)}Open Brain</button>`;
    case 'about': return aboutHtml(st);
  }
  return '';
}

function wirePage(p, root) {
  wireCommon(root);
  if (p === 'general') {
    $('#userName').onchange = (e) => saveSettings({ userName: e.target.value.trim() });
    $('#pickWs').onclick = async () => { const d = await hive.pickFolder('Default folder for new chats'); if (d) { S.config = await call('config:set', { defaultWorkspace: d }).catch(fail) || S.config; renderSettings(); } };
  }
  if (p === 'appearance') {
    $('#accents').onclick = (e) => { const b = e.target.closest('[data-accent]'); if (b) { $$('#accents .swatch').forEach((x) => x.classList.toggle('on', x === b)); saveSettings({ accent: b.dataset.accent }); } };
    wireTheme(root, () => { const t = $('#themeBox'); if (t) t.innerHTML = themeHtml(); });
  }
  if (p === 'brain') {
    $('#pickBrain').onclick = async () => { const d = await hive.pickFolder('Brain folder'); if (d) { await call('brain:setDir', d).catch(fail); S.config = await call('config:set', {}); renderSettings(); } };
    root.querySelector('[data-goto]').onclick = () => go('brain');
  }
  if (p === 'accounts') wireAccounts(root);
  if (p === 'usage') wireUsage(root);
  if (p === 'skills') wireSkills(root);
  if (p === 'github') wireGithubSet(root);
  if (p === 'phone') wirePhone(root);
  if (p === 'about') wireAbout(root);
}

// ---------- accounts ----------
function meterRow(label, w) {
  if (!w || w.used == null) return '';
  const v = Math.round(w.used);
  const cls = v >= 90 ? 'bad' : v >= (setting('warnPct') || 80) ? 'warn' : '';
  return `<div class="ameter"><span>${esc(label)}</span><span class="bar"><i class="${cls}" style="width:${v}%"></i></span><b>${v}%</b>${w.resetsAt ? `<small>${untilTxt(w.resetsAt)}</small>` : '<small></small>'}</div>`;
}
function accountsHtml() {
  const list = S.agents;
  const cards = list.map((a) => {
    const cfg = agent(a.id) || a;
    const w = windows(a);
    const st = a.state === 'working' ? 'Working' : a.state === 'limited' ? 'At limit' : a.state === 'error' ? 'Error' : 'Ready';
    return `<div class="acc" data-id="${a.id}">
      <div class="acc-top">${logo(a.provider, 'md')}<div class="t"><b>${esc(a.name)}</b><span>${esc([prov(a.provider).label, cfg.accountLabel, a.model].filter(Boolean).join(' · '))}</span></div>
        <span class="badge ${esc(a.state)}">${st}</span><button class="icon-btn sm" data-acc-more="${a.id}" title="More">${icon('more', 16)}</button></div>
      <div class="acc-meters">${meterRow('5 hours', w.h5)}${meterRow('Week', w.d7)}${w.all.filter((x) => x !== w.h5 && x !== w.d7).slice(0, 3).map((x) => meterRow(x.label || x.id, x)).join('')}
        ${!w.h5 && !w.d7 ? '<div class="faint" style="font-size:12px">No plan numbers yet. Sign in, then refresh.</div>' : ''}</div>
      ${a.lastError ? `<div class="m-err" style="margin-top:8px">${icon('warn', 14)}<div>${esc(a.lastError).slice(0, 240)}</div></div>` : ''}
      <div class="acc-acts"><button class="btn sm" data-login="${a.id}">${icon('login', 13)}Sign in</button><button class="btn sm ghost" data-edit="${a.id}">${icon('edit', 13)}Edit</button><button class="btn sm ghost" data-check="${a.id}">${icon('check', 13)}Test</button></div></div>`;
  }).join('');
  return `<div class="set-acts"><button class="btn primary" id="addAcc">${icon('plus', 15)}Add account</button><button class="btn ghost" id="refreshUse">${icon('refresh', 14)}Refresh limits</button></div>
    ${list.length ? `<div class="acc-grid" id="accGrid">${cards}</div>` : `<div class="empty card"><div class="e-ic">${icon('users', 26)}</div><h3>No accounts yet</h3><p>Add a Claude Code, Codex, Gemini or Antigravity account. Each one keeps its own sign-in, so you can use many plans side by side.</p></div>`}`;
}
function settingsAgentsChanged() {
  const g = $('#accGrid');
  if (!g || S.page !== 'accounts') return;
  const html = accountsHtml();
  if (g._h === html) return;
  g._h = html;
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  const ng = $('#accGrid', tmp);
  if (ng) g.innerHTML = ng.innerHTML;
}
function wireAccounts(root) {
  $('#addAcc').onclick = () => accountForm(null);
  $('#refreshUse').onclick = async (e) => { const b = e.currentTarget; b.disabled = true; await call('usage:refresh').catch(fail); b.disabled = false; toast('Limits refreshed.'); };
  root.addEventListener('click', async (e) => {
    const t = e.target;
    const l = t.closest('[data-login]');
    if (l) return call('agent:login', l.dataset.login).then((r) => toast(r && r.manual ? `Run: ${r.command}` : 'A sign-in window opened.')).catch(fail);
    const ed = t.closest('[data-edit]');
    if (ed) return accountForm(agent(ed.dataset.edit));
    const ck = t.closest('[data-check]');
    if (ck) { ck.disabled = true; const r = await call('agent:check', ck.dataset.check).catch((er) => ({ ok: false, text: er.message })); ck.disabled = false; return toast(r.text || (r.ok ? 'Works.' : 'Failed.'), { err: !r.ok }); }
    const mo = t.closest('[data-acc-more]');
    if (mo) {
      const a = agent(mo.dataset.accMore);
      openMenu(mo, [
        { label: 'Official usage', icon: 'gauge', fn: () => call('agent:usageConsole', a.id).catch(fail) },
        { label: 'Clear limit flag', icon: 'refresh', fn: () => call('agent:clearLimit', a.id).catch(fail) },
        { label: 'Duplicate', icon: 'copy', fn: () => accountForm({ ...a, id: '', name: `${a.name} 2` }) },
        'sep',
        { label: 'Remove', icon: 'trash', danger: true, fn: async () => { if (await confirmBox(`Remove ${a.name}?`, 'Its sign-in profile stays on disk. Chats stay.', 'Remove', true)) { await call('agent:delete', a.id).catch(fail); S.config.agents = S.config.agents.filter((x) => x.id !== a.id); renderSettings(); } } },
      ], { alignRight: true });
    }
  });
}
function accountForm(a) {
  const isNew = !a || !a.id;
  a = a || { provider: 'claude', approval: setting('defaultApproval') || 'auto_edit', shareSetup: true, limits: {} };
  const provs = S.providers.length ? S.providers : [{ id: 'claude', label: 'Claude Code' }];
  const m = modal(`<h2>${isNew ? 'Add account' : 'Edit account'}</h2><p class="sub">Each account keeps its own sign-in folder, so two Claude plans never mix.</p>
    <div class="form" style="margin-top:14px">
      <div class="prov-pick" id="provPick">${provs.map((p) => `<button class="${p.id === a.provider ? 'on' : ''}" data-prov="${p.id}">${logo(p.id, 'sm')}<span>${esc(p.label)}</span></button>`).join('')}</div>
      <div class="form-row"><label class="field"><span>Name</span><input class="input" id="fName" value="${esc(a.name || '')}" placeholder="Claude work"></label>
        <label class="field"><span>Label <em>optional</em></span><input class="input" id="fLabel" value="${esc(a.accountLabel || '')}" placeholder="me@work.com"></label></div>
      <label class="field"><span>Default model <em>optional</em></span><input class="input" id="fModel" value="${esc(a.model || '')}" placeholder="Leave empty for the CLI default"></label>
      <label class="field"><span>Permissions</span>${seg([['safe', 'Safe'], ['auto_edit', 'Edits'], ['full', 'Full']], a.approval || 'auto_edit', 'sm')}</label>
      <details class="more"><summary>More options</summary>
        <div class="form" style="margin-top:10px">
          <label class="field"><span>CLI path <em>optional</em></span><input class="input" id="fCli" value="${esc(a.cliPath || '')}" placeholder="claude"></label>
          <label class="field"><span>Extra arguments <em>optional</em></span><input class="input" id="fArgs" value="${esc(a.extraArgs || '')}"></label>
          <div class="form-row"><label class="field"><span>Own 5-hour token cap</span><input class="input" id="f5h" type="number" min="0" value="${a.limits && a.limits.tokens5h ? a.limits.tokens5h : ''}" placeholder="none"></label>
            <label class="field"><span>Own weekly cap</span><input class="input" id="fWk" type="number" min="0" value="${a.limits && a.limits.tokensWeek ? a.limits.tokensWeek : ''}" placeholder="none"></label></div>
          <label class="check"><input type="checkbox" id="fDefault" ${a.useDefaultLogin ? 'checked' : ''}> Use the sign-in already on this computer</label>
          <label class="check"><input type="checkbox" id="fShare" ${a.shareSetup !== false ? 'checked' : ''}> Copy my skills and MCP setup into this account</label>
        </div></details>
    </div>
    <div class="modal-acts"><button class="btn ghost" data-x="0">Cancel</button><button class="btn primary" data-x="1">${isNew ? 'Add and sign in' : 'Save'}</button></div>`);
  let provider = a.provider;
  let approval = a.approval || 'auto_edit';
  requestAnimationFrame(() => segInd(m));
  wireSeg(m, (v) => { approval = v; });
  $('#provPick', m).onclick = (e) => { const b = e.target.closest('[data-prov]'); if (!b) return; provider = b.dataset.prov; $$('#provPick button', m).forEach((x) => x.classList.toggle('on', x === b)); const n = $('#fName', m); if (!n.value) n.placeholder = prov(provider).label; };
  m.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-x]');
    if (!b) return;
    if (b.dataset.x === '0') return closeModal();
    const body = {
      id: a.id || '', provider, approval,
      name: $('#fName', m).value.trim() || prov(provider).label,
      accountLabel: $('#fLabel', m).value, model: $('#fModel', m).value, cliPath: $('#fCli', m).value, extraArgs: $('#fArgs', m).value,
      limits: { tokens5h: +$('#f5h', m).value || 0, tokensWeek: +$('#fWk', m).value || 0 },
      useDefaultLogin: $('#fDefault', m).checked, shareSetup: $('#fShare', m).checked, color: a.color || '',
    };
    b.disabled = true;
    try {
      const saved = await call('agent:save', body);
      const i = S.config.agents.findIndex((x) => x.id === saved.id);
      if (i >= 0) S.config.agents[i] = saved; else S.config.agents.push(saved);
      closeModal();
      if (isNew && !body.useDefaultLogin) call('agent:login', saved.id).then(() => toast('Finish sign-in in the window that opened.')).catch(() => {});
      if (S.view === 'settings') renderSettings();
    } catch (er) { b.disabled = false; fail(er); }
  });
}

// ---------- usage and saver ----------
function usageHtml(st) {
  return card('Token saver', [
    row('Saver', 'Smart trims context when a chat resumes. Max keeps every prompt lean.', segSet('saver', [['off', 'Off'], ['smart', 'Smart'], ['max', 'Max']], st.saver)),
    row('Reply style', 'Short replies cost far less output.', segSet('caveman', [['off', 'Normal'], ['lite', 'Lite'], ['full', 'Short'], ['ultra', 'Ultra']], st.caveman)),
    row('Usage under the composer', 'Live 5-hour and weekly bars while you type.', sw('composerUsage', st.composerUsage !== false)),
  ].join(''), 'What each mode does, per message:') + `<div class="saver-grid">
      <div class="${st.saver === 'off' ? 'on' : ''}"><b>Off</b><span>Full brain notes and history every time. Best answers on long chats, most tokens.</span></div>
      <div class="${st.saver === 'smart' || !st.saver ? 'on' : ''}"><b>Smart</b><span>Resumed chats skip what the CLI already has. Brain sent short. Usually 30–60% fewer input tokens.</span></div>
      <div class="${st.saver === 'max' ? 'on' : ''}"><b>Max</b><span>Short brain, last 6 history lines, short team briefs. Use when you are near a limit.</span></div>
    </div>` + card('Limits', [
    row('Warn at', 'Bars turn amber here.', segSet('warnPct', [['70', '70%'], ['80', '80%'], ['90', '90%']], st.warnPct)),
    row('Team stops using an account at', 'Keeps the last bit of a plan for you.', segSet('teamMaxPct', [['90', '90%'], ['95', '95%'], ['98', '98%'], ['100', '100%']], st.teamMaxPct)),
    row('Check plan limits every', '', segSet('refreshMin', [['2', '2m'], ['5', '5m'], ['10', '10m'], ['30', '30m']], st.refreshMin)),
  ].join(''));
}
function wireUsage() {}

// ---------- skills ----------
const SK = { q: '', cat: '' };
function skillsHtml(st) {
  const lib = S.skills;
  if (!lib) { call('skills:library').then((l) => { S.skills = l; if (S.page === 'skills') renderSettings(); }).catch(fail); return '<div class="faint">Loading…</div>'; }
  const head = card('', [
    row('Use skills', 'Drift picks the best skill for each prompt and hands it to the AI.', segSet('skills', [['auto', 'Auto'], ['ask', 'Ask'], ['off', 'Off']], st.skills)),
    row('Skill library', lib.installed ? `${lib.skills.length} skills from <code>${esc(lib.repo)}</code>${lib.at ? ` · updated ${ago(lib.at)}` : ''}` : `Free skills from <code>${esc(lib.repo)}</code> and your own <code>~/.claude/skills</code>.`,
      `<button class="btn sm ${lib.installed ? '' : 'primary'}" id="skInstall">${icon('download', 14)}${lib.installed ? 'Update' : 'Install'}</button><button class="btn sm ghost" id="skReindex" title="Rescan folders">${icon('refresh', 14)}</button>`),
  ].join(''));
  if (!lib.skills.length) return head;
  const cats = lib.categories;
  const q = SK.q.toLowerCase();
  const list = lib.skills.filter((k) => (!SK.cat || k.cat === SK.cat) && (!q || k.name.toLowerCase().includes(q) || (k.desc || '').toLowerCase().includes(q)));
  return `${head}
    <div class="sk-tools"><div class="search-in">${icon('search', 15)}<input id="skQ" placeholder="Search ${lib.skills.length} skills" value="${esc(SK.q)}"></div></div>
    <div class="chips" id="skCats"><button class="chip ${!SK.cat ? 'on' : ''}" data-cat="">All <em>${lib.skills.length}</em></button>${cats.map((c) => `<button class="chip ${SK.cat === c.name ? 'on' : ''}" data-cat="${esc(c.name)}">${esc(c.name)} <em>${c.count}</em></button>`).join('')}</div>
    <div class="skills" id="skList">${skillCards(list)}</div>
    <div class="card" style="margin-top:16px"><div class="card-head"><h3>Try the picker</h3><p>Type a prompt to see which skill Drift would use.</p></div><div style="padding:0 16px 16px"><input class="input" id="skTry" placeholder="Make a REST API for todos with tests"><div id="skTryOut" class="chips" style="margin-top:10px"></div></div></div>`;
}
const skillCards = (list) => list.slice(0, 300).map((k) => `<div class="skill ${k.on ? '' : 'off'}"><div class="sk-top"><b title="${esc(k.name)}">${esc(k.name)}</b>${sw2(k)}</div><p>${esc(k.desc || '')}</p><div class="sk-foot"><span class="tag">${esc(k.cat)}</span><span class="faint">${esc(k.source || '')}</span><button class="link" data-skread="${esc(k.name)}">Read</button></div></div>`).join('') || '<div class="faint">No skills match.</div>';
const sw2 = (k) => `<button class="switch sm ${k.on ? 'on' : ''}" data-sk="${esc(k.name)}" role="switch" aria-checked="${k.on}"><i></i></button>`;
function wireSkills(root) {
  const ins = $('#skInstall');
  if (!ins) return;
  ins.onclick = async () => {
    ins.disabled = true;
    ins.innerHTML = `${icon('download', 14)}Getting skills…`;
    try { S.skills = await call('skills:install').then(() => call('skills:library')); toast(`${S.skills.skills.length} skills ready.`); } catch (e) { fail(e); }
    renderSettings();
  };
  $('#skReindex').onclick = async () => { S.skills = await call('skills:reindex').catch(fail) || S.skills; renderSettings(); };
  const q = $('#skQ');
  if (!q) return;
  const redraw = () => {
    const lib = S.skills;
    const ql = SK.q.toLowerCase();
    $('#skList').innerHTML = skillCards(lib.skills.filter((k) => (!SK.cat || k.cat === SK.cat) && (!ql || k.name.toLowerCase().includes(ql) || (k.desc || '').toLowerCase().includes(ql))));
  };
  q.oninput = debounce(() => { SK.q = q.value; redraw(); }, 120);
  $('#skCats').onclick = (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; SK.cat = b.dataset.cat; $$('#skCats .chip').forEach((x) => x.classList.toggle('on', x === b)); redraw(); };
  $('#skList').onclick = async (e) => {
    const s = e.target.closest('[data-sk]');
    if (s) {
      const on = !s.classList.contains('on');
      s.classList.toggle('on', on);
      s.closest('.skill').classList.toggle('off', !on);
      S.skills = await call('skills:toggle', { name: s.dataset.sk, on }).catch(fail) || S.skills;
      return;
    }
    const r = e.target.closest('[data-skread]');
    if (r) {
      const k = await call('skills:read', r.dataset.skread).catch(fail);
      if (k) modal(`<h2>${esc(k.name)}</h2><p class="sub"><code>${esc(k.file)}</code></p><div class="md skill-read">${md(k.text.replace(/^---[\s\S]*?---\n/, ''))}</div><div class="modal-acts"><button class="btn ghost" onclick="hive.reveal('${esc(k.file).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}')">Show file</button><button class="btn primary" onclick="closeModal()">Close</button></div>`, { wide: true });
    }
  };
  const tr = $('#skTry');
  tr.oninput = debounce(async () => {
    const l = tr.value.trim().length > 8 ? await call('skills:pick', tr.value).catch(() => []) : [];
    $('#skTryOut').innerHTML = l.map((k, i) => `<span class="chip ${i ? '' : 'on'}">${icon('book', 12)}${esc(k.name)}<em>${esc(k.cat)}</em></span>`).join('') || (tr.value.trim().length > 8 ? '<span class="faint">No good match. Drift sends no skill.</span>' : '');
  }, 300);
}

// ---------- GitHub ----------
function githubSetHtml(st) {
  const g = S.github || {};
  const missing = g.checkedAt && g.installed === false;
  const who = g.signedIn ? `<div class="gh-who">${icon('github', 18)}<div><b>${esc(g.login || 'Signed in')}</b><span>${esc(g.name || '')}</span></div></div>` : '';
  return card('', [
    row('GitHub account', missing ? 'GitHub CLI is not installed. Get it from cli.github.com, then refresh.' : g.signedIn ? 'Signed in with the GitHub CLI.' : 'Sign in once with the GitHub CLI; Drift uses it for repos, PRs and pushes.',
      g.signedIn ? `${who}<button class="btn sm ghost" id="ghOut">Sign out</button>` : `<button class="btn sm primary" id="ghIn" ${missing ? 'disabled' : ''}>${icon('github', 14)}Sign in</button><button class="btn sm ghost" id="ghRef">${icon('refresh', 14)}</button>`),
    row('Let accounts use GitHub', 'The AI can push, open PRs and read issues with your sign-in.', sw('githubForAgents', st.githubForAgents !== false)),
    row('How AI pushes', 'Branch keeps main safe.', segSet('githubPush', [['direct', 'Current branch'], ['branch', 'New branch']], st.githubPush)),
    row('Git sign-in for pushes', 'Makes plain git push use your GitHub sign-in.', `<button class="btn sm" id="ghGit" ${g.signedIn ? '' : 'disabled'}>Set up git</button>`),
  ].join('')) + `<p class="faint" style="margin:-4px 2px 12px">Each chat shows its project's changes and GitHub in the side panel.</p><button class="btn" data-goto="clone" ${g.signedIn ? '' : 'disabled'}>${icon('download', 15)}Clone a repo</button>`;
}
function wireGithubSet(root) {
  const b = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  b('#ghIn', () => call('github:login').then(() => toast('Finish sign-in in the window that opened.')).catch(fail));
  b('#ghOut', async () => { if (await confirmBox('Sign out of GitHub?', 'Drift and the GitHub CLI forget this sign-in.', 'Sign out', true)) S.github = await call('github:logout').catch(fail); renderSettings(); });
  b('#ghRef', async () => { S.github = await call('github:status', true).catch(fail); renderSettings(); });
  b('#ghGit', () => call('github:setupGit').then(() => toast('git now uses your GitHub sign-in.')).catch(fail));
  root.querySelector('[data-goto]').onclick = () => cloneDialog();
}

// ---------- phone and Colab ----------
function phoneHtml() {
  const r = S.remote;
  if (!r) { call('remote:status').then((x) => { S.remote = x; if (S.page === 'phone') renderSettings(); }).catch(fail); call('colab:status').then((c) => { S.colab = c; }).catch(() => {}); return '<div class="faint">Loading…</div>'; }
  const urls = r.urls || [];
  const main = urls[0];
  const relay = r.relay || {};
  return card('Phone', [
    row('Phone access', r.on ? `On · ${r.clients || 0} connected${r.lastSeen ? ` · seen ${ago(r.lastSeen)}` : ''}` : 'Chat, run commands and see previews from your phone.', sw('__remote', r.on)),
    r.error ? `<div class="m-err" style="margin:0 16px 12px">${icon('warn', 14)}<div>${esc(r.error)}</div></div>` : '',
    r.on ? row('From anywhere', relay.on ? `Encrypted relay · ${esc(relay.state)}${relay.phones ? ` · ${relay.phones} phone${relay.phones > 1 ? 's' : ''}` : ''}${relay.error ? ` · <span class="bad">${esc(relay.error)}</span>` : ''}` : 'Only on this Wi-Fi.', sw('__relay', !!relay.on)) : '',
    r.on ? row('Relay address', relay.url ? 'Your own relay.' : 'Drift\'s shared relay. Paste your own to use it instead.', `<input class="input sm" id="relayUrl" value="${esc(relay.url || '')}" placeholder="${esc(relay.builtIn || 'https://…workers.dev')}" spellcheck="false" style="width:240px">`) : '',
  ].join('')) + (r.on ? card('Alerts on your phone', [
    row('Alert when a chat finishes', S.alerts && S.alerts.phones ? `${S.alerts.phones} phone${S.alerts.phones > 1 ? 's' : ''} signed up. Works even when the page is closed.` : 'On the phone page, tap the bell. On iPhone, add the page to the home screen first.', sw('phoneAlerts', setting('phoneAlerts') !== false)),
    S.alerts && S.alerts.phones ? row('Check it', '', `<button class="btn sm" id="alTest">${icon('bell', 13)}Send a test</button><button class="btn sm ghost" id="alClear">Remove phones</button>`) : '',
  ].join('')) : '') + (r.on && main ? `<div class="card phone-pair">
      <div class="qr-box" id="qrBox">${main.qr}</div>
      <div class="pp-t"><b>Scan with your phone camera</b><span class="faint">Open the link, then add it to the home screen. It works like an app.</span>
        <div class="url-list">${urls.map((u, i) => `<button class="url ${i === 0 ? 'on' : ''}" data-url="${i}"><span class="tag">${esc(u.name)}</span><code>${esc(u.url)}</code></button>`).join('')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px"><button class="btn sm" id="copyPair">${icon('copy', 13)}Copy link</button><button class="btn sm ghost" id="pairCode">${icon('key', 13)}Pair code</button><button class="btn sm ghost" id="rotKey">${icon('refresh', 13)}New key</button></div></div></div>` : '') + colabHtml(r);
}
function colabHtml(r) {
  const c = S.colab || { accounts: [] };
  const claude = c.accounts.filter((a) => a.provider === 'claude');
  const relayOn = r.on && r.relay && r.relay.on;
  return card('Run on Google Colab', `<div class="steps-list">
      <div><div><b>Turn on phone access and the relay</b><p>The Colab machine talks to Drift through the same encrypted relay. ${relayOn ? '<span class="ok">Done.</span>' : '<span class="warn">Turn both on above.</span>'}</p></div></div>
      <div><div><b>Give Colab your Claude sign-in</b><p>Colab cannot open a browser, so it needs a token. Click Get token, sign in, copy the line that starts with <code>sk-ant-oat01-</code> and paste it.</p>
        ${claude.length ? claude.map((a) => `<div class="colab-acc">${logo('claude', 'xs')}<b>${esc(a.name)}</b>${a.ready ? `<span class="badge idle">${icon('check', 11)}Ready</span>` : `<button class="btn sm" data-tok="${a.id}">Get token</button><input class="input sm" data-paste="${a.id}" placeholder="Paste token">`}</div>`).join('') : '<p class="faint">Add a Claude account first.</p>'}
        ${c.accounts.filter((a) => a.provider !== 'claude').map((a) => `<div class="colab-acc">${logo(a.provider, 'xs')}<b>${esc(a.name)}</b><span class="faint">${a.ready ? 'Google sign-in found' : a.provider === 'codex' ? 'Not supported on Colab' : 'Sign in on this PC first'}</span></div>`).join('')}</p></div></div>
      <div><div><b>Copy your Drift key</b><p>One line that tells the notebook how to reach this app. Keep it private.</p><button class="btn sm" id="copyKey" ${relayOn ? '' : 'disabled'}>${icon('key', 13)}Copy key</button></p></div></div>
      <div><div><b>Open the notebook and add the key</b><p>Save the key as a Colab secret named DRIFT_KEY (the key icon on the left), then Runtime → Run all. When it says Online, Colab shows up as an account in Drift. Close the tab to stop it.</p><button class="btn sm primary" id="openNb">${icon('external', 13)}Open in Colab</button></div></div>
    </div>${c.vaultAt ? `<p class="faint" style="padding:0 16px 14px">Sign-ins sent ${ago(c.vaultAt)}. <button class="link" id="colabForget">Forget all</button></p>` : ''}`, 'Free cloud machine that runs your AI accounts when this PC is off or busy.');
}
function settingsRemoteChanged() {
  if (S.page !== 'phone' || S.view !== 'settings') return;
  if (document.activeElement && document.activeElement.matches('input')) return;
  renderSettings();
}
function wirePhone(root) {
  const r = S.remote;
  if (!r) return;
  root.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-sw="__remote"], [data-sw="__relay"]');
    if (s) {
      e.stopImmediatePropagation();
      try {
        if (s.dataset.sw === '__remote') S.remote = await call(r.on ? 'remote:stop' : 'remote:start');
        else S.remote = await call('remote:relay', { on: !(r.relay && r.relay.on) });
      } catch (er) { fail(er); }
      return renderSettings();
    }
    const u = e.target.closest('[data-url]');
    if (u) { $$('.url', root).forEach((x) => x.classList.toggle('on', x === u)); $('#qrBox').innerHTML = r.urls[+u.dataset.url].qr; root._url = +u.dataset.url; return; }
    const tk = e.target.closest('[data-tok]');
    if (tk) return call('colab:claude', tk.dataset.tok).then(() => toast('Sign in, then copy the token it prints.')).catch(fail);
  }, true);
  const b = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  b('#copyPair', () => hive.copy(r.urls[root._url || 0].pair).then(() => toast('Link copied. Keep it private.')));
  b('#rotKey', async () => { if (await confirmBox('Make a new key?', 'Phones signed in now must scan the new code.', 'New key', true)) { S.remote = await call('remote:rotate').catch(fail); renderSettings(); } });
  b('#pairCode', async () => {
    const c = await call('remote:paircode').catch(fail);
    if (c) modal(`<h2>Pair code</h2><p class="sub">Type this on the phone page. It works once, for 10 minutes.</p><div class="pair-code">${esc(c.code)}</div><div class="modal-acts"><button class="btn primary" onclick="closeModal()">Done</button></div>`);
  });
  b('#copyKey', async () => { const k = await call('remote:cloudkey').catch(fail); if (k) hive.copy(k.key).then(() => toast('Drift key copied. Paste it in the notebook.')); });
  b('#openNb', () => hive.openUrl(r.cloudNotebook));
  b('#alTest', () => call('alerts:test').then(() => toast('Sent. It can take a few seconds.')).catch(fail));
  b('#alClear', async () => { if (await confirmBox('Remove all phones?', 'They stop getting alerts until they turn them on again.', 'Remove', true)) { const x = await call('alerts:clear').catch(fail); S.alerts = { phones: x ? x.count : 0 }; renderSettings(); } });
  if (!root._al) { root._al = 1; call('alerts:status').then((x) => { const had = JSON.stringify(S.alerts); S.alerts = x; if (had !== JSON.stringify(x) && S.page === 'phone') settingsRemoteChanged(); }).catch(() => {}); }
  const ru = $('#relayUrl');
  if (ru) ru.onchange = async () => { try { S.remote = await call('remote:relay', { url: ru.value.trim() }); toast('Relay address saved.'); renderSettings(); } catch (er) { fail(er); } };
  b('#colabForget', async () => { S.colab = await call('colab:forget').catch(fail); renderSettings(); });
  $$('[data-paste]', root).forEach((inp) => {
    inp.onpaste = () => setTimeout(async () => {
      const v = inp.value.trim();
      if (!v) return;
      inp.disabled = true;
      const res = await call('colab:token', { id: inp.dataset.paste, token: v }).catch((er) => ({ error: er.message }));
      if (res.error && !res.saved) { inp.disabled = false; inp.value = ''; return fail(res.error); }
      toast(res.error ? `Saved. Sending failed: ${res.error}` : 'Token saved and sent.', { err: !!res.error });
      S.colab = await call('colab:status').catch(() => S.colab);
      renderSettings();
    }, 10);
    inp.onkeydown = (e) => { if (e.key === 'Enter') inp.onpaste(); };
  });
}

// ---------- about ----------
function aboutHtml(st) {
  const u = S.update || {};
  const line = u.state === 'ready' ? `Drift ${esc(u.version)} is ready to install.` : u.state === 'downloading' ? `Downloading ${esc(u.version)}… ${u.percent ? `${Math.round(u.percent)}%` : ''}` : u.state === 'checking' ? 'Checking…' : u.state === 'error' ? `<span class="bad">${esc(u.message || 'Update check failed.')}</span>` : u.state === 'current' ? 'You have the newest version.' : 'Checks on start and every few hours.';
  return `<div class="about-hero">${driftMark(72)}<div><h2>Drift</h2><p class="faint">Version ${esc(S.version)} · ${esc(S.platform)}</p></div></div>` + card('', [
    row('Updates', line, u.state === 'ready' ? `<button class="btn sm primary" id="updGo">${icon('download', 14)}Restart and update</button>` : `<button class="btn sm" id="updCheck">${icon('refresh', 14)}Check</button>`),
    row('Update by itself', 'Downloads new versions in the background.', sw('autoUpdate', st.autoUpdate !== false)),
    row('Data folder', 'Chats, settings and account profiles.', `<button class="btn sm ghost" id="openData">${icon('folder', 14)}Open</button>`),
  ].join('')) + card('Shortcuts', `<div class="keys">${[[`${MOD} N`, 'New chat'], [`${MOD} K`, 'Search'], [`${MOD} B`, 'Sidebar'], [`${MOD} ,`, 'Settings'], ['/', 'Commands in the composer'], ['Esc', 'Close menus']].map(([k, l]) => `<div><kbd class="kbd">${k}</kbd><span>${l}</span></div>`).join('')}</div>`);
}
function wireAbout() {
  const b = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  b('#updCheck', async (e) => { e.currentTarget.disabled = true; const r = await call('update:check').catch(fail); if (r && r.dev) toast('Updates run in the Windows app.'); renderSettings(); });
  b('#updGo', () => call('update:install').catch(fail));
  b('#openData', async () => { const s = await call('state:get').catch(() => null); if (s && s.dataDir) hive.openPath(s.dataDir); else toast('Data folder: see DRIFT_DATA or your config folder.'); });
}
