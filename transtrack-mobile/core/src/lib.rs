//! TransTrack inside a phone app. The apps ask this library for everything the map page needs, pages and data
//! alike, by path: no server, no open port. The Swift and Kotlin sides only pass bytes along.
mod geo;
mod live;
mod metro;
mod model;
mod raw;
mod source;
mod store;

use include_dir::{include_dir, Dir};
use live::{Event, Live};
use model::{Day, Failure, Res};
use serde::Serialize;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, OnceCell};

static WEB: Dir = include_dir!("$CARGO_MANIFEST_DIR/../web");
const JSON: &str = "application/json; charset=utf-8";

pub struct Reply { pub status: u16, pub kind: &'static str, pub body: Cow<'static, [u8]> }

struct Slot { until: Instant, cell: Arc<OnceCell<Vec<u8>>> }
struct App { rt: tokio::runtime::Runtime, live: Arc<Live>, cache: Mutex<HashMap<String, Slot>>, feed: Mutex<Option<broadcast::Receiver<Event>>> }

static APP: LazyLock<App> = LazyLock::new(|| {
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio");
    let live = Live::new(20);
    rt.spawn(live.clone().run());
    App { rt, live, cache: Mutex::default(), feed: Mutex::default() }
});

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

type Params = HashMap<String, String>;

fn need(q: &Params) -> Res<String> {
    q.get("id").filter(|id| !id.is_empty() && id.len() <= 1500).cloned().ok_or(Failure(400, "Hiányzó azonosító".into()))
}

impl App {
    /// Short cache: a repeat within `ttl` seconds costs no request.
    async fn cached<T: Serialize, F: Future<Output = Res<T>>>(&self, key: String, ttl: u64, load: impl FnOnce() -> F) -> Res<Vec<u8>> {
        let cell = {
            let (mut cache, t) = (lock(&self.cache), Instant::now());
            if cache.len() > 100 {
                cache.retain(|_, s| s.until > t);
            }
            let slot = cache.entry(key.clone()).or_insert_with(|| Slot { until: t, cell: Arc::default() });
            if slot.until <= t {
                *slot = Slot { until: t + Duration::from_secs(ttl), cell: Arc::default() };
            }
            slot.cell.clone()
        };
        let shelf = if key.starts_with("search ") { store::SEARCHES } else { store::ANSWERS };
        // A failure is not cached, so the next request tries again.
        let answer = cell.get_or_try_init(|| async {
            let body = json(&load().await?);
            store::put(shelf, &key, &body);
            Ok(body)
        });
        // While MÁVPlusz is known to be out of reach, the kept answer comes soon instead of after a long wait.
        let limit = Duration::from_secs(if self.live.failing() { 4 } else { 60 });
        let failure = match tokio::time::timeout(limit, answer).await {
            Ok(Ok(body)) => return Ok(body.clone()),
            Ok(Err(e)) => e,
            Err(_) => source::no_connection(),
        };
        if failure.0 < 500 {
            return Err(failure);
        }
        store::get(shelf, &key).map(|(at, body)| dated(at, body)).ok_or(failure)
    }

    /// Everything that has happened since the last call, or the whole picture on the first one.
    fn events(&self, fresh: bool) -> Vec<u8> {
        let mut feed = lock(&self.feed);
        let mut out: Vec<Event> = Vec::new();
        if !fresh {
            if let Some(rx) = feed.as_mut() {
                loop {
                    match rx.try_recv() {
                        Ok(e) => out.push(e),
                        Err(broadcast::error::TryRecvError::Lagged(_)) => break, // Too far behind: start over below.
                        Err(_) => return list(&out),
                    }
                }
            }
        }
        *feed = None;
        let (first, rx) = self.live.subscribe();
        *feed = Some(rx);
        list(&first)
    }

