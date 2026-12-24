mod geo;
mod live;
mod metro;
mod model;
mod raw;
mod source;

use axum::body::{Body, Bytes};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{routing::get, Router};
use futures_util::StreamExt;
use include_dir::{include_dir, Dir};
use live::Live;
use model::{Day, Failure, Res};
use serde::Serialize;
use std::collections::HashMap;
use std::convert::Infallible;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::OnceCell;
use tokio_stream::wrappers::BroadcastStream;

static WEB: Dir = include_dir!("$CARGO_MANIFEST_DIR/web");

struct Slot { until: Instant, cell: Arc<OnceCell<Bytes>> }
struct App { live: Arc<Live>, cache: Mutex<HashMap<String, Slot>> }
type Params = Query<HashMap<String, String>>;

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        let body = serde_json::json!({ "error": self.1 }).to_string();
        (StatusCode::from_u16(self.0).unwrap_or(StatusCode::BAD_GATEWAY), json_headers(), body).into_response()
    }
}

fn json_headers() -> [(header::HeaderName, &'static str); 2] {
    [(header::CONTENT_TYPE, "application/json; charset=utf-8"), (header::CACHE_CONTROL, "no-store")]
}

impl App {
    /// Short cache: several viewers, or a repeat within `ttl` seconds, cost one upstream request.
    async fn cached<T: Serialize, F: Future<Output = Res<T>>>(&self, key: String, ttl: u64, load: impl FnOnce() -> F) -> Res<Response> {
        let cell = {
            let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
            let t = Instant::now();
            if cache.len() > 500 {
                cache.retain(|_, s| s.until > t);
            }
            let slot = cache.entry(key).or_insert_with(|| Slot { until: t, cell: Arc::default() });
            if slot.until <= t {
                *slot = Slot { until: t + Duration::from_secs(ttl), cell: Arc::default() };
            }
            slot.cell.clone()
        };
        // A failure is not stored, so the next request tries again.
        let body = cell.get_or_try_init(|| async { load().await.map(|v| Bytes::from(serde_json::to_vec(&v).unwrap_or_default())) }).await?;
        Ok((json_headers(), body.clone()).into_response())
    }
}

fn need(q: &Params) -> Res<String> {
    q.get("id").filter(|id| !id.is_empty() && id.len() <= 1500).cloned().ok_or(Failure(400, "Hiányzó azonosító".into()))
}

async fn trip(State(app): State<Arc<App>>, q: Params) -> Res<Response> {
    let (id, day) = (need(&q)?, q.get("day").and_then(|d| Day::parse(d)).unwrap_or_else(|| Day::at(model::now())));
    app.cached(format!("trip {id} {day}"), 18, || async {
        let (t, ()) = tokio::join!(source::trip(&id, day), app.live.refresh_notices());
        let mut t = t?;
        app.live.apply(&id, &mut t.naming.replacement, &mut t.cancelled, &mut t.reason);
        Ok(t)
    }).await
}

async fn board(State(app): State<Arc<App>>, q: Params) -> Res<Response> {
    let id = need(&q)?;
    app.cached(format!("board {id}"), 25, || async {
        let (b, ()) = tokio::join!(source::board(&id), app.live.refresh_notices());
        let mut b = b?;
        for r in &mut b.rows {
            app.live.apply(&r.trip_id, &mut r.naming.replacement, &mut r.cancelled, &mut r.reason);
        }
        Ok(b)
    }).await
}

async fn plan(State(app): State<Arc<App>>, q: Params) -> Res<Response> {
    let point = |name: &str| {
        let (lat, lon) = q.get(name)?.split_once(',')?;
        let (lat, lon): (f64, f64) = (lat.parse().ok()?, lon.parse().ok()?);
        ((45.0..49.5).contains(&lat) && (15.5..23.5).contains(&lon)).then(|| [model::round5(lat), model::round5(lon)])
    };
    let outside = || Failure(400, "A hely Magyarországon kívül van".into());
    let (from, to) = (point("from").ok_or_else(outside)?, point("to").ok_or_else(outside)?);
    let at = q.get("at").and_then(|a| a.parse().ok()).unwrap_or(0);
    app.cached(format!("plan {from:?} {to:?} {at}"), 55, || async {
        let (p, ()) = tokio::join!(source::plan(from, to, at), app.live.refresh_notices());
        let mut p = p?;
        for r in p.items.iter_mut().chain(&mut p.underway).flat_map(|j| &mut j.legs).filter_map(|l| l.ride.as_mut()) {
            app.live.apply(&r.trip_id, &mut r.naming.replacement, &mut r.cancelled, &mut r.reason);
        }
        Ok(p)
    }).await
}

async fn search(State(app): State<Arc<App>>, q: Params) -> Res<Response> {
    let text: String = q.get("q").map(|t| t.trim().chars().take(80).collect()).unwrap_or_default();
    if text.chars().count() < 2 {
        return Ok((json_headers(), "[]").into_response());
    }
    app.cached(format!("search {}", text.to_lowercase()), 600, || source::search(&text)).await
}

async fn alerts(State(app): State<Arc<App>>) -> Res<Response> {
    app.live.refresh_notices().await;
    let list = app.live.notices();
    Ok((json_headers(), serde_json::to_vec(&*list).unwrap_or_default()).into_response())
}

async fn track(State(app): State<Arc<App>>, q: Params) -> Res<Response> {
    Ok((json_headers(), serde_json::to_vec(&app.live.trail(&need(&q)?)).unwrap_or_default()).into_response())
}

async fn stream(State(app): State<Arc<App>>) -> Response {
    let (first, rx) = app.live.subscribe();
    let ping = tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(20))).map(|_| Ok(live::Event::from(": ping\n\n")));
    // A page that falls too far behind is cut off; it reconnects and gets a fresh snapshot.
    let updates = futures_util::stream::select(BroadcastStream::new(rx).map(|r| r.map_err(|_| ())), ping).take_while(|r| std::future::ready(r.is_ok()));
    let body = tokio_stream::once(first).chain(updates.filter_map(|r| std::future::ready(r.ok()))).map(|e| Ok::<_, Infallible>(Bytes::copy_from_slice(e.as_bytes())));
    ([(header::CONTENT_TYPE, "text/event-stream"), (header::CACHE_CONTROL, "no-cache"), (header::HeaderName::from_static("x-accel-buffering"), "no")], Body::from_stream(body)).into_response()
}

