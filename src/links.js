// Links worth lifting out of terminal output and replies into the chat.
'use strict';

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// The Expo Go address a dev server prints, like exp://192.168.1.5:8081 or exp://u.abc.exp.direct.
// Only plain host, port and path characters, so the link is safe to put in a page.
function findExpo(text) {
  const s = String(text || '').replace(ANSI, '');
  const all = s.match(/\bexps?:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?(?:\/[A-Za-z0-9._~%\/-]*)?/g);
  if (!all) return '';
  const u = all[all.length - 1].replace(/[.,]+$/, '');
  return u.length <= 300 ? u : '';
}

// A rough finish time for a team run: average time of the finished tasks, spread over the accounts
// still working. Null until at least one task has finished, since before that there is no basis.
function teamEta(tasks, now = Date.now()) {
  const list = Array.isArray(tasks) ? tasks : [];
  const done = list.filter((t) => t.startedAt && t.endedAt && ['done', 'error'].includes(t.status));
  if (!done.length) return null;
  const avg = done.reduce((n, t) => n + (t.endedAt - t.startedAt), 0) / done.length;
  const open = list.filter((t) => t.status === 'pending' || t.status === 'running');
  if (!open.length) return null;
  let work = 0;
  for (const t of open) work += t.status === 'running' && t.startedAt ? Math.max(avg - (now - t.startedAt), avg * 0.15) : avg;
  const lanes = Math.max(1, new Set(open.map((t) => t.agentId)).size);
  return Math.round(now + work / lanes);
}

module.exports = { findExpo, teamEta };
