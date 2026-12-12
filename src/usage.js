// Counts tokens per agent from what each CLI reports at the end of a turn.
// Plans reset on rolling windows, so we show the last 5 hours and the last 7 days.
// Local counts are a fallback. The real plan limits (planlimits.js) are stored in `plans`.

const { readJson, writeJson } = require('./store');

const H5 = 5 * 3600e3;
const D7 = 7 * 24 * 3600e3;

class Usage {
  constructor(file) {
    this.file = file;
    this.data = readJson(file, { runs: {}, limits: {} });
    this.data.runs = this.data.runs || {};
    this.data.limits = this.data.limits || {};
    this.data.plans = this.data.plans || {};
  }

  // Real plan usage read from the provider. Keeps the last good windows if a read fails.
  setPlan(agentId, plan) {
    if (!plan) return;
    const prev = this.data.plans[agentId];
    if (plan.error && prev && prev.windows && prev.windows.length) {
      this.data.plans[agentId] = { ...prev, error: plan.error, stale: true, checkedAt: plan.at };
    } else this.data.plans[agentId] = { ...plan, stale: false, checkedAt: plan.at };
    this.save();
  }

  // Worst window: the one closest to its limit.
  planPeak(agentId) {
    const p = this.data.plans[agentId];
    if (!p || !p.windows || !p.windows.length) return null;
    return p.windows.reduce((a, w) => (w.used > a.used ? w : a));
  }

  save() {
    const cut = Date.now() - 8 * 24 * 3600e3;
    for (const k of Object.keys(this.data.runs)) this.data.runs[k] = this.data.runs[k].filter((r) => r.t > cut);
    writeJson(this.file, this.data);
  }

  record(agentId, { input = 0, output = 0, cost = 0 }) {
    (this.data.runs[agentId] = this.data.runs[agentId] || []).push({ t: Date.now(), in: input, out: output, cost });
    this.save();
  }

  // Latest limit signal from the CLI (Claude sends these) or from an error message.
  setLimit(agentId, info) {
    this.data.limits[agentId] = { ...info, at: Date.now() };
    this.save();
  }

  clearLimit(agentId) {
    delete this.data.limits[agentId];
    this.save();
  }

  summary(agent) {
    const runs = this.data.runs[agent.id] || [];
    const now = Date.now();
    const sum = (win) => runs.filter((r) => now - r.t < win).reduce(
      (a, r) => ({ tokens: a.tokens + r.in + r.out, cost: a.cost + (r.cost || 0), runs: a.runs + 1 }),
      { tokens: 0, cost: 0, runs: 0 },
    );
    const h5 = sum(H5);
    const d7 = sum(D7);
    const lim = agent.limits || {};
    const pct = (v, max) => (max > 0 ? Math.min(100, Math.round((v / max) * 100)) : null);
    const oldest5h = runs.find((r) => now - r.t < H5);
    return {
      h5: { ...h5, max: lim.tokens5h || 0, pct: pct(h5.tokens, lim.tokens5h) },
      d7: { ...d7, max: lim.tokensWeek || 0, pct: pct(d7.tokens, lim.tokensWeek) },
      windowResetsAt: oldest5h ? oldest5h.t + H5 : null,
      limit: this.data.limits[agent.id] || null,
      plan: this.data.plans[agent.id] || null,
    };
  }
}

module.exports = { Usage };