async fn file(headers: HeaderMap, path: Option<Path<String>>) -> Response {
    // The front page is at the root, the app itself at /app.
    let path = path.map_or("nyito.html".into(), |p| if p.0 == "app" { "index.html".into() } else { p.0 });
    let Some(f) = WEB.get_file(&path) else { return Failure(404, "Nincs ilyen oldal".into()).into_response() };
    let kind = match path.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        _ => "text/plain; charset=utf-8",
    };
    static STAMP: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        use std::hash::{DefaultHasher, Hash, Hasher};
        fn feed(d: &Dir, h: &mut DefaultHasher) {
            d.files().for_each(|f| f.contents().hash(h));
            d.dirs().for_each(|d| feed(d, h));
        }
        let mut h = DefaultHasher::new();
        feed(&WEB, &mut h);
        format!("W/\"{:x}\"", h.finish())
    });
    let tags = [(header::ETAG, STAMP.as_str()), (header::CACHE_CONTROL, "no-cache"), (header::CONTENT_TYPE, kind)];
    if headers.get(header::IF_NONE_MATCH).is_some_and(|t| t.as_bytes() == STAMP.as_bytes()) {
        return (StatusCode::NOT_MODIFIED, tags).into_response();
    }
    (tags, f.contents()).into_response()
}

/// The value of `NAME=value` in the text of a .env file.
fn env_line(file: &str, name: &str) -> Option<String> {
    let line = file.lines().find_map(|l| l.trim().strip_prefix(name)?.trim_start().strip_prefix('='))?;
    Some(line.trim().trim_matches(['"', '\'']).to_owned())
}

#[tokio::main]
async fn main() {
    // Settings come from the environment, or from an optional .env file in the current folder.
    let dotenv = std::fs::read_to_string(".env").unwrap_or_default();
    let text = |name: &str| std::env::var(name).ok().or_else(|| env_line(&dotenv, name));
    let setting = |name: &str, fallback: u64| text(name).and_then(|v| v.parse().ok()).unwrap_or(fallback);
    let live = Live::new(setting("POLL_SECONDS", 20).max(10));
    tokio::spawn(live.clone().run());
    let app = Arc::new(App { live, cache: Mutex::default() });
    let router = Router::new()
        .route("/api/stream", get(stream)).route("/api/trip", get(trip)).route("/api/board", get(board)).route("/api/plan", get(plan))
        .route("/api/search", get(search)).route("/api/alerts", get(alerts)).route("/api/track", get(track))
        .route("/api/vehicles.json", get(|State(app): State<Arc<App>>| async move { (json_headers(), app.live.json()) }))
        .route("/api/vehicles.csv", get(|State(app): State<Arc<App>>| async move {
            ([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"transtrack.csv\"")], app.live.csv())
        }))
        .route("/", get(file)).route("/{*path}", get(file))
        .layer(tower_http::compression::CompressionLayer::new())
        .with_state(app);
    let (host, port) = (text("HOST").unwrap_or_else(|| "127.0.0.1".into()), setting("PORT", 3000));
    let listener = match tokio::net::TcpListener::bind(format!("{host}:{port}")).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("A {port}-as port nem nyitható meg ({e}). Próbáld másikkal: PORT=3010 transtrack");
            std::process::exit(1);
        }
    };
    println!("TransTrack fut: http://localhost:{port}");
    if let Err(e) = axum::serve(listener, router).await {
        eprintln!("{e}");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn settings_file() {
        let file = "# PORT=1\nPORTS=2\n HOST = \"0.0.0.0\"\nPORT=3005\n";
        assert_eq!(super::env_line(file, "PORT").as_deref(), Some("3005"));
        assert_eq!(super::env_line(file, "HOST").as_deref(), Some("0.0.0.0"));
        assert_eq!(super::env_line(file, "POLL_SECONDS"), None);
    }
}
