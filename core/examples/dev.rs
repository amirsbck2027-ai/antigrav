//! Dev harness: serves app/ over http with the real core behind /call and /events,
//! so the window can be tried in any browser. `cargo run -p drift-core --example dev`
use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::{get, post};
use axum::Json;
use drift_core::api::App;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::broadcast;

#[tokio::main]
async fn main() {
    let (tx, _) = broadcast::channel::<(String, Value)>(1024);
    let t2 = tx.clone();
    let app = App::new("1.0.0-dev", Arc::new(move |ch: &str, v: Value| {
        let _ = t2.send((ch.to_string(), v));
    }));
    app.start();
    let root = std::env::var("DRIFT_APP_DIR").unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../app").into());
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(5577);
    let r = axum::Router::new()
        .route("/call", post(|State((a, _)): State<(Arc<App>, broadcast::Sender<(String, Value)>)>, Json(b): Json<Value>| async move {
            Json(a.call(b["name"].as_str().unwrap_or(""), b["arg"].clone()).await)
        }))
        .route("/events", get(|State((_, tx)): State<(Arc<App>, broadcast::Sender<(String, Value)>)>| async move {
            let rx = tx.subscribe();
            let s = async_stream(move || rx);
            Sse::new(s).keep_alive(KeepAlive::default())
        }))
        .fallback_service(tower_http_like(root))
        .with_state((app, tx));
    let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    println!("Drift dev on http://127.0.0.1:{port}");
    axum::serve(l, r).await.unwrap();
}

fn async_stream(mk: impl FnOnce() -> broadcast::Receiver<(String, Value)>) -> impl futures_util::Stream<Item = Result<Event, std::convert::Infallible>> {
    futures_util::stream::unfold(mk(), |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok((ch, v)) => return Some((Ok(Event::default().event(ch).data(v.to_string())), rx)),
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => return None,
            }
        }
    })
}

/// Minimal static file service for app/.
fn tower_http_like(root: String) -> axum::routing::MethodRouter {
    get(move |uri: axum::http::Uri| {
        let root = root.clone();
        async move {
            let mut p = uri.path().trim_start_matches('/').to_string();
            if p.is_empty() { p = "index.html".into(); }
            if p.contains("..") { return (axum::http::StatusCode::NOT_FOUND, [("content-type", "text/plain")], Vec::new()); }
            let f = std::path::Path::new(&root).join(&p);
            let kind = match f.extension().and_then(|e| e.to_str()).unwrap_or("") {
                "html" => "text/html; charset=utf-8", "js" => "text/javascript; charset=utf-8", "css" => "text/css; charset=utf-8",
                "svg" => "image/svg+xml", "png" => "image/png", "json" => "application/json", "woff2" => "font/woff2", _ => "application/octet-stream",
            };
            match std::fs::read(&f) {
                Ok(b) => (axum::http::StatusCode::OK, [("content-type", kind)], b),
                Err(_) => (axum::http::StatusCode::NOT_FOUND, [("content-type", "text/plain")], Vec::new()),
            }
        }
    })
}
