/* global S, $, esc, icon, call, fail, toast, go, md, ago, fmtN, modal, closeModal, hive, setting, saveSettings, renderSettings */
// Updates: a small card in the sidebar while one is on its way, the About page card with
// release notes, and a "What's new" note the first time a new version opens.

const U = { toastFor: '' };
const bytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const relDate = (d) => { const t = Date.parse(d); return t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''; };

// ---------- sidebar card ----------
function updSideHtml() {
  const u = S.update || {};
  if (u.state === 'downloading') {
    const p = Math.round(u.percent || 0);
    return `<button class="upd-side" data-upd="about">${icon('download', 15)}<div class="grow"><b>Downloading ${esc(u.version)}</b><span class="bar"><i style="width:${p}%"></i></span></div><small>${p}%</small></button>`;
  }
  if (u.state === 'ready') return `<button class="upd-side ready" data-upd="install">${icon('refresh', 15)}<div class="grow"><b>Update ready</b><span>Restart to get Drift ${esc(u.version)}</span></div><span class="go">Restart</span></button>`;
  if (u.state === 'available') return `<button class="upd-side" data-upd="about">${icon('spark', 15)}<div class="grow"><b>Drift ${esc(u.version)} is out</b><span>See what is new</span></div>${icon('right', 14)}</button>`;
  return '';
}
function updSide() {
  const el = $('#updSlot');
  if (!el) return;
  const h = updSideHtml();
  if (el._h === h) return;
  el._h = h;
  el.innerHTML = h;
}
function wireUpdSide() {
  $('#updSlot').onclick = (e) => {
    const b = e.target.closest('[data-upd]');
    if (!b) return;
    if (b.dataset.upd === 'install') return updInstall();
    go('settings:about');
  };
}

async function updInstall() {
  const ok = !S.agents.some((a) => a.state === 'working') || (await confirmBox('Restart now?', 'A reply is still running. It stops when Drift restarts.', 'Restart', true));
  if (ok) call('update:install').catch(fail);
}

// Called for every push:update.
function updChanged(u) {
  const was = S.update || {};
  S.update = u;
  updSide();
  if (S.view === 'settings' && S.page === 'about') {
    const card = $('#updCard');
    if (card && u.state === 'downloading' && was.state === 'downloading') updProgress(card, u); else renderSettings();
  }
  if (u && u.state === 'ready' && U.toastFor !== `r${u.version}`) {
    U.toastFor = `r${u.version}`;
    toast(`Drift ${u.version} is ready.`, { icon: 'download', action: 'Restart', onAction: updInstall, ms: 9000 });
  } else if (u && u.state === 'available' && U.toastFor !== `a${u.version}`) {
    U.toastFor = `a${u.version}`;
    toast(`Drift ${u.version} is available.`, { icon: 'spark', action: 'See', onAction: () => go('settings:about'), ms: 7000 });
  }
}
// Progress only: no full redraw for every tick.
function updProgress(card, u) {
  const p = Math.round(u.percent || 0);
  const bar = $('.upd-bar i', card);
  if (bar) bar.style.width = `${p}%`;
  const t = $('.upd-pct', card);
  if (t) t.textContent = `${p}%${u.speed ? ` · ${bytes(u.speed)}/s` : ''}${u.size ? ` · ${bytes(u.size)}` : ''}`;
}

