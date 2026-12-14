/* global S, $, $$, esc, icon, call, fail, seg, segInd, wireSeg, setTitle, fmtN, untilTxt, logo, setting, Fx, composerHtml, wireComposer, go */
// The new chat page: a greeting, a small overview card (usage, plans, recent) and the composer.

const H = { tab: localStorage.getItem('ovTab') || 'usage', range: localStorage.getItem('ovRange') || '30d', stats: null };

function greeting() {
  const h = new Date().getHours();
  const name = (setting('userName') || '').trim();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  // Each word rises in on its own beat.
  const words = part.split(' ').map((w, i, all) => `<span class="w" style="--i:${i}">${esc(w)}${name && i === all.length - 1 ? ',' : ''}</span>`);
  if (name) words.push(`<span class="w grad" style="--i:${words.length}">${esc(name)}</span>`);
  return words.join(' ');
}

function renderHome() {
  setTitle('');
  const main = $('#main');
  main.innerHTML = `<div class="home"><div class="home-in">
      <div class="hello">${greeting()}</div>
      <div class="hello-sub">${S.agents.length ? 'What are we building?' : 'Add an AI account to start. Drift runs the official CLIs you already pay for.'}</div>
      ${S.agents.length ? '' : `<div style="display:flex;justify-content:center"><button class="btn primary lg" data-go="settings:accounts">${icon('plus', 16)}Add an account</button></div>`}
      <div class="ov" id="ov">
        <div class="ov-head">${seg([['usage', 'Usage', 'chart'], ['plans', 'Plans', 'gauge'], ['recent', 'Recent', 'clock']], H.tab, 'sm')}<span class="grow"></span><span id="ovRange"></span></div>
        <div class="ov-body" id="ovBody"></div>
      </div>
    </div></div>
    <div class="dock" id="dock">${composerHtml({ home: true })}</div>`;
  main.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); const o = e.target.closest('[data-open]'); if (o) openThread(o.dataset.open); };
  wireSeg($('#ov'), (v, el) => {
    if (el.closest('#ovRange')) { H.range = v; localStorage.setItem('ovRange', v); H.stats = null; return drawOv(); }
    H.tab = v; localStorage.setItem('ovTab', v); drawOv();
  });
  wireComposer({ home: true });
  drawOv();
  requestAnimationFrame(() => segInd(main));
}

async function drawOv() {
  const body = $('#ovBody');
  if (!body) return;
  $('#ovRange').innerHTML = H.tab === 'usage' ? seg([['7d', '7d'], ['30d', '30d'], ['all', 'All']], H.range, 'sm') : '';
  segInd($('#ov'));
  if (H.tab === 'plans') { body.innerHTML = plansHtml(); return; }
  if (H.tab === 'recent') { body.innerHTML = recentHtml(); return; }
  if (!H.stats) {
    body.innerHTML = `<div class="ov-stats">${'<div class="stat"><div class="k">&nbsp;</div><div class="v">&nbsp;</div></div>'.repeat(4)}</div>`;
    try { H.stats = await call('stats:get', { range: H.range }); } catch (e) { body.innerHTML = `<div class="muted">${esc(e.message)}</div>`; return; }
    if (H.tab !== 'usage' || !$('#ovBody')) return;
  }
  const s = H.stats;
  const max = Math.max(1, ...s.heat.map((d) => d.tok));
  const lvl = (t) => (t <= 0 ? 0 : t < max * 0.15 ? 1 : t < max * 0.4 ? 2 : t < max * 0.75 ? 3 : 4);
  const heat = s.heat.map((d) => `<i data-l="${lvl(d.tok)}" title="${d.day}: ${fmtN(d.tok)} tokens"></i>`).join('');
  body.innerHTML = `<div class="ov-stats">
      <div class="stat"><div class="k">Tokens</div><div class="v">${fmtN(s.tokens)}</div><div class="s">${fmtN(s.input)} in · ${fmtN(s.output)} out</div></div>
      <div class="stat"><div class="k">Chats</div><div class="v">${s.sessions}</div><div class="s">${s.messages} messages</div></div>
      <div class="stat"><div class="k">Cache hits</div><div class="v">${s.cacheRate == null ? '—' : `${(s.cacheRate * 100).toFixed(1)}%`}</div><div class="s">${fmtN(s.cached)} cached</div></div>
      <div class="stat"><div class="k">Top model</div><div class="v mono" style="font-size:14.5px;line-height:1.65">${esc(s.favorite || '—')}</div><div class="s">${s.activeDays} active day${s.activeDays === 1 ? '' : 's'}</div></div>
    </div>
    <div class="heat">${heat}</div>`;
}

