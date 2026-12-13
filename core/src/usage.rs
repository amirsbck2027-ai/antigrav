//! Token counts per account from what each CLI reports, plus the real plan limits read from the providers.
use crate::config::Agent;
use crate::planlimits::pool_for_model;
use crate::util::{now_ms, read_json, write_json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;

const H5: i64 = 5 * 3600 * 1000;
const D7: i64 = 7 * 24 * 3600 * 1000;

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Run {
    pub t: i64,
    #[serde(rename = "in")]
    pub input: i64,
    pub out: i64,
    #[serde(default)]
    pub cost: f64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct UsageData {
    pub runs: HashMap<String, Vec<Run>>,
    pub limits: Map<String, Value>,
    pub plans: Map<String, Value>,
}

pub struct Usage {
    file: PathBuf,
    pub data: UsageData,
}

impl Usage {
    pub fn new(file: PathBuf) -> Usage {
        let data = read_json(&file).unwrap_or_default();
        Usage { file, data }
    }

    pub fn save(&mut self) {
        let cut = now_ms() - 8 * 24 * 3600 * 1000;
        for v in self.data.runs.values_mut() {
            v.retain(|r| r.t > cut);
        }
        let _ = write_json(&self.file, &self.data);
    }

    /// Real plan usage. Keeps the last good windows if a read fails.
    pub fn set_plan(&mut self, id: &str, mut plan: Value) {
        let at = plan["at"].as_i64().unwrap_or_else(now_ms);
        let prev = self.data.plans.get(id).cloned();
        let has_prev = prev.as_ref().and_then(|p| p["windows"].as_array()).is_some_and(|w| !w.is_empty());
        if plan.get("error").is_some_and(|e| e.is_string()) && has_prev {
            let mut p = prev.unwrap();
            p["error"] = plan["error"].clone();
            p["stale"] = json!(true);
            p["checkedAt"] = json!(at);
            self.data.plans.insert(id.into(), p);
        } else {
            plan["stale"] = json!(false);
            plan["checkedAt"] = json!(at);
            self.data.plans.insert(id.into(), plan);
        }
        self.save();
    }

    /// The window closest to its limit. Antigravity: only the pool of the model in use counts.
    pub fn plan_peak(&self, id: &str, model: &str) -> Option<Value> {
        let p = self.data.plans.get(id)?;
        let list = p["windows"].as_array()?;
        if list.is_empty() {
            return None;
        }
        let mut pick: Vec<&Value> = list.iter().collect();
        if pick.iter().any(|w| w["pool"].as_str().is_some_and(|s| !s.is_empty())) {
            let pool = pool_for_model(model);
            let mine: Vec<&Value> = pick.iter().copied().filter(|w| w["pool"].as_str().map(|s| s.is_empty() || s == pool).unwrap_or(true)).collect();
            if !mine.is_empty() {
                pick = mine;
            }
        }
        pick.into_iter().max_by(|a, b| a["used"].as_f64().unwrap_or(0.0).total_cmp(&b["used"].as_f64().unwrap_or(0.0))).cloned()
    }

    pub fn record(&mut self, id: &str, input: i64, out: i64, cost: f64) {
        self.data.runs.entry(id.into()).or_default().push(Run { t: now_ms(), input, out, cost });
        self.save();
    }

    pub fn set_limit(&mut self, id: &str, mut info: Value) {
        if !info.is_object() {
            info = json!({});
        }
        info["at"] = json!(now_ms());
        self.data.limits.insert(id.into(), info);
        self.save();
    }

    pub fn clear_limit(&mut self, id: &str) {
        self.data.limits.remove(id);
        self.save();
    }

    pub fn summary(&self, a: &Agent) -> Value {
        let runs = self.data.runs.get(&a.id).cloned().unwrap_or_default();
        let now = now_ms();
        let sum = |win: i64| {
            let (mut tok, mut cost, mut n) = (0i64, 0f64, 0i64);
            for r in runs.iter().filter(|r| now - r.t < win) {
                tok += r.input + r.out;
                cost += r.cost;
                n += 1;
            }
            (tok, cost, n)
        };
        let (t5, c5, n5) = sum(H5);
        let (t7, c7, n7) = sum(D7);
        let pct = |v: i64, max: f64| if max > 0.0 { Value::from(((v as f64 / max) * 100.0).round().min(100.0)) } else { Value::Null };
        let oldest = runs.iter().find(|r| now - r.t < H5).map(|r| r.t + H5);
        json!({
            "h5": { "tokens": t5, "cost": c5, "runs": n5, "max": a.limits.tokens5h, "pct": pct(t5, a.limits.tokens5h) },
            "d7": { "tokens": t7, "cost": c7, "runs": n7, "max": a.limits.tokens_week, "pct": pct(t7, a.limits.tokens_week) },
            "windowResetsAt": oldest,
            "limit": self.data.limits.get(&a.id).cloned().unwrap_or(Value::Null),
            "plan": self.data.plans.get(&a.id).cloned().unwrap_or(Value::Null),
        })
    }
}