// ---------- About page card ----------
function updCardHtml() {
  const u = S.update || {};
  const dev = /-dev$/.test(S.version);
  let ic = 'check', title = 'You are up to date', sub = u.checkedAt ? `Checked ${ago(u.checkedAt)}` : 'Drift looks for new versions on start and every half hour.', acts = `<button class="btn sm" id="updCheck">${icon('refresh', 14)}Check now</button>`, body = '';
  if (!u.checkedAt && (!u.state || u.state === 'idle' || u.state === 'current')) { ic = 'download'; title = 'Updates'; sub = dev ? 'This is a dev build. Check now looks at GitHub anyway.' : 'Drift looks for new versions on start and every half hour.'; }
  if (u.skipped) sub = `Skipping ${esc(u.skipped)}. ${sub}`;
  if (u.state === 'checking') { ic = 'spin'; title = 'Checking for updates…'; sub = ''; acts = ''; }
  if (u.state === 'error') { ic = 'warn'; title = 'Could not check'; sub = esc(u.message || 'Something went wrong.'); acts = u.version && u.installable ? `<button class="btn sm primary" id="updGet">${icon('download', 14)}Try again</button>` : `<button class="btn sm" id="updCheck">${icon('refresh', 14)}Try again</button>`; }
  if (u.state === 'available') {
    ic = 'spark'; title = `Drift ${esc(u.version)} is available`; sub = [relDate(u.date), u.size ? bytes(u.size) : ''].filter(Boolean).join(' · ');
    acts = `<button class="btn sm ghost" id="updSkip">Skip this version</button><button class="btn sm primary" id="updGet">${icon(u.installable ? 'download' : 'external', 14)}${u.installable ? 'Download' : 'Get it'}</button>`;
  }
  if (u.state === 'downloading') {
    ic = 'download'; title = `Downloading Drift ${esc(u.version)}`; sub = ''; acts = '';
    const p = Math.round(u.percent || 0);
    body = `<div class="upd-prog"><span class="upd-bar"><i style="width:${p}%"></i></span><span class="upd-pct">${p}%</span></div>`;
  }
  if (u.state === 'ready') { ic = 'refresh'; title = `Drift ${esc(u.version)} is ready`; sub = 'Restart to finish. Your chats stay as they are.'; acts = `<button class="btn sm primary" id="updGo">${icon('refresh', 14)}Restart and update</button>`; }
  const notes = u.notes && ['available', 'downloading', 'ready'].includes(u.state)
    ? `<details class="upd-notes" ${u.state !== 'downloading' ? 'open' : ''}><summary>${icon('right', 13, 'chev')}What is new</summary><div class="md">${md(u.notes)}</div>${u.page ? `<a href="${esc(u.page)}" class="upd-link">${icon('github', 13)}Release on GitHub</a>` : ''}</details>`
    : '';
  return `<div class="upd-card ${esc(u.state || 'idle')}" id="updCard">
    <div class="upd-top"><span class="upd-ic">${ic === 'spin' ? '<i class="spinner"></i>' : icon(ic, 18)}</span><div class="grow"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div><div class="upd-acts">${acts}</div></div>
    ${body}${notes}</div>`;
}
function wireUpdCard() {
  const b = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  b('#updCheck', async (e) => { e.currentTarget.classList.add('busy'); await call('update:check').catch(fail); renderSettings(); });
  b('#updGet', async () => {
    const r = await call('update:download').catch(fail);
    if (r && r.page) hive.openUrl(r.page);
  });
  b('#updSkip', () => call('update:skip').then((u) => { S.update = u; updSide(); renderSettings(); toast('Skipped. Drift tells you about the next one.'); }).catch(fail));
  b('#updGo', updInstall);
  b('#updNotes', () => whatsNew(S.version, true));
}

// ---------- What's new ----------
async function whatsNew(version, manual) {
  const r = await call('update:notes', version).catch((e) => { if (manual) fail(e); return null; });
  if (!r) return;
  const m = modal(`<div class="wn-head"><span class="wn-badge">${icon('spark', 14)}New</span><h2>What is new in Drift ${esc(r.version)}</h2>${r.date ? `<p class="sub">${esc(relDate(r.date))}</p>` : ''}</div>
    <div class="md wn-body">${r.notes ? md(r.notes) : '<p>Small fixes and polish.</p>'}</div>
    <div class="modal-acts">${r.page ? `<a class="btn ghost" href="${esc(r.page)}">${icon('github', 14)}On GitHub</a>` : ''}<button class="btn primary" data-x>Got it</button></div>`, { wide: true });
  m.onclick = (e) => { if (e.target.closest('[data-x]')) closeModal(); };
}
// After an update, once: show the notes of the version that just opened.
function whatsNewOnBoot() {
  const last = localStorage.getItem('lastVersion');
  localStorage.setItem('lastVersion', S.version);
  if (!last || last === S.version || /-dev$/.test(S.version)) return;
  setTimeout(() => whatsNew(S.version, false), 1200);
}