// Where this window is heading at the current pace: { hit, txt } or null when it is too early to tell.
function forecast(w, spanMs) {
  if (!w || w.used == null || !w.resetsAt) return null;
  const left = w.resetsAt - Date.now();
  const gone = spanMs - left;
  if (left <= 0 || gone < 15 * 60e3 || w.used < 5) return null;
  if (w.used >= 100) return { hit: true, txt: `at the limit · back in ${untilTxt(w.resetsAt)}` };
  const need = (100 - w.used) / (w.used / gone);
  if (need < left) return { hit: true, at: Date.now() + need, txt: `limit in about ${untilTxt(Date.now() + need)} at this pace` };
  return { hit: false, txt: 'lasts until reset at this pace' };
}
function meter(label, w, span) {
  if (!w || w.used == null) return `<div class="meter"><div class="row"><span>${label}</span><span>—</span></div><div class="bar"><i style="width:0"></i></div></div>`;
  const p = Math.max(0, Math.min(100, Math.round(w.used)));
  const cls = p >= 90 ? 'bad' : p >= (setting('warnPct') || 80) ? 'warn' : '';
  const f = forecast(w, span);
  // The pace mark: where the bar will be when the window resets, if the rate holds.
  const proj = f && w.resetsAt ? Math.min(100, Math.round(w.used + (w.used / (span - (w.resetsAt - Date.now()))) * (w.resetsAt - Date.now()))) : 0;
  return `<div class="meter"><div class="row"><span>${label}</span><span>${p}%${w.resetsAt ? ` · ${untilTxt(w.resetsAt)}` : ''}</span></div><div class="bar">${proj > p ? `<b class="proj" style="width:${proj}%"></b>` : ''}<i class="${cls}" style="width:${p}%"></i></div>${f ? `<div class="fc-line ${f.hit ? 'hit' : ''}">${esc(f.txt)}</div>` : ''}</div>`;
}
// The plan windows of one account: the real 5-hour and weekly numbers when known, else Drift's own count.
function windows(a) {
  const u = a.usage || {};
  const ws = (u.plan && u.plan.windows) || [];
  const local = (k) => (u[k] && u[k].pct != null ? { used: u[k].pct, resetsAt: k === 'h5' ? u.windowResetsAt : null } : null);
  return {
    h5: ws.find((w) => w.id === '5h') || (ws.length > 2 ? null : ws[0]) || local('h5'),
    d7: ws.find((w) => w.id === 'week') || ws.find((w) => /^week/.test(w.id)) || (ws.length > 2 ? null : ws[1]) || local('d7'),
    all: ws,
  };
}
function plansHtml() {
  if (!S.agents.length) return '<div class="muted" style="padding:6px 2px">No accounts yet.</div>';
  return `<div class="plans">${S.agents.map((a) => {
    const w = windows(a);
    return `<div class="plan-row"><div class="plan-who">${logo(a.provider, 'sm')}<b>${esc(a.name)}</b>${a.state === 'working' ? '<span class="badge blue">working</span>' : a.state === 'limited' ? '<span class="badge bad">limit</span>' : ''}</div>${meter('5 hours', w.h5, 5 * 3600e3)}${meter('Week', w.d7, 7 * 86400e3)}</div>`;
  }).join('')}</div>`;
}
function recentHtml() {
  const list = S.threads.filter((t) => !t.empty).slice(0, 6);
  if (!list.length) return '<div class="muted" style="padding:6px 2px">No chats yet.</div>';
  return `<div class="list" style="margin:-4px -12px">${list.map((t) => `<button class="li" data-open="${t.id}" style="text-align:left;width:100%">${icon(t.team ? 'team' : 'compose', 16)}<div class="t"><b>${esc(t.title)}</b><span>${esc(wsName(t.workspace))}</span></div><small class="faint">${ago(t.updated)}</small></button>`).join('')}</div>`;
}
function homeAgentsChanged() {
  if (H.tab === 'plans') { const b = $('#ovBody'); if (b) b.innerHTML = plansHtml(); }
  if (typeof composerAgentsChanged === 'function') composerAgentsChanged();
}
