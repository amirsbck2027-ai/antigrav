//! Token and session stats for the Overview tab.
use crate::model::Thread;
use crate::providers;
use crate::util::{day_key, now_ms};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};

const DAY: i64 = 86_400_000;

#[derive(Default)]
struct Model {
    name: String,
    provider: String,
    input: i64,
    output: i64,
    cached: i64,
}

pub fn stats(threads: &[Thread], range: &str, project: &str, accounts: usize) -> Value {
    let now = now_ms();
    let span = match range { "7d" => 7, "30d" => 30, _ => 0 };
    let from = if span > 0 { now - span * DAY } else { 0 };
    let projects: BTreeSet<&str> = threads.iter().map(|t| t.workspace.as_str()).filter(|w| !w.is_empty()).collect();
    let (mut sessions, mut messages, mut input, mut output, mut cached) = (0i64, 0i64, 0i64, 0i64, 0i64);
    let mut days = BTreeSet::new();
    let mut by_model: HashMap<String, Model> = HashMap::new();
    let mut by_day: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut heat: HashMap<String, i64> = HashMap::new();
    let mut first = now;
    for t in threads.iter().filter(|t| project.is_empty() || t.workspace == project) {
        let mut hit = false;
        for m in &t.messages {
            if m.role != "user" && m.role != "assistant" {
                continue;
            }
            let day = day_key(m.t);
            let n = |k: &str| m.usage[k].as_i64().unwrap_or(0);
            let (i, o, c) = (n("input"), n("output"), n("cached"));
            let tok = i + o;
            if m.role == "assistant" && tok > 0 {
                *heat.entry(day.clone()).or_default() += tok;
            }
            if m.t < from {
                continue;
            }
            hit = true;
            messages += 1;
            days.insert(day.clone());
            first = first.min(m.t);
            if m.role != "assistant" || tok == 0 {
                continue;
            }
            let prov = m.provider.clone().unwrap_or_default();
            let name = m.model.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| providers::info(&prov).label.to_string());
            let x = by_model.entry(name.clone()).or_insert_with(|| Model { name: name.clone(), provider: prov, ..Default::default() });
            x.input += i;
            x.output += o;
            x.cached += c;
            input += i;
            output += o;
            cached += c;
            let d = by_day.entry(day).or_default();
            let cur = d.get(&name).and_then(Value::as_i64).unwrap_or(0);
            d.insert(name, json!(cur + tok));
        }
        if hit {
            sessions += 1;
        }
    }
    let tokens = input + output;
    let mut models: Vec<Model> = by_model.into_values().collect();
    models.sort_by_key(|m| -(m.input + m.output));
    let models: Vec<Value> = models.iter().map(|x| json!({
        "name": x.name, "provider": x.provider, "input": x.input, "output": x.output, "cached": x.cached,
        "share": if tokens > 0 { (x.input + x.output) as f64 / tokens as f64 } else { 0.0 },
        "cacheRate": if x.input > 0 { x.cached as f64 / x.input as f64 } else { 0.0 },
    })).collect();
    let n_days = if span > 0 { span } else { ((now - first) / DAY + 2).clamp(7, 90) };
    let series: Vec<Value> = (0..n_days).rev().map(|i| {
        let d = day_key(now - i * DAY);
        json!({ "by": by_day.get(&d).cloned().unwrap_or_default(), "day": d })
    }).collect();
    // 24 weeks of heat, starting on a Sunday.
    use chrono::{Datelike, Local, TimeZone};
    let today = Local::now().date_naive();
    let start = today - chrono::Duration::days(today.weekday().num_days_from_sunday() as i64 + 7 * 23);
    let start_ms = Local.from_local_datetime(&start.and_hms_opt(12, 0, 0).unwrap()).single().map(|d| d.timestamp_millis()).unwrap_or(now - 168 * DAY);
    let mut heat_days = vec![];
    let mut t = start_ms;
    while day_key(t) <= day_key(now) && heat_days.len() < 200 {
        let d = day_key(t);
        heat_days.push(json!({ "tok": heat.get(&d).copied().unwrap_or(0), "day": d }));
        t += DAY;
    }
    json!({
        "sessions": sessions, "messages": messages, "tokens": tokens, "input": input, "output": output, "cached": cached,
        "cacheRate": if input > 0 { json!(cached as f64 / input as f64) } else { Value::Null },
        "activeDays": days.len(), "favorite": models.first().map(|m| m["name"].clone()).unwrap_or(json!("")),
        "models": models, "series": series, "heat": heat_days, "projects": projects, "accounts": accounts,
    })
}
