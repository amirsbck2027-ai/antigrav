/* global S, C, $, $$, esc, icon, call, logo, prov, agent, go, toast, closeMenu, openMenu, curAgent, teamList, teamMenu, saveC, composerAgentsChanged, MOD */
// Model and thinking pickers, ChatGPT style: the model sits at the top left of the window,
// thinking time is one chip in the composer. Choices stick per account across restarts.

const EFFORT = {
  none: ['Off', 'Answers right away', 0],
  minimal: ['Minimal', 'A quick look before answering', 1],
  low: ['Low', 'Fast, for easy tasks', 1],
  medium: ['Medium', 'Balanced speed and depth', 2],
  high: ['High', 'Thinks longer on harder work', 3],
  xhigh: ['Extra high', 'Deep thinking for tough problems', 4],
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

// ---------- thinking effort: a chip in the composer that opens a slider ----------
// The chip reads "Thinking effort" on Auto, else the level. The pop-up has the level name on
// top (tap it for the full list) and a slider with one stop per level the model takes.
// Higher levels heat up: the fill warms from blue to violet, the top level turns into a moving
// rainbow with a spinning border, rainbow letters and a burst of sparks when you reach it.
const effTier = (e) => (e && EFFORT[e] ? Math.min(5, Math.max(1, EFFORT[e][2])) : 0);
const rainbow = (txt) => [...txt].map((c, k) => `<span class="ch" style="--k:${k}">${c === ' ' ? '&nbsp;' : esc(c)}</span>`).join('');
function effortChipHtml() {
  if (C.mode === 'team' || !S.agents.length) return '';
  const a = curAgent();
  if (!a) return '';
  if (!effortsFor(a).length) return '';
  const e = validEffort(a);
  const tier = effTier(e);
  return `<button class="think-chip ${e ? 'on' : ''}" data-tier="${tier}" id="pickEffort" title="Thinking effort" aria-haspopup="dialog">${e ? `${barsHtml(EFFORT[e] ? EFFORT[e][2] : 2)}<span class="tc-name">${tier >= 5 ? rainbow(effortName(e)) : esc(effortName(e))}</span>` : '<span>Thinking effort</span>'}${icon('down', 12, 'chev')}</button>`;
}
const barsHtml = (lvl) => `<span class="bars" data-l="${lvl}"><i></i><i></i><i></i><i></i><i></i></span>`;

let efEl = null;
function efClose() {
  if (!efEl) return;
  const el = efEl;
  efEl = null;
  el.classList.add('out');
  setTimeout(() => el.parentNode && el.parentNode.removeChild(el), 140);
  document.removeEventListener('mousedown', efAway, true);
  document.removeEventListener('keydown', efKey, true);
}
function efAway(e) { if (efEl && !efEl.contains(e.target) && !e.target.closest('#pickEffort')) efClose(); }
function efKey(e) {
  if (!efEl) return;
  if (e.key === 'Escape') { e.stopPropagation(); efClose(); return; }
  if (efEl._list) return;
  if (['ArrowLeft', 'ArrowDown'].includes(e.key)) { e.preventDefault(); efEl._step(-1); }
  if (['ArrowRight', 'ArrowUp'].includes(e.key)) { e.preventDefault(); efEl._step(1); }
  if (e.key === 'Home') { e.preventDefault(); efEl._go(0, true); }
  if (e.key === 'End') { e.preventDefault(); efEl._go(1e9, true); }
  if (e.key === 'Enter') { e.preventDefault(); efClose(); }
}
// A ring of sparks thrown out from the knob.
function efSparks(track) {
  if (document.documentElement.dataset.motion === 'off') return;
  const knob = $('.ef-knob', track);
  if (!knob) return;
  const tr = track.getBoundingClientRect();
  const kr = knob.getBoundingClientRect();
  const wrap = document.createElement('div');
  wrap.className = 'ef-sparks';
  wrap.style.left = `${kr.left - tr.left + kr.width / 2}px`;
  wrap.style.top = `${kr.top - tr.top + kr.height / 2}px`;
  const colors = ['#4285F4', '#A274F5', '#EA4335', '#FBBC04', '#34A853', '#ffffff'];
  wrap.innerHTML = Array.from({ length: 14 }, (_, k) => {
    const ang = (k / 14) * Math.PI * 2 + Math.random() * 0.4;
    const d = 22 + Math.random() * 18;
    return `<i style="--x:${(Math.cos(ang) * d).toFixed(1)}px;--y:${(Math.sin(ang) * d).toFixed(1)}px;--c:${colors[k % colors.length]};--d:${(Math.random() * 80) | 0}ms"></i>`;
  }).join('');
  track.appendChild(wrap);
  setTimeout(() => wrap.parentNode && wrap.parentNode.removeChild(wrap), 900);
}

function effortMenu(btn) {
  if (efEl) return efClose();
  closeMenu();
  const a = curAgent();
  if (!a) return;
  const list = effortsFor(a);
  if (!list.length) return;
  const m = activeModel(a);
  const def = (m.info && m.info.def) || (list.includes('medium') ? 'medium' : list[0]);
  const box = document.createElement('div');
  box.className = 'ef-pop';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Thinking effort');
  document.body.appendChild(box);
  efEl = box;
  // On Auto the knob sits on the model's default, dimmed, so the slider never looks empty.
  let i = Math.max(0, list.indexOf(validEffort(a) || def));
  const pick = (e) => { if (e) C.effort[a.id] = e; else delete C.effort[a.id]; savePicks(); composerAgentsChanged(); };
  const pctOf = (k) => (list.length > 1 ? (k / (list.length - 1)) * 100 : 100);
  const place = () => {
    const chip = $('#pickEffort') || btn;
    const r = chip.getBoundingClientRect();
    const w = box.offsetWidth;
    box.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
    box.style.top = `${Math.max(8, r.top - box.offsetHeight - 8)}px`;
  };
  const nameHtml = (txt, tier) => `<span class="ef-word">${tier >= 5 ? rainbow(txt) : esc(txt)}</span>${icon('right', 12)}`;
  const slider = () => {
    const cur = validEffort(a);
    const tier = cur ? effTier(list[i]) : 0;
    box.dataset.tier = tier;
    return `<button class="ef-name" data-list title="All levels">${nameHtml(cur ? effortName(list[i]) : 'Auto', tier)}</button>
      <div class="ef-sub">${esc(cur ? (EFFORT[list[i]] || ['', ''])[1] : `Model default · ${effortName(def)}`)}</div>
      <div class="ef-track ${cur ? '' : 'auto'}" role="slider" tabindex="0" aria-label="Thinking effort" aria-valuemin="0" aria-valuemax="${list.length - 1}" aria-valuenow="${i}" aria-valuetext="${esc(effortName(list[i]))}" style="--p:${pctOf(i)}%">
        <div class="ef-rail"><div class="ef-fill"></div>${list.map((_, k) => `<i class="ef-dot ${k <= i ? 'in' : ''}" style="left:${pctOf(k)}%"></i>`).join('')}<div class="ef-knob"></div></div>
      </div>`;
  };
  const listView = () => {
    const cur = validEffort(a);
    box.dataset.tier = effTier(cur);
    const row = (e, name, sub, on, lvl) => `<button class="ef-row ${on ? 'on' : ''}" data-e="${e}" data-tier="${effTier(e)}">${barsHtml(lvl)}<div class="grow"><b>${effTier(e) >= 5 ? rainbow(name) : esc(name)}</b><span>${esc(sub)}</span></div><span class="tick">${on ? icon('check', 14) : ''}</span></button>`;
    return `<button class="ef-name back" data-back>${icon('left', 12)}<span>${esc(m.name)}</span></button>
      <div class="ef-rows">${row('', 'Auto', `Model default (${effortName(def)})`, !cur, 0)}${list.map((e) => row(e, effortName(e) + (e === def ? ' · default' : ''), EFFORT[e] ? EFFORT[e][1] : '', cur === e, EFFORT[e] ? EFFORT[e][2] : 2)).join('')}</div>`;
  };
  const draw = () => {
    box.innerHTML = box._list ? listView() : slider();
    box.classList.toggle('list', !!box._list);
    place();
    if (!box._list) wire();
  };
  // Moves the knob without rebuilding the slider, so a drag stays smooth.
  const show = (dir) => {
    const tr = $('.ef-track', box);
    if (!tr) return;
    const tier = effTier(list[i]);
    const was = +box.dataset.tier || 0;
    box.dataset.tier = tier;
    tr.style.setProperty('--p', `${pctOf(i)}%`);
    tr.classList.remove('auto');
    tr.setAttribute('aria-valuenow', i);
    tr.setAttribute('aria-valuetext', effortName(list[i]));
    $$('.ef-dot', tr).forEach((d, k) => d.classList.toggle('in', k <= i));
    const nm = $('.ef-name', box);
    nm.innerHTML = nameHtml(effortName(list[i]), tier);
    nm.dataset.dir = dir > 0 ? 'up' : 'down';
    $('.ef-sub', box).textContent = (EFFORT[list[i]] || ['', ''])[1];
    const k = $('.ef-knob', tr);
    k.classList.remove('bump');
    void k.offsetWidth;
    k.classList.add('bump');
    if (tier >= 5 && was < 5) efSparks(tr);
  };
  box._go = (k, save) => {
    const n = Math.max(0, Math.min(list.length - 1, k));
    const auto = !validEffort(a);
    if (n === i && !auto) return;
    const dir = n - i;
    i = n;
    show(dir);
    if (save) pick(list[i]);
  };
  box._step = (d) => box._go(i + d, true);
  function wire() {
    const tr = $('.ef-track', box);
    const rail = $('.ef-rail', box);
    const at = (x) => { const r = rail.getBoundingClientRect(); return Math.round(((x - r.left) / r.width) * (list.length - 1)); };
    tr.onpointerdown = (e) => {
      e.preventDefault();
      tr.setPointerCapture(e.pointerId);
      tr.classList.add('drag');
      tr.focus({ preventScroll: true });
      box._go(at(e.clientX));
      tr.onpointermove = (ev) => box._go(at(ev.clientX));
      tr.onpointerup = tr.onpointercancel = () => {
        tr.onpointermove = tr.onpointerup = tr.onpointercancel = null;
        tr.classList.remove('drag');
        pick(list[i]);
      };
    };
  }
  box.onclick = (e) => {
    if (e.target.closest('[data-list]')) { box._list = true; return draw(); }
    if (e.target.closest('[data-back]')) { box._list = false; return draw(); }
    const r = e.target.closest('[data-e]');
    if (r) { pick(r.dataset.e); efClose(); }
  };
  setTimeout(() => { document.addEventListener('mousedown', efAway, true); document.addEventListener('keydown', efKey, true); });
  draw();
  const tr = $('.ef-track', box);
  if (tr) tr.focus({ preventScroll: true });
}
