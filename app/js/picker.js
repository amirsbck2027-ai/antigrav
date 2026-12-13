/* global S, C, $, $$, esc, icon, call, logo, prov, agent, go, toast, closeMenu, openMenu, curAgent, teamList, teamMenu, saveC, composerAgentsChanged, MOD */
// Model and thinking pickers, ChatGPT style: the model sits at the top left of the window,
// thinking time is one chip in the composer. Choices stick per account across restarts.

const EFFORT = {
  none: ['Off', 'Answers right away', 0],
  minimal: ['Minimal', 'A quick look before answering', 1],
  low: ['Light', 'Fast, for easy tasks', 1],
  medium: ['Standard', 'Balanced speed and depth', 2],
  high: ['Extended', 'Thinks longer on harder work', 3],
  xhigh: ['Heavy', 'Deep thinking for tough problems', 4],
  max: ['Max', 'The most this model allows', 5],
  ultra: ['Ultra', 'Very long runs for big jobs', 5],
  persistent: ['Persistent', 'Keeps going until it is done', 5],
};
const effortName = (e) => (EFFORT[e] ? EFFORT[e][0] : e ? e[0].toUpperCase() + e.slice(1) : 'Auto');

// ---------- saved picks ----------
(() => {
  try { Object.assign(C.model, JSON.parse(localStorage.getItem('pickModel') || '{}')); } catch {}
  try { Object.assign(C.effort, JSON.parse(localStorage.getItem('pickEffort') || '{}')); } catch {}
})();
function savePicks() {
  localStorage.setItem('pickModel', JSON.stringify(C.model));
  localStorage.setItem('pickEffort', JSON.stringify(C.effort));
}

// ---------- catalog ----------
const MP = { loading: {} };
async function ensureModels(a) {
  if (!a || C.models[a.id]) return C.models[a.id];
  if (!MP.loading[a.id]) {
    MP.loading[a.id] = call('models:list', a.id)
      .catch(() => ({ models: [], efforts: [] }))
      .then((r) => {
        r.models = (r.models || []).map((m) => (typeof m === 'string' ? { id: m, name: m, desc: '', efforts: r.efforts || [] } : m));
        C.models[a.id] = r;
        delete MP.loading[a.id];
        // A saved model the account no longer has falls back to default.
        if (C.model[a.id] && r.models.length && !r.models.some((m) => m.id === C.model[a.id])) { delete C.model[a.id]; savePicks(); }
        composerAgentsChanged();
        return r;
      });
  }
  return MP.loading[a.id];
}
const modelInfo = (a, id) => { const ml = a && C.models[a.id]; return ml && id ? ml.models.find((m) => m.id === id) || null : null; };
const prettyModel = (id) => String(id || '').replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/^./, (c) => c.toUpperCase());
// The model a send would use: the pick, else the account setting, else the CLI's own.
function activeModel(a) {
  if (!a) return { id: '', name: 'Model', picked: false };
  const id = C.model[a.id] || a.model || '';
  const info = modelInfo(a, id);
  return { id, name: info ? info.name : id ? prettyModel(id) : 'Auto', picked: !!C.model[a.id], info, auto: !id };
}
// Thinking levels the active model takes; [] hides the chip.
function effortsFor(a) {
  if (!a) return [];
  const ml = C.models[a.id];
  const m = activeModel(a);
  if (m.info && Array.isArray(m.info.efforts)) return m.info.efforts;
  if (ml) return ml.efforts || [];
  return prov(a.provider).efforts || [];
}
function validEffort(a) {
  const e = C.effort[a.id];
  if (e && !effortsFor(a).includes(e)) { delete C.effort[a.id]; savePicks(); return ''; }
  return e || '';
}

