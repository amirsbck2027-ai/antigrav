/* global S, $, $$, esc, icon, call, fail, toast, hive, seg, segInd, wireSeg, setTitle, ago, md, askBox, confirmBox, BrainGraph, IS_MAC, go */
// Brain: the shared notes every account reads. A graph of notes and links, a note reader
// and editor, and the task list. The folder doubles as an Obsidian vault.

const B = { tab: 'graph', note: null, edit: false, ctl: null, q: '', g: null };

async function renderBrain() {
  setTitle('<b>Brain</b>', `<button class="icon-btn" id="bNew" title="New note">${icon('plus', 17)}</button><button class="icon-btn" id="bOpen" title="Open folder">${icon('folder', 17)}</button>`);
  $('#bNew').onclick = newNote;
  const [sum, g] = await Promise.all([call('brain:summary'), call('brain:graph')]).catch((e) => { fail(e); return [null, null]; });
  if (S.view !== 'brain' || !sum) return;
  B.g = g;
  $('#bOpen').onclick = () => hive.openPath(sum.dir);
  const main = $('#main');
  main.innerHTML = `<div class="page brain-page"><div class="brain-top">${seg([['graph', 'Graph', 'layers'], ['notes', 'Notes', 'file'], ['tasks', 'Tasks', 'check']], B.tab, 'tabs')}
      <span class="grow"></span><span class="faint hide-sm" title="${esc(sum.dir)}">${g.nodes.filter((n) => n.type === 'note').length} notes · ${g.links.length} links</span></div>
    <div id="bBody" class="brain-body"></div></div>`;
  wireSeg($('.brain-top'), (v) => { B.tab = v; drawBrain(sum); });
  requestAnimationFrame(() => segInd($('.brain-top')));
  drawBrain(sum);
}
function brainChanged() {
  if (B.edit) return; // keep the user's typing
  renderBrain();
}
function drawBrain(sum) {
  if (B.ctl && B.tab !== 'graph') { B.ctl.destroy(); B.ctl = null; }
  if (B.tab === 'graph') return drawGraph();
  if (B.tab === 'notes') return drawNotes();
  return drawTasks(sum);
}

// ---------- graph ----------
function graphData(g) {
  const nodes = g.nodes.filter((n) => !(n.folder || '').startsWith('activity'));
  const ids = new Set(nodes.map((n) => n.id));
  const links = g.links.filter((l) => ids.has(l.source) && ids.has(l.target));
  for (const a of S.agents) {
    const notes = (g.mentions || []).filter((m) => m.agent === a.name && ids.has(m.note));
    if (!notes.length) continue;
    const id = `agent:${a.id}`;
    nodes.push({ id, name: a.name, type: 'agent', color: a.color || '#8ab4f8' });
    for (const m of notes) links.push({ source: id, target: m.note, kind: 'wrote' });
  }
  return { nodes, links };
}
function drawGraph() {
  const body = $('#bBody');
  body.innerHTML = `<div class="brain"><div class="brain-graph" id="bGraph"><canvas id="bCv"></canvas>
      <div class="g-tools"><div class="search-in sm">${icon('search', 14)}<input id="gQ" placeholder="Find a note" value="${esc(B.q)}"></div></div>
      <div class="g-zoom"><button class="icon-btn sm" data-gz="in">${icon('plus', 14)}</button><button class="icon-btn sm" data-gz="out">${icon('minus', 14)}</button><button class="icon-btn sm" data-gz="fit" title="Fit">${icon('square', 13)}</button></div></div>
    <div class="brain-side" id="bSide"><div class="card"><div class="card-head"><h3>How the brain works</h3><p>Every account reads <b>project.md</b> and the newest notes before it answers, and writes back what it learned. Link notes with <code>[[name]]</code>.</p></div></div></div></div>`;
  if (B.ctl) B.ctl.destroy();
  B.ctl = BrainGraph.mount($('#bCv'), graphData(B.g), {
    onSelect: (n) => sideFor(n),
    onOpen: (n) => { if (n.type !== 'agent') openNote(n.type === 'ghost' ? n.name : n.id); },
  });
  if (B.q) B.ctl.setFilter(B.q);
  $('#gQ').oninput = (e) => { B.q = e.target.value; B.ctl.setFilter(B.q); };
  $('#bGraph').addEventListener('click', (e) => {
    const z = e.target.closest('[data-gz]');
    if (z) { if (z.dataset.gz === 'fit') B.ctl.fit(); else B.ctl.zoom(z.dataset.gz === 'in' ? 1.25 : 0.8); }
  });
  $('#bSide').onclick = (e) => {
    const o = e.target.closest('[data-open]');
    if (o) openNote(o.dataset.open);
    const s = e.target.closest('[data-sel]');
    if (s) { const n = B.ctl.select(s.dataset.sel); if (n) sideFor(n); }
  };
}
async function sideFor(n) {
  const side = $('#bSide');
  if (!side || !n) return;
  const g = B.g;
  const name = (id) => (g.nodes.find((x) => x.id === id) || { name: id }).name;
  const link = (id) => `<button class="chip" data-sel="${esc(id)}">${icon('file', 12)}${esc(name(id))}</button>`;
  if (n.type === 'agent') {
    const notes = (g.mentions || []).filter((m) => `agent:${(S.agents.find((a) => a.name === m.agent) || {}).id}` === n.id).map((m) => m.note);
    side.innerHTML = `<div class="card"><div class="card-head"><h3>${esc(n.name)}</h3><p>Wrote in ${notes.length} notes.</p></div><div class="chips" style="padding:0 16px 16px">${notes.map(link).join('')}</div></div>`;
    return;
  }
  if (n.type === 'ghost') {
    side.innerHTML = `<div class="card"><div class="card-head"><h3>${esc(n.name)}</h3><p>Linked, but not written yet.</p></div><div style="padding:0 16px 16px"><button class="btn sm primary" data-open="${esc(n.name)}">${icon('plus', 13)}Create note</button></div></div>`;
    return;
  }
  const f = await call('brain:read', n.id).catch(() => ({ text: '' }));
  const back = g.links.filter((l) => l.target === n.id).map((l) => l.source);
  const out = g.links.filter((l) => l.source === n.id).map((l) => l.target);
  side.innerHTML = `<div class="card"><div class="card-head row"><div><h3>${esc(n.name)}</h3><p>${esc(n.folder || 'brain')}${n.mtime ? ` · ${ago(n.mtime)}` : ''}</p></div><button class="btn sm" data-open="${esc(n.id)}">Open</button></div>
    <div class="md note-view" style="max-height:300px;min-height:0">${md(f.text.slice(0, 2400)) || '<p class="faint">Empty.</p>'}</div></div>
    ${back.length ? `<div class="card"><div class="card-head"><h3>Linked from</h3></div><div class="chips" style="padding:0 16px 16px">${back.map(link).join('')}</div></div>` : ''}
    ${out.length ? `<div class="card"><div class="card-head"><h3>Links to</h3></div><div class="chips" style="padding:0 16px 16px">${out.map(link).join('')}</div></div>` : ''}`;
}