    async fn api(&self, path: &str, q: &Params) -> Res<Vec<u8>> {
        let live = &self.live;
        match path {
            "events" => Ok(self.events(q.contains_key("fresh"))),
            "trip" => {
                let (id, day) = (need(q)?, q.get("day").and_then(|d| Day::parse(d)).unwrap_or_else(|| Day::at(model::now())));
                self.cached(format!("trip {id} {day}"), 18, || async {
                    let (t, ()) = tokio::join!(source::trip(&id, day), live.refresh_notices());
                    let mut t = t?;
                    live.apply(&id, &mut t.naming.replacement, &mut t.cancelled, &mut t.reason);
                    Ok(t)
                }).await
            }
            "board" => {
                let id = need(q)?;
                self.cached(format!("board {id}"), 25, || async {
                    let (b, ()) = tokio::join!(source::board(&id), live.refresh_notices());
                    let mut b = b?;
                    for r in &mut b.rows {
                        live.apply(&r.trip_id, &mut r.naming.replacement, &mut r.cancelled, &mut r.reason);
                    }
                    Ok(b)
                }).await
            }
            "plan" => {
                let point = |name: &str| {
                    let (lat, lon) = q.get(name)?.split_once(',')?;
                    let (lat, lon): (f64, f64) = (lat.parse().ok()?, lon.parse().ok()?);
                    ((45.0..49.5).contains(&lat) && (15.5..23.5).contains(&lon)).then(|| [model::round5(lat), model::round5(lon)])
                };
                let outside = || Failure(400, "A hely Magyarországon kívül van".into());
                let (from, to) = (point("from").ok_or_else(outside)?, point("to").ok_or_else(outside)?);
                let at = q.get("at").and_then(|a| a.parse().ok()).unwrap_or(0);
                self.cached(format!("plan {from:?} {to:?} {at}"), 55, || async {
                    let (p, ()) = tokio::join!(source::plan(from, to, at), live.refresh_notices());
                    let mut p = p?;
                    for r in p.items.iter_mut().chain(&mut p.underway).flat_map(|j| &mut j.legs).filter_map(|l| l.ride.as_mut()) {
                        live.apply(&r.trip_id, &mut r.naming.replacement, &mut r.cancelled, &mut r.reason);
                    }
                    Ok(p)
                }).await
            }
            "search" => {
                let text: String = q.get("q").map(|t| t.trim().chars().take(80).collect()).unwrap_or_default();
                if text.chars().count() < 2 {
                    return Ok(b"[]".to_vec());
                }
                let found = self.cached(format!("search {}", text.to_lowercase()), 600, || source::search(&text)).await;
                found.or_else(|e| if e.0 < 500 { Err(e) } else { known_places(&text).ok_or(e) })
            }
            "alerts" => {
                live.refresh_notices().await;
                live.notices()
            }
            "track" => Ok(json(&live.trail(&need(q)?))),
            _ => Err(Failure(404, "Nincs ilyen oldal".into())),
        }
    }
}

/// Adds to a kept answer when it was given.
fn dated(at: i64, body: Vec<u8>) -> Vec<u8> {
    match body.strip_prefix(b"{") {
        Some(rest) if rest != b"}" => [format!("{{\"saved\":{at},").as_bytes(), rest].concat(),
        _ => body,
    }
}

/// Stops with this in their name from all the searches made before.
fn known_places(text: &str) -> Option<Vec<u8>> {
    let (low, mut seen, mut out) = (text.to_lowercase(), std::collections::HashSet::new(), Vec::new());
    for list in store::all(store::SEARCHES) {
        for place in serde_json::from_slice::<Vec<Value>>(&list).unwrap_or_default() {
            let fits = place["name"].as_str().is_some_and(|n| n.to_lowercase().contains(&low));
            if fits && seen.insert(place["id"].to_string()) {
                out.push(place);
            }
        }
    }
    out.sort_by_key(|p| { let name = p["name"].as_str().unwrap_or_default().to_lowercase(); (!name.starts_with(&low), name.chars().count()) });
    out.truncate(40);
    (!out.is_empty()).then(|| json(&out))
}

fn json(v: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(v).unwrap_or_default()
}

/// Events are ready-made JSON objects, so they are only strung together.
fn list(events: &[Event]) -> Vec<u8> {
    format!("[{}]", events.join(",")).into_bytes()
}

/// Undoes %XX and + in one part of a query string.
fn unescape(text: &str) -> String {
    let (b, mut out, mut i) = (text.as_bytes(), Vec::with_capacity(text.len()), 0);
    while i < b.len() {
        let code = (b[i] == b'%').then(|| std::str::from_utf8(b.get(i + 1..i + 3)?).ok().and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        out.push(code.unwrap_or(if b[i] == b'+' { b' ' } else { b[i] }));
        i += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Answers a request for `/path?query`. Waits for the network, so never call it on the thread that draws.
pub fn request(url: &str) -> Reply {
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let path = path.trim_start_matches('/');
    if let Some(name) = path.strip_prefix("api/") {
        let q: Params = query.split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (unescape(k), unescape(v))).collect();
        // The first thing the apps ask: where the phone lets them keep files.
        if name == "keep" {
            store::open(q.get("dir").map_or("", String::as_str));
            APP.live.restore();
            return Reply { status: 200, kind: JSON, body: b"{}".as_slice().into() };
        }
        return match APP.rt.block_on(APP.api(name, &q)) {
            Ok(body) => Reply { status: 200, kind: JSON, body: body.into() },
            Err(e) => Reply { status: e.0, kind: JSON, body: json(&serde_json::json!({ "error": e.1 })).into() },
        };
    }
    if let Some(piece) = path.strip_prefix("map/") {
        return match APP.rt.block_on(source::map_piece(piece)) {
            Ok(body) => Reply { status: 200, kind: "application/octet-stream", body: body.into() },
            Err(e) => Reply { status: e.0, kind: JSON, body: json(&serde_json::json!({ "error": e.1 })).into() },
        };
    }
    let path = if path.is_empty() { "index.html" } else { path };
    let Some(f) = WEB.get_file(path) else { return Reply { status: 404, kind: "text/plain; charset=utf-8", body: b"404".as_slice().into() } };
    let kind = match path.rsplit('.').next() {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => JSON,
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        _ => "text/plain; charset=utf-8",
    };
    Reply { status: 200, kind, body: f.contents().into() }
}

/// The app has gone to the background: nothing is asked from MÁVPlusz until the page calls again.
pub fn pause() {
    *lock(&APP.feed) = None;
    APP.live.keep();
    // Connections rarely survive a phone's sleep; the next request opens a new one instead of waiting for a dead one.
    source::reconnect();
}

/// The C interface, used from Swift. See ios/TransTrack/transtrack.h.
#[cfg(not(target_os = "android"))]
mod c {
    use std::ffi::{c_char, CStr, CString};

    #[repr(C)]
    pub struct TTReply { status: u16, kind: *mut c_char, body: *mut u8, len: usize }

    /// # Safety
    /// `url` must be a C string. The reply must be given back to `tt_free` once.
    #[no_mangle]
    pub unsafe extern "C" fn tt_request(url: *const c_char) -> TTReply {
        let url = CStr::from_ptr(url).to_string_lossy();
        let r = std::panic::catch_unwind(|| crate::request(&url)).unwrap_or_else(|_| crate::broken());
        let body = r.body.into_owned().into_boxed_slice();
        let len = body.len();
        TTReply { status: r.status, kind: CString::new(r.kind).unwrap_or_default().into_raw(), body: Box::into_raw(body).cast(), len }
    }

    /// # Safety
    /// `r` must come from `tt_request` and not have been freed yet.
    #[no_mangle]
    pub unsafe extern "C" fn tt_free(r: TTReply) {
        drop(CString::from_raw(r.kind));
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(r.body, r.len)));
    }

    #[no_mangle]
    pub extern "C" fn tt_pause() {
        let _ = std::panic::catch_unwind(crate::pause);
    }
}