// ---------- the model button in the title bar ----------
function mpHtml() {
  if (!['home', 'chat'].includes(S.view)) return '';
  if (!S.agents.length) return `<button class="mp" data-go="settings:accounts">${icon('plus', 15)}<b>Add an account</b></button>`;
  if (C.mode === 'team') {
    const ids = teamList();
    return `<button class="mp" id="mpBtn" title="Team members"><span class="mp-stack">${ids.slice(0, 3).map((id) => logo((agent(id) || {}).provider, 'xs')).join('')}</span><b>Team</b><span class="mp-sub">${ids.length} accounts</span>${icon('down', 13, 'chev')}</button>`;
  }
  const a = curAgent();
  ensureModels(a);
  const m = activeModel(a);
  // On Auto the brand leads, like "ChatGPT"; a picked model leads with its own name.
  return `<button class="mp" id="mpBtn" title="Switch model (${MOD} ⇧ M)">${logo(a.provider, 'xs')}<b>${esc(m.auto ? prov(a.provider).label : m.name)}</b><span class="mp-sub">${esc(a.name)}</span>${icon('down', 13, 'chev')}</button>`;
}
function mpRender() {
  const el = $('#mpSlot');
  if (!el) return;
  const h = mpHtml();
  if (el._h !== h) { el._h = h; el.innerHTML = h; }
}