// ---------- notes ----------
async function drawNotes() {
  const body = $('#bBody');
  const list = await call('brain:list').catch(() => []);
  if (!B.note || !list.some((f) => f.path === B.note)) B.note = (list.find((f) => f.path === 'project.md') || list[0] || {}).path;
  const f = B.note ? await call('brain:read', B.note).catch(() => ({ text: '' })) : { text: '' };
  if (S.view !== 'brain' || B.tab !== 'notes') return;
  const groups = {};
  for (const x of list) (groups[x.folder || ''] = groups[x.folder || ''] || []).push(x);
  const order = Object.keys(groups).sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  const cur = list.find((x) => x.path === B.note) || {};
  body.innerHTML = `<div class="notes">
    <aside class="n-list card"><div class="search-in sm" style="margin:10px">${icon('search', 14)}<input id="nQ" placeholder="Filter notes"></div>
      <div class="n-files">${order.map((k) => `<div class="n-group"><div class="t-group">${esc(k || 'Brain')}</div>${groups[k].sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<button class="t-item ${x.path === B.note ? 'on' : ''}" data-nf="${esc(x.path)}">${icon('file', 14)}<span class="t-name">${esc(x.name)}</span></button>`).join('')}</div>`).join('') || '<div class="t-empty">No notes yet.</div>'}</div></aside>
    <section class="n-main card">
      <div class="card-head row"><div style="min-width:0"><h3>${esc(cur.name || 'No note')}</h3><p>${esc(B.note || '')}${B.note === 'project.md' ? ' · read before every reply' : ''}</p></div>
        <span class="grow"></span>${B.note ? `<div id="nSeg">${seg([['read', 'Read'], ['edit', 'Edit']], B.edit ? 'edit' : 'read', 'sm')}</div>${B.edit ? `<button class="btn sm primary" id="nSave">Save</button>` : ''}` : ''}</div>
      ${B.edit ? '<textarea class="editor" id="nText" spellcheck="false"></textarea>' : `<div class="md note-view" id="nView">${md(f.text) || '<p class="faint">Empty note.</p>'}</div>`}
    </section></div>`;
  if (B.edit) { const t = $('#nText'); t.value = f.text; t.focus(); }
  const sg = $('#nSeg');
  if (sg) { requestAnimationFrame(() => segInd(sg)); wireSeg(sg, (v) => { B.edit = v === 'edit'; drawNotes(); }); }
  const save = async () => { await call('brain:write', { name: B.note, text: $('#nText').value }).then(() => toast('Saved. Accounts see it on their next reply.')).catch(fail); };
  if ($('#nSave')) { $('#nSave').onclick = async () => { await save(); B.edit = false; drawNotes(); }; $('#nText').onkeydown = (e) => { if ((IS_MAC ? e.metaKey : e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } }; }
  $('#nQ').oninput = (e) => {
    const q = e.target.value.toLowerCase();
    $$('[data-nf]').forEach((b) => { b.style.display = b.textContent.toLowerCase().includes(q) ? '' : 'none'; });
  };
  body.onclick = (e) => {
    const nf = e.target.closest('[data-nf]');
    if (nf) { B.note = nf.dataset.nf; B.edit = false; return drawNotes(); }
    const w = e.target.closest('[data-wiki]');
    if (w) openNote(w.dataset.wiki);
  };
}
async function openNote(ref) {
  const list = await call('brain:list').catch(() => []);
  const k = String(ref).toLowerCase().replace(/\.md$/, '');
  const hit = list.find((f) => f.path.toLowerCase() === `${k}.md` || f.path.toLowerCase() === k) || list.find((f) => f.name.toLowerCase() === k.split('/').pop());
  if (hit) { B.note = hit.path; B.edit = false; }
  else {
    if (!(await confirmBox(`"${ref}" does not exist yet`, 'Create it as a new note?', 'Create'))) return;
    const r = await call('brain:newNote', String(ref).split('/').pop()).catch(fail);
    if (!r) return;
    B.note = r.name; B.edit = true;
  }
  B.tab = 'notes';
  if (S.view !== 'brain') go('brain'); else renderBrain();
}
async function newNote() {
  const t = await askBox('New note', 'Name', '', 'Create');
  if (!t) return;
  const r = await call('brain:newNote', t).catch(fail);
  if (!r) return;
  B.note = r.name; B.edit = true; B.tab = 'notes';
  if (S.view !== 'brain') go('brain'); else renderBrain();
}

// ---------- tasks ----------
function drawTasks(sum) {
  const body = $('#bBody');
  const tasks = sum.tasks || [];
  const open = tasks.filter((l) => l.startsWith('- [ ]'));
  const done = tasks.filter((l) => l.startsWith('- [x]'));
  const item = (l) => {
    const isDone = l.startsWith('- [x]');
    const txt = l.replace(/^- \[[ x]\]\s*/, '');
    const id = (/^(T\d+)\b/.exec(txt) || [])[1] || '';
    return `<div class="task ${isDone ? 'done' : ''}"><button class="tk-st" data-tog="${esc(id)}" ${isDone || !id ? 'disabled' : ''}>${isDone ? icon('check', 11) : ''}</button><div class="tk-t"><span>${esc(txt.replace(/^T\d+\s+/, '').replace(/\s*_\(.*?\)_/g, ''))}</span><small>${esc(((/_\(by ([^,)]+)/.exec(txt)) || [])[1] || '')}</small></div></div>`;
  };
  body.innerHTML = `<div class="page-narrow">
    <div class="card"><div class="add-task"><input class="input" id="tNew" placeholder="Add a task the accounts should know about"><button class="btn primary" id="tAdd">${icon('plus', 14)}Add</button></div>
      <div class="tasks">${open.map(item).join('') || '<div class="faint" style="padding:8px 10px">Nothing open.</div>'}</div></div>
    ${done.length ? `<div class="card" style="margin-top:14px"><div class="card-head"><h3>Done</h3></div><div class="tasks">${done.slice(-20).reverse().map(item).join('')}</div></div>` : ''}
    ${(sum.decisions || []).length ? `<div class="card" style="margin-top:14px"><div class="card-head"><h3>Recent decisions</h3></div><div class="md" style="padding:0 16px 14px">${md(sum.decisions.slice(-8).join('\n'))}</div></div>` : ''}</div>`;
  const add = () => { const v = $('#tNew').value.trim(); if (v) call('brain:addTask', v).then(() => renderBrain()).catch(fail); };
  $('#tAdd').onclick = add;
  $('#tNew').onkeydown = (e) => { if (e.key === 'Enter') add(); };
  body.onclick = (e) => { const t = e.target.closest('[data-tog]'); if (t && t.dataset.tog) call('brain:toggleTask', t.dataset.tog).then(() => renderBrain()).catch(fail); };
}
