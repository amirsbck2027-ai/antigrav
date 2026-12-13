/* global S, $, $$, esc, icon, call, fail, toast, setting, saveSettings, hive, seg, segInd, wireSeg, debounce, wsName */
// The side panel of a chat: an iPhone-style viewer for the web build, the Expo Go code,
// and a terminal for dev servers. The viewer renders the real page in a device frame,
// sized to the device's CSS pixels and scaled to fit, so layouts break where a phone would.

const DEVICES = [
  { id: 'iphone-16-pro', name: 'iPhone 16 Pro', w: 402, h: 874, r: 62, bz: 12, kind: 'island' },
  { id: 'iphone-16-pro-max', name: 'iPhone 16 Pro Max', w: 440, h: 956, r: 66, bz: 12, kind: 'island' },
  { id: 'iphone-16', name: 'iPhone 16', w: 393, h: 852, r: 58, bz: 13, kind: 'island' },
  { id: 'iphone-se', name: 'iPhone SE', w: 375, h: 667, r: 40, bz: 14, kind: 'plain' },
  { id: 'pixel-9', name: 'Pixel 9', w: 412, h: 915, r: 48, bz: 11, kind: 'pixel' },
  { id: 'galaxy-s24', name: 'Galaxy S24', w: 384, h: 832, r: 44, bz: 10, kind: 'pixel' },
  { id: 'ipad-mini', name: 'iPad mini', w: 744, h: 1133, r: 36, bz: 18, kind: 'plain' },
  { id: 'desktop', name: 'Desktop', w: 1280, h: 800, r: 12, bz: 0, kind: 'desktop' },
];

const P = {
  open: false, tab: 'preview', seen: {},
  land: false, url: '', key: 0,
  terms: {}, // id -> { id, threadId, cwd, out: [], running, title }
  termId: null,
};
const device = () => DEVICES.find((d) => d.id === setting('preview')) || DEVICES[0];

function openPanel(tab, toggle) {
  if (toggle && P.open && P.tab === tab) return closePanel();
  P.open = true;
  P.tab = tab === 'expo' && !(S.thread && S.thread.expo) ? 'preview' : tab;
  drawPanel();
}
function closePanel() {
  P.open = false;
  const s = $('#panelSlot');
  if (s) s.innerHTML = '';
  syncPanelBtns();
}
function syncPanelBtns() {
  $$('#tActs [data-panel]').forEach((b) => b.classList.toggle('on', P.open && (b.dataset.panel === P.tab || (b.dataset.panel === 'preview' && P.tab === 'expo'))));
}

function drawPanel() {
  const slot = $('#panelSlot');
  if (!slot || !S.thread) return;
  const t = S.thread;
  const tabs = [['preview', 'Preview', 'device']];
  if (t.expo && t.expo.url) tabs.push(['expo', 'Expo Go', 'qr']);
  tabs.push(['term', 'Terminal', 'terminal']);
  slot.innerHTML = `<aside class="panel" id="panel" style="--panel-w:${setting('panelW') || 440}px">
    <div class="panel-grip" id="pGrip"></div>
    <div class="panel-head">${seg(tabs, P.tab, 'sm')}<button class="icon-btn sm" id="pClose" title="Close">${icon('x', 16)}</button></div>
    <div id="pBody" style="flex:1;min-height:0;display:flex;flex-direction:column"></div></aside>`;
  const panel = $('#panel');
  wireSeg(panel, (v) => { P.tab = v; drawBody(); syncPanelBtns(); });
  requestAnimationFrame(() => segInd(panel));
  $('#pClose').onclick = closePanel;
  wireGrip($('#pGrip'), panel);
  drawBody();
  syncPanelBtns();
}
function wireGrip(g, panel) {
  g.onpointerdown = (e) => {
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    g.classList.add('on');
    const x0 = e.clientX, w0 = panel.offsetWidth;
    const ifr = $('#pvFrame');
    if (ifr) ifr.style.pointerEvents = 'none';
    g.onpointermove = (ev) => {
      const w = Math.max(320, Math.min(innerWidth - 420, w0 + (x0 - ev.clientX)));
      panel.style.setProperty('--panel-w', `${w}px`);
      previewFit();
    };
    g.onpointerup = () => {
      g.onpointermove = null;
      g.classList.remove('on');
      if (ifr) ifr.style.pointerEvents = '';
      saveSettings({ panelW: panel.offsetWidth });
    };
  };
}
function drawBody() {
  const b = $('#pBody');
  if (!b) return;
  if (P.tab === 'preview') return drawPreview(b);
  if (P.tab === 'expo') return drawExpo(b);
  return drawTerm(b);
}
// Called when the chat's links change.
function panelLinks() {
  if (!P.open) return;
  const t = S.thread;
  const has = !!(t && t.expo && t.expo.url);
  const tabsHave = !!$('#panel [data-v="expo"]');
  if (has !== tabsHave) return drawPanel();
  if (P.tab === 'preview' && t && t.preview && t.preview.url !== P.url) drawBody();
  if (P.tab === 'expo') drawBody();
}

