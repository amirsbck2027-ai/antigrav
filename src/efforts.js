// Models and the reasoning levels each CLI accepts for them.
// Taken from the CLIs themselves (December 2026):
//  - Claude Code: --effort low|medium|high|xhigh|max. A level a model does not offer is lowered to the nearest one.
//  - Codex: -c model_reasoning_effort=<level>. Each model lists its own levels in Codex's model catalog.
//    Codex keeps a fresh copy in <CODEX_HOME>/models_cache.json; we read that first and fall back to the list below.
//  - Copilot CLI: --reasoning-effort none|minimal|low|medium|high|xhigh|max, depending on the model.

const fs = require('fs');
const path = require('path');
const os = require('os');

const LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
const STD = ['low', 'medium', 'high', 'xhigh', 'max'];

const CLAUDE = [
  { id: 'fable', name: 'Fable', desc: 'Newest and most capable', efforts: STD },
  { id: 'opus', name: 'Opus', desc: 'Deep work, big refactors', efforts: STD },
  { id: 'sonnet', name: 'Sonnet', desc: 'Fast, strong everyday coding', efforts: STD },
  { id: 'haiku', name: 'Haiku', desc: 'Quickest, small tasks', efforts: [] },
];

// Codex's bundled catalog (visible models only).
const CODEX = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', desc: 'Most capable', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], def: 'low' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', desc: 'Fast, go-to for coding', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', desc: 'Previous generation, complex work', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-6-astra', name: 'GPT-6-Astra', desc: 'Previous generation', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', desc: 'Previous generation, everyday work', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', desc: 'Visual understanding, computer use', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-6-sol', name: 'GPT-6-Sol', desc: 'Legacy', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'medium' },
  { id: 'gpt-6-luna', name: 'GPT-6-Luna', desc: 'Fast and cheap, easy tasks', efforts: STD, def: 'medium' },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', desc: 'Legacy', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'low' },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6-Terra', desc: 'Legacy, agentic coding', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], def: 'medium' },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna', desc: 'Legacy, simple tasks', efforts: STD, def: 'medium' },
  { id: 'gpt-5.5', name: 'GPT-5.5', desc: 'Legacy coding model', efforts: ['low', 'medium', 'high', 'xhigh'], def: 'medium' },
];

const COPILOT = [
  { id: 'auto', name: 'Auto', desc: 'Copilot picks', efforts: [] },
  { id: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', desc: '', efforts: STD },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', desc: '', efforts: STD },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', desc: '', efforts: STD },
];

const clean = (list) => (Array.isArray(list) ? list.filter((x) => LEVELS.includes(x)) : []);

// Codex's own cached catalog for one account, if it has fetched one.
function codexCache(home) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    const list = Array.isArray(raw) ? raw : raw.models;
    if (!Array.isArray(list)) return null;
    const out = list
      .filter((m) => m && m.slug && m.visibility !== 'hide')
      .map((m) => ({
        id: String(m.slug),
        name: String(m.display_name || m.slug),
        desc: String(m.description || '').slice(0, 80),
        efforts: clean((m.supported_reasoning_levels || []).map((x) => (typeof x === 'string' ? x : x && x.effort))),
        def: m.default_reasoning_level || '',
      }));
    return out.length ? out : null;
  } catch {
    return null;
  }
}

// Models for one account: [{ id, name, desc, efforts, def }] plus the levels for "account default".
function catalog(agent, profileDir) {
  if (agent.provider === 'claude') return { models: CLAUDE, efforts: STD, live: false };
  if (agent.provider === 'copilot') return { models: COPILOT, efforts: STD, live: false };
  if (agent.provider === 'codex') {
    const home = agent.useDefaultLogin ? (process.env.CODEX_HOME || path.join(os.homedir(), '.codex')) : profileDir;
    const live = home && codexCache(home);
    return { models: live || CODEX, efforts: STD, live: !!live };
  }
  return { models: [], efforts: [], live: false };
}

const validEffort = (e) => LEVELS.includes(e);

module.exports = { catalog, validEffort, LEVELS, STD, CLAUDE, CODEX, COPILOT };