/// The JNI interface, used from Kotlin. See android/.../Core.kt.
#[cfg(target_os = "android")]
mod java {
    use jni::objects::{JClass, JString};
    use jni::sys::jobjectArray;
    use jni::JNIEnv;

    /// Returns { status, type, body } as three byte arrays.
    #[no_mangle]
    pub extern "system" fn Java_hu_transtrack_app_Core_request(mut env: JNIEnv, _: JClass, url: JString) -> jobjectArray {
        let url: String = env.get_string(&url).map(Into::into).unwrap_or_default();
        let r = std::panic::catch_unwind(|| crate::request(&url)).unwrap_or_else(|_| crate::broken());
        let mut build = || {
            let out = env.new_object_array(3, "[B", jni::objects::JObject::null())?;
            for (i, part) in [r.status.to_string().as_bytes(), r.kind.as_bytes(), &r.body].into_iter().enumerate() {
                let bytes = env.byte_array_from_slice(part)?;
                env.set_object_array_element(&out, i as i32, &bytes)?;
                env.delete_local_ref(bytes)?;
            }
            Ok::<_, jni::errors::Error>(out.into_raw())
        };
        build().unwrap_or(std::ptr::null_mut())
    }

    #[no_mangle]
    pub extern "system" fn Java_hu_transtrack_app_Core_pause(_: JNIEnv, _: JClass) {
        let _ = std::panic::catch_unwind(crate::pause);
    }
}

fn broken() -> Reply {
    Reply { status: 500, kind: JSON, body: json(&serde_json::json!({ "error": "Belső hiba történt" })).into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_strings() {
        assert_eq!(unescape("K%C5%91b%C3%A1nya+als%c3%b3"), "Kőbánya alsó");
        assert_eq!(unescape("100%"), "100%");
        assert_eq!(unescape("%zz%4"), "%zz%4");
    }

    #[test]
    fn kept_answers() {
        store::tests::folder();
        assert_eq!(dated(5, b"{\"a\":1}".to_vec()), b"{\"saved\":5,\"a\":1}");
        assert_eq!(dated(5, b"[1]".to_vec()), b"[1]");
        store::put(store::SEARCHES, "search kele", r#"[{"id":"1","name":"Budapest-Keleti"},{"id":"2","name":"Kelenföld"}]"#.as_bytes());
        store::put(store::SEARCHES, "search kel", r#"[{"id":"2","name":"Kelenföld"}]"#.as_bytes());
        let ids = |q| serde_json::from_slice::<Vec<Value>>(&known_places(q).unwrap()).unwrap().iter().map(|p| p["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
        assert_eq!((ids("KEL"), ids("keleti")), (vec!["2".to_owned(), "1".into()], vec!["1".to_owned()]));
        assert!(known_places("szeged").is_none());
    }

    #[test]
    fn files_and_unknown_paths() {
        let page = request("/");
        assert_eq!((page.status, page.kind), (200, "text/html; charset=utf-8"));
        assert_eq!(request("/vendor/maplibre-gl.js?x=1").status, 200);
        assert_eq!(request("/../core/Cargo.toml").status, 404);
        assert_eq!(request("/api/nothing").status, 404);
        assert_eq!(request("/api/trip").status, 400);
        assert_eq!(&*request("/api/search?q=a").body, b"[]");
        let far = request("/api/plan?from=10,10&to=47,19");
        assert_eq!(far.status, 400);
    }
}