// ---------- the device viewer ----------
function drawPreview(b) {
  const t = S.thread;
  const d = device();
  const url = (t.preview && t.preview.url) || '';
  P.url = url;
  b.innerHTML = `<div class="pv-bar">
      <button class="pick" id="pvDev" title="Device">${icon(d.kind === 'desktop' ? 'globe' : 'device', 14)}<b>${esc(d.name)}</b>${icon('down', 12, 'chev')}</button>
      <input class="pv-url" id="pvUrl" value="${esc(url)}" placeholder="http://localhost:8081" spellcheck="false">
      <button class="icon-btn sm" id="pvRot" title="Rotate" ${d.kind === 'desktop' ? 'disabled' : ''}>${icon('rotate', 15)}</button>
      <button class="icon-btn sm" id="pvReload" title="Reload">${icon('refresh', 15)}</button>
      <button class="icon-btn sm" id="pvOut" title="Open in browser">${icon('external', 15)}</button>
    </div><div class="pv-stage" id="pvStage">${url ? deviceHtml(d, url) : emptyHtml()}</div>`;
  $('#pvDev').onclick = (e) => openMenu(e.currentTarget, DEVICES.map((x) => ({ label: x.name, sub: `${x.w} × ${x.h}`, icon: x.kind === 'desktop' ? 'globe' : 'device', on: x.id === d.id, fn: () => { saveSettings({ preview: x.id }).then(() => drawBody()); } })));
  const go = () => {
    let v = $('#pvUrl').value.trim();
    if (!v) return;
    if (!/^[a-z]+:\/\//i.test(v)) v = `http://${v}`;
    call('thread:preview', { id: t.id, url: v }).catch(fail);
    t.preview = { url: v, from: 'You', at: Date.now() };
    drawBody();
  };
  $('#pvUrl').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  $('#pvRot').onclick = () => { P.land = !P.land; drawBody(); };
  $('#pvReload').onclick = () => { P.key++; drawBody(); };
  $('#pvOut').onclick = () => url && hive.openUrl(url);
  const ifr = $('#pvFrame');
  if (ifr) {
    ifr.onload = () => { const l = $('#pvLoad'); if (l) l.classList.add('gone'); };
    setTimeout(() => { const l = $('#pvLoad'); if (l) l.classList.add('gone'); }, 6000);
  }
  const run = $('[data-pvrun]', b);
  if (run) run.onclick = () => openPanel('term');
  previewFit();
}
function deviceHtml(d, url) {
  const land = P.land && d.kind !== 'desktop';
  const sw = land ? d.h : d.w, sh = land ? d.w : d.h;
  const W = sw + d.bz * 2, H = sh + d.bz * 2;
  const cut = d.kind === 'island' ? '<i class="island"></i>' : d.kind === 'pixel' ? '<i class="notch-pixel"></i>' : '';
  const bar = d.kind === 'island' || d.kind === 'pixel' ? '<i class="home-bar"></i>' : '';
  const sep = url.includes('?') ? '&' : '?';
  return `<div class="device ${land ? 'land' : ''} ${d.kind === 'desktop' ? 'desktop' : ''}" id="pvDevice" data-w="${W}" data-h="${H}" style="width:${W}px;height:${H}px;--dr:${d.r}px;--bz:${d.bz}px">
    <i class="frame"></i>
    ${d.kind !== 'desktop' ? `<i class="btn-side" style="left:-2px;top:${land ? 'auto' : '22%'};height:${land ? 0 : 60}px"></i><i class="btn-side" style="right:-2px;top:${land ? 'auto' : '28%'};height:${land ? 0 : 90}px"></i>` : ''}
    <div class="screen"><iframe id="pvFrame" src="${esc(url + (P.key ? `${sep}_drift=${P.key}` : ''))}" style="width:${sw}px;height:${sh}px" allow="clipboard-read; clipboard-write; camera; microphone; geolocation"></iframe><div class="pv-loading" id="pvLoad">Loading…</div></div>
    ${cut}${bar}</div>`;
}
function emptyHtml() {
  return `<div class="pv-empty"><div class="ph">${icon('device', 30)}</div>
    <b>No preview yet</b>
    <span>When a dev server starts in this chat, its page shows here inside the phone. For Expo apps, run <code>npx expo start --web</code>. You can also type a link above.</span>
    <button class="btn sm" data-pvrun>${icon('terminal', 14)}Open terminal</button></div>`;
}
// Scale the device to fit the stage. Runs on open, resize and panel drag.
function previewFit() {
  const st = $('#pvStage'), dv = $('#pvDevice');
  if (!st || !dv) return;
  const pad = 36;
  const s = Math.min(1, (st.clientWidth - pad) / +dv.dataset.w, (st.clientHeight - pad) / +dv.dataset.h);
  dv.style.transform = `scale(${Math.max(0.1, s)})`;
  dv.style.margin = `${(+dv.dataset.h * (s - 1)) / 2}px ${(+dv.dataset.w * (s - 1)) / 2}px`;
}

// ---------- Expo Go ----------
async function drawExpo(b) {
  const e = S.thread.expo;
  if (!e || !e.url) { P.tab = 'preview'; return drawPanel(); }
  b.innerHTML = `<div class="pv-stage" style="align-content:center"><div class="pv-empty" style="max-width:320px">
    <div class="qr-box" id="expoQr" style="width:220px;height:220px"></div>
    <b>Scan with Expo Go</b>
    <span>Same Wi-Fi as this computer. Or use the iPhone viewer for the web build.</span>
    <code style="font-size:11.5px;word-break:break-all">${esc(e.url)}</code>
    <div style="display:flex;gap:8px"><button class="btn sm" id="expoCopy">${icon('copy', 13)}Copy link</button><button class="btn sm ghost" id="expoClear">${icon('x', 13)}Clear</button></div>
  </div></div>`;
  $('#expoCopy').onclick = () => hive.copy(e.url).then(() => toast('Copied.'));
  $('#expoClear').onclick = () => { call('thread:expo', { id: S.thread.id }).catch(fail); S.thread.expo = null; P.tab = 'preview'; drawPanel(); };
  const r = await call('remote:qr', e.url).catch(() => null);
  const q = $('#expoQr');
  if (q && r) q.innerHTML = r.svg;
}

// ---------- terminal ----------
function chatTerm() {
  const t = S.thread;
  const mine = Object.values(P.terms).filter((x) => x.threadId === t.id);
  if (P.termId && P.terms[P.termId] && P.terms[P.termId].threadId === t.id) return P.terms[P.termId];
  if (mine.length) return (P.termId = mine[mine.length - 1].id, mine[mine.length - 1]);
  return newTerm();
}
function newTerm() {
  const t = S.thread;
  const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  P.terms[id] = { id, threadId: t.id, cwd: t.workspace, out: [], running: false, title: 'shell' };
  P.termId = id;
  return P.terms[id];
}
function drawTerm(b) {
  const t = S.thread;
  const cur = chatTerm();
  const mine = Object.values(P.terms).filter((x) => x.threadId === t.id);
  b.innerHTML = `<div class="term">
    <div class="term-tabs">${mine.map((x) => `<button class="term-tab ${x.id === cur.id ? 'on' : ''}" data-term="${x.id}"><i class="dotr ${x.running ? 'run' : ''}"></i>${esc(x.title)}</button>`).join('')}
      <button class="term-tab" id="termNew" title="New terminal">${icon('plus', 13)}</button>
      <span class="grow"></span>
      ${cur.running ? `<button class="term-tab" id="termStop">${icon('stop', 12)}Stop</button>` : ''}
      <button class="term-tab" id="termClear" title="Clear">${icon('trash', 13)}</button></div>
    <div class="term-out" id="termOut">${cur.out.map(lineHtml).join('') || '<span class="cmd">Commands run in this chat\'s folder. Dev server links open in the preview.</span>\n'}</div>
    <div class="term-in"><span class="cwd" title="${esc(cur.cwd)}">${esc(wsName(cur.cwd))}</span><span style="color:var(--blue)">›</span><input id="termIn" placeholder="${cur.running ? 'running…' : 'npm run dev'}" spellcheck="false" autocomplete="off"></div></div>`;
  const o = $('#termOut');
  o.scrollTop = o.scrollHeight;
  const inp = $('#termIn');
  const hist = (P.hist = P.hist || []);
  let hi = hist.length;
  inp.onkeydown = (e) => {
    if (e.key === 'Enter' && inp.value.trim()) { const v = inp.value; hist.push(v); hi = hist.length; inp.value = ''; termRun(v); }
    else if (e.key === 'ArrowUp' && hist.length) { e.preventDefault(); hi = Math.max(0, hi - 1); inp.value = hist[hi]; }
    else if (e.key === 'ArrowDown' && hist.length) { e.preventDefault(); hi = Math.min(hist.length, hi + 1); inp.value = hist[hi] || ''; }
    else if (e.key === 'c' && e.ctrlKey && cur.running && !inp.value) call('term:kill', cur.id).catch(() => {});
  };
  b.querySelector('.term-tabs').onclick = (e) => {
    const x = e.target.closest('[data-term]');
    if (x) { P.termId = x.dataset.term; return drawBody(); }
    if (e.target.closest('#termNew')) { newTerm(); return drawBody(); }
    if (e.target.closest('#termStop')) return call('term:kill', cur.id).catch(fail);
    if (e.target.closest('#termClear')) { cur.out = []; drawBody(); }
  };
  if (innerWidth > 640) inp.focus();
}
const lineHtml = (l) => `<span class="${l.k}">${esc(l.s)}</span>`;
function termPush(term, s, k = '') {
  const last = term.out[term.out.length - 1];
  if (last && last.k === k && last.s.length < 4000) last.s += s; else term.out.push({ s, k });
  if (term.out.length > 1500) term.out.splice(0, term.out.length - 1200);
  if (P.open && P.tab === 'term' && P.termId === term.id) {
    const o = $('#termOut');
    if (!o) return;
    const near = o.scrollHeight - o.scrollTop - o.clientHeight < 60;
    if (o.firstChild && !o._live) { o.innerHTML = ''; o._live = 1; }
    o.insertAdjacentHTML('beforeend', lineHtml({ s, k }));
    if (o.childNodes.length > 2000) o.innerHTML = term.out.map(lineHtml).join('');
    if (near) o.scrollTop = o.scrollHeight;
  }
}
async function termRun(cmd) {
  if (!S.thread) return;
  const term = chatTerm();
  if (term.running) { toast('This terminal is busy. Opened a new one.'); newTerm(); if (P.tab === 'term') drawBody(); return termRun(cmd); }
  term.title = cmd.split(/\s+/).slice(0, 3).join(' ').slice(0, 24);
  term.running = true;
  if (P.tab === 'term') drawBody();
  termPush(term, `$ ${cmd}\n`, 'cmd');
  const r = await call('term:run', { id: term.id, cwd: term.cwd, command: cmd, threadId: term.threadId }).catch((e) => ({ error: e.message }));
  if (r && r.error) { term.running = false; termPush(term, `${r.error}\n`, 'err'); }
  if (r && r.cwd) term.cwd = r.cwd;
}
function termOut({ id, data, err }) {
  const term = P.terms[id];
  if (term) termPush(term, data, err ? 'err' : '');
}
function termExit({ id, code, cwd }) {
  const term = P.terms[id];
  if (!term) return;
  term.running = false;
  if (cwd) term.cwd = cwd;
  if (code) termPush(term, `exited with code ${code}\n`, 'err');
  if (P.open && P.tab === 'term' && S.thread && term.threadId === S.thread.id) {
    const inp = $('#termIn');
    const v = inp ? inp.value : '';
    drawBody();
    const n = $('#termIn');
    if (n) n.value = v;
  }
}
// A command started from the phone shows up as its own terminal.
function termNew({ id, threadId, cwd, command }) {
  P.terms[id] = { id, threadId, cwd, out: [{ s: `$ ${command}\n`, k: 'cmd' }], running: true, title: String(command).split(/\s+/).slice(0, 3).join(' ').slice(0, 24) };
  if (P.open && P.tab === 'term' && S.thread && S.thread.id === threadId) { P.termId = id; drawBody(); }
}