let mpEl = null;
function mpClose() {
  if (!mpEl) return;
  mpEl.classList.add('out');
  const el = mpEl;
  mpEl = null;
  setTimeout(() => el.remove(), 140);
  document.removeEventListener('mousedown', mpAway, true);
  document.removeEventListener('keydown', mpKey, true);
}
function mpAway(e) { if (mpEl && !mpEl.contains(e.target) && !e.target.closest('#mpBtn')) mpClose(); }
function mpKey(e) {
  if (!mpEl) return;
  if (e.key === 'Escape') { e.stopPropagation(); mpClose(); return; }
  const items = $$('.mp-row:not([hidden])', mpEl).filter((x) => x.offsetParent);
  if (!items.length || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
  e.preventDefault();
  let i = items.indexOf(document.activeElement);
  if (e.key === 'Enter') { if (i >= 0) items[i].click(); return; }
  i = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
  items[i].focus();
}

async function modelPicker(btn) {
  if (mpEl) return mpClose();
  if (C.mode === 'team') return teamMenu(btn, { down: true });
  closeMenu();
  const a = curAgent();
  if (!a) return go('settings:accounts');
  const box = document.createElement('div');
  box.className = 'mp-pop';
  document.body.appendChild(box);
  mpEl = box;
  const place = () => {
    const r = ($('#mpBtn') || btn).getBoundingClientRect();
    box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = `${r.bottom + 6}px`;
  };
  const draw = async (acc, more) => {
    box.innerHTML = mpBody(acc, null, more);
    place();
    const ml = await ensureModels(acc);
    if (mpEl !== box) return;
    box.innerHTML = mpBody(acc, ml, more);
    place();
    const on = $('.mp-row.on', box) || $('.mp-row', box);
    if (on) on.focus({ preventScroll: true });
  };
  box.onclick = (e) => {
    const t = e.target;
    const acc = t.closest('[data-acc]');
    if (acc) {
      const n = agent(acc.dataset.acc);
      C.agentId = n.id; saveC();
      if (S.thread) { S.thread.agentId = n.id; call('thread:update', { id: S.thread.id, patch: { agentId: n.id } }).catch(() => {}); }
      composerAgentsChanged();
      return draw(n, false);
    }
    if (t.closest('[data-more]')) return draw(curAgent(), true);
    const row = t.closest('[data-model]');
    if (row) {
      const cur = curAgent();
      if (row.dataset.model) C.model[cur.id] = row.dataset.model; else delete C.model[cur.id];
      validEffort(cur);
      savePicks();
      composerAgentsChanged();
      mpClose();
      return;
    }
    if (t.closest('[data-manage]')) { mpClose(); go('settings:accounts'); }
  };
  setTimeout(() => { document.addEventListener('mousedown', mpAway, true); document.addEventListener('keydown', mpKey, true); });
  draw(a, false);
}

function mpBody(a, ml, more) {
  const accs = S.agents.length > 1 ? `<div class="mp-accs">${S.agents.map((x) => `<button class="mp-acc ${x.id === a.id ? 'on' : ''}" data-acc="${x.id}" title="${esc(prov(x.provider).label)}">${logo(x.provider, 'xs')}<span>${esc(x.name)}</span>${x.state === 'working' ? '<i class="dot work"></i>' : x.state === 'limited' ? '<i class="dot bad"></i>' : ''}</button>`).join('')}</div>` : '';
  const head = `<div class="mp-head">${logo(a.provider, 'sm')}<div class="grow"><b>${esc(a.name)}</b><span>${esc(prov(a.provider).label)}${ml && ml.live ? ' · live list' : ''}</span></div></div>`;
  if (!ml) return `${accs}${head}<div class="mp-list"><div class="mp-skel"></div><div class="mp-skel"></div><div class="mp-skel"></div></div>`;
  const cur = C.model[a.id] || '';
  const row = (id, name, desc, extra = '') => `<button class="mp-row ${cur === id ? 'on' : ''}" data-model="${esc(id)}" tabindex="0"><div class="grow"><b>${esc(name)}${extra}</b>${desc ? `<span>${esc(desc)}</span>` : ''}</div><span class="tick">${cur === id ? icon('check', 16) : ''}</span></button>`;
  const models = ml.models || [];
  // Newest first; previous generations and anything past the first five fold under "More models".
  const old = (m) => /previous|legacy|older/i.test(m.desc || '');
  const main = models.filter((m) => !old(m)).slice(0, 5);
  const rest = models.filter((m) => !main.includes(m));
  const showRest = more || rest.some((m) => m.id === cur);
  const think = (m) => (m.efforts && m.efforts.length ? '' : ' <em>no thinking</em>');
  const list = [
    row('', 'Auto', a.model ? `Account default: ${prettyModel(a.model)}` : 'Let the CLI choose'),
    ...main.map((m) => row(m.id, m.name, m.desc, think(m))),
    ...(rest.length ? (showRest ? [`<div class="mp-label">More models</div>`, ...rest.map((m) => row(m.id, m.name, m.desc, think(m)))] : [`<button class="mp-row mp-more" data-more tabindex="0"><div class="grow"><b>More models</b><span>${rest.length} older or special models</span></div>${icon('right', 15)}</button>`]) : []),
  ].join('');
  const empty = models.length ? '' : '<div class="mp-note">This account picks its own model.</div>';
  return `${accs}${head}<div class="mp-list">${list}${empty}</div><div class="mp-foot"><button data-manage>${icon('settings', 14)}Manage accounts</button><kbd class="kbd">${MOD} ⇧ M</kbd></div>`;
}

// ---------- thinking chip in the composer ----------
function effortChipHtml() {
  if (C.mode === 'team' || !S.agents.length) return '';
  const a = curAgent();
  if (!a) return '';
  const list = effortsFor(a);
  if (!list.length) return '';
  const e = validEffort(a);
  const lvl = e ? EFFORT[e] ? EFFORT[e][2] : 2 : 0;
  return `<button class="think-chip ${e ? 'on' : ''}" id="pickEffort" title="Thinking time">${barsHtml(lvl)}<span>${e ? esc(effortName(e)) : 'Think'}</span>${icon('down', 12, 'chev')}</button>`;
}
const barsHtml = (lvl) => `<span class="bars" data-l="${lvl}"><i></i><i></i><i></i><i></i><i></i></span>`;
function effortMenu(btn) {
  const a = curAgent();
  if (!a) return;
  const list = effortsFor(a);
  const cur = validEffort(a);
  const m = activeModel(a);
  const def = m.info && m.info.def;
  const pick = (e) => { if (e) C.effort[a.id] = e; else delete C.effort[a.id]; savePicks(); composerAgentsChanged(); };
  openMenu(btn, [
    { head: `Thinking time · ${m.name}` },
    { label: 'Auto', bars: 0, sub: def ? `Model default (${effortName(def)})` : 'Model default', on: !cur, fn: () => pick('') },
    ...list.map((e) => ({ label: effortName(e), sub: EFFORT[e] ? EFFORT[e][1] : '', on: cur === e, right: e === def ? 'default' : '', bars: EFFORT[e] ? EFFORT[e][2] : 2, fn: () => pick(e) })),
  ], { up: true, cls: 'think-menu' });
}
