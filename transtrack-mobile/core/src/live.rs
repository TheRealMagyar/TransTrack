//! Live vehicles: one poller feeds every open page, and rests when nobody is watching.
use crate::geo::metres;
use crate::metro::Metro;
use crate::model::{now, About, Alert, Failure, Kind, Moving, Vehicle};
use crate::source;
use crate::store;
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, Notify};

pub type Event = Arc<str>;
const TRACK_POINTS: usize = 180;

/// [time, lat, lon, km/h, delay]
#[derive(Clone, Serialize)]
pub struct Fix(i64, f64, f64, Option<i32>, Option<i32>);

/// `held` is the time of a report that looked wrong and waits for the next one to confirm it.
struct Entry { n: u32, vehicle: Vehicle, trail: VecDeque<Fix>, held: Option<i64> }

/// `old`: what is known is from before the poller rested or the app started, and the pages have not been given it.
/// `kept`: the picture from the phone's storage, there until the first live one.
#[derive(Default)]
struct State { vehicles: HashMap<String, Entry>, count: u32, error: Option<Failure>, updated: Option<i64>, old: bool, kept: Option<Event>, saved: i64 }

/// `at`: when they last came; `tried`: when they were last asked for in vain.
#[derive(Default)]
struct Notices { items: Arc<Vec<Alert>>, by_trip: HashMap<String, Vec<usize>>, at: Option<Instant>, tried: Option<Instant> }

pub struct Live { state: Mutex<State>, notices: Mutex<Notices>, refresh: tokio::sync::Mutex<()>, tx: broadcast::Sender<Event>, wake: Notify, pub every: u64 }

/// A changing row goes out as bare numbers: [n, lat, lon, heading, speed, calculated speed, delay, next stop time, report time].
type Row = (u32, f64, f64, Option<i32>, Option<i32>, Option<i32>, Option<i32>, Option<i64>, Option<i64>);
fn row(n: u32, m: &Moving) -> Row {
    (n, m.lat, m.lon, m.heading, m.speed, m.calc_speed, m.delay, m.next_at, m.ts)
}
#[derive(Serialize)]
struct Stated<'a> {
    n: u32,
    #[serde(flatten)]
    about: &'a About,
}
#[derive(Serialize)]
struct Update<'a> { about: Vec<Stated<'a>>, moving: Vec<Row>, gone: Vec<u32> }

fn event(name: &str, data: &impl Serialize) -> Event {
    format!("[\"{name}\",{}]", serde_json::to_string(data).unwrap_or_default()).into()
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Speed between the last two position reports.
fn calculated(trail: &VecDeque<Fix>) -> Option<i32> {
    let mut it = trail.iter().rev();
    let (b, a) = (it.next()?, it.next()?);
    let gap = b.0 - a.0;
    // The same place with a new time while it reports speed: the position is stuck, not the vehicle.
    if (a.1, a.2) == (b.1, b.2) && b.3 > Some(10) {
        return None;
    }
    let kmh = metres([a.1, a.2], [b.1, b.2]) / gap as f64 * 3.6;
    (gap > 0 && gap <= 180 && kmh < 250.0).then(|| kmh.round() as i32)
}

/// Whether a new report looks wrong after the ones before it: it throws the vehicle back sharply the way it came,
/// or farther than it could have gone. The feed sometimes sends an old place with a new time.
fn doubtful(trail: &VecDeque<Fix>, m: &Moving) -> bool {
    let (Some(last), Some(ts)) = (trail.back(), m.ts) else { return false };
    let step = metres([last.1, last.2], [m.lat, m.lon]);
    if ts <= last.0 || step < 40.0 {
        return false;
    }
    if step > 300.0 && step / (ts - last.0) as f64 > 60.0 {
        return true;
    }
    let Some(from) = trail.iter().rev().find(|f| metres([f.1, f.2], [last.1, last.2]) >= 40.0) else { return false };
    let shrink = last.1.to_radians().cos();
    let (a, b) = ((last.1 - from.1, (last.2 - from.2) * shrink), (m.lat - last.1, (m.lon - last.2) * shrink));
    // More than about 130 degrees off its course.
    a.0 * b.0 + a.1 * b.1 < -0.64 * a.0.hypot(a.1) * b.0.hypot(b.1)
}

/// Every vehicle, for a page that has none yet.
fn picture(s: &State) -> Event {
    if let Some(kept) = s.kept.as_ref().filter(|_| s.vehicles.is_empty()) {
        return kept.clone();
    }
    event("snapshot", &Update { about: s.vehicles.values().map(|e| Stated { n: e.n, about: &e.vehicle.about }).collect(), moving: s.vehicles.values().map(|e| row(e.n, &e.vehicle.moving)).collect(), gone: vec![] })
}

impl Live {
    pub fn new(every: u64) -> Arc<Self> {
        Arc::new(Live { state: Mutex::default(), notices: Mutex::default(), refresh: Default::default(), tx: broadcast::channel(32).0, wake: Notify::new(), every })
    }

    fn status(&self, s: &State) -> Event {
        event("status", &json!({ "error": s.error.as_ref().map(|e| &e.1), "offline": s.error.as_ref().is_some_and(|e| e.0 == source::OFFLINE), "updated": s.updated, "every": self.every * 1000 }))
    }

    /// Whether the last question to MÁVPlusz went unanswered.
    pub fn failing(&self) -> bool {
        lock(&self.state).error.is_some()
    }

    /// Takes back the last picture kept on the phone. Shown only if no live one comes.
    pub fn restore(&self) {
        let Some((_, bytes)) = store::get(store::LIVE, "vehicles") else { return };
        let Some((at, picture)) = std::str::from_utf8(&bytes).ok().and_then(|t| t.split_once('\n')) else { return };
        let mut s = lock(&self.state);
        if let (None, Ok(at)) = (s.updated, at.parse()) {
            (s.updated, s.kept, s.old) = (Some(at), Some(picture.into()), true);
        }
    }

    /// Keeps the current picture on the phone for a time without the internet.
    pub fn keep(&self) {
        let (at, picture) = {
            let mut s = lock(&self.state);
            let Some(at) = s.updated.filter(|&at| at > s.saved && !s.vehicles.is_empty()) else { return };
            s.saved = at;
            (at, picture(&s))
        };
        store::put(store::LIVE, "vehicles", format!("{at}\n{picture}").as_bytes());
    }

    /// The current picture, and everything after it with nothing lost in between.
    pub fn subscribe(&self) -> ([Event; 2], broadcast::Receiver<Event>) {
        let mut s = lock(&self.state);
        // Told by the wall clock: a phone's other clocks stop while it sleeps.
        let age = s.updated.map_or(i64::MAX, |t| now() - t / 1000);
        // Positions from before the poller rested are not shown as live. They wait until it turns out that there are no newer ones.
        if self.tx.receiver_count() == 0 && age > 60 {
            s.old = true;
            s.error = None;
        }
        let rx = self.tx.subscribe();
        let nothing = Update { about: vec![], moving: vec![], gone: vec![] };
        let status = if s.old { event("status", &json!({ "error": null, "offline": false, "updated": null, "every": self.every * 1000 })) } else { self.status(&s) };
        let first = [status, if s.old { event("snapshot", &nothing) } else { picture(&s) }];
        if age >= self.every as i64 {
            self.wake.notify_one();
        }
        (first, rx)
    }

    pub async fn run(self: Arc<Self>) {
        let (mut metro, mut failures) = (Metro::default(), 0u32);
        loop {
            while self.tx.receiver_count() == 0 {
                self.wake.notified().await;
            }
            let started = tokio::time::Instant::now();
            match self.poll(&mut metro).await {
                Ok(()) => failures = 0,
                Err(e) => {
                    // Without a connection nothing reaches MÁVPlusz, so there is no reason to wait longer and longer.
                    failures = if e.0 == source::OFFLINE { 0 } else { failures + 1 };
                    let mut s = lock(&self.state);
                    s.error = Some(e);
                    if std::mem::take(&mut s.old) {
                        let _ = self.tx.send(picture(&s));
                    }
                }
            }
            let status = self.status(&lock(&self.state));
            let _ = self.tx.send(status);
            // Back off while the source is failing, up to two minutes.
            // Someone coming back to the app is not kept waiting for it.
            let until = started + Duration::from_secs((self.every << failures.min(6)).min(120.max(self.every)));
            tokio::select! { _ = tokio::time::sleep_until(until) => {}, _ = self.wake.notified() => {} }
        }
    }

    async fn poll(&self, metro: &mut Metro) -> Result<(), Failure> {
        let (list, underground, _) = tokio::join!(source::vehicles(), metro.vehicles(self.every as i64), self.refresh_notices());
        let mut list = list?;
        list.extend(underground);
        for v in &mut list {
            let a = &mut v.about;
            self.apply(&a.trip_id, &mut a.naming.replacement, &mut a.cancelled, &mut a.reason);
        }

        let mut guard = lock(&self.state);
        let s = &mut *guard;
        let present: HashSet<&str> = list.iter().map(|v| v.about.id.as_str()).collect();
        let mut gone = Vec::new();
        s.vehicles.retain(|id, e| {
            let stays = present.contains(id.as_str());
            if !stays {
                gone.push(e.n);
            }
            stays
        });
        drop(present);

        // After a long gap nothing glides across the country: everything starts from the new picture.
        let anew = std::mem::take(&mut s.old) || s.updated.is_none_or(|t| now() - t / 1000 > 300);
        if anew {
            s.vehicles.clear();
        }
        s.kept = None;

        let (mut told, mut moved) = (Vec::new(), Vec::new());
        for mut v in list {
            let id = v.about.id.clone();
            let old = s.vehicles.remove(&id);
            let mut trail = match &old {
                Some(e) if e.vehicle.about.trip_id == v.about.trip_id => None,
                _ => Some(VecDeque::new()),
            };
            let (n, before, kept, mut held) = match old {
                Some(e) => (e.n, Some(e.vehicle), e.trail, e.held),
                None => {
                    s.count += 1;
                    (s.count, None, VecDeque::new(), None)
                }
            };
            // Now and then the feed goes back to an older report, even to one of the trip before; the newer one stays.
            if let Some(b) = before.as_ref().filter(|b| b.moving.ts > v.moving.ts && b.moving.ts <= Some(now() + 60)) {
                s.vehicles.insert(id, Entry { n, vehicle: b.clone(), trail: kept, held });
                continue;
            }
            let mut trail = trail.take().unwrap_or(kept);
            match &before {
                // One odd report is held back; if the next one agrees that it is elsewhere, it is believed.
                Some(b) if (held.is_none() || held == v.moving.ts) && doubtful(&trail, &v.moving) => {
                    held = v.moving.ts;
                    v.moving = Moving { delay: v.moving.delay, next_at: v.moving.next_at, ..b.moving.clone() };
                }
                _ => held = None,
            }
            let m = &mut v.moving;
            if let Some(ts) = m.ts {
                if trail.back().is_none_or(|f| f.0 < ts) {
                    trail.push_back(Fix(ts, m.lat, m.lon, m.speed, m.delay));
                    if trail.len() > TRACK_POINTS {
                        trail.pop_front();
                    }
                }
                m.calc_speed = calculated(&trail);
            }
            if before.as_ref().is_none_or(|b| b.about != v.about) {
                told.push(id.clone());
            }
            if before.as_ref().is_none_or(|b| b.moving != v.moving) {
                moved.push(id.clone());
            }
            s.vehicles.insert(id, Entry { n, vehicle: v, trail, held });
        }
        s.error = None;
        s.updated = Some(now() * 1000);
        let entry = |id: &String| s.vehicles.get(id);
        let update = Update {
            about: told.iter().filter_map(entry).map(|e| Stated { n: e.n, about: &e.vehicle.about }).collect(),
            moving: moved.iter().filter_map(entry).map(|e| row(e.n, &e.vehicle.moving)).collect(),
            gone,
        };
        // Written once, then shared by every open page.
        let _ = self.tx.send(event(if anew { "snapshot" } else { "update" }, &update));
        let due = s.updated > Some(s.saved + 120_000);
        drop(guard);
        if due {
            self.keep();
        }
        Ok(())
    }

    pub async fn refresh_notices(&self) {
        let _one = self.refresh.lock().await;
        {
            let n = lock(&self.notices);
            let within = |t: Option<Instant>, s| t.is_some_and(|t| t.elapsed() < Duration::from_secs(s));
            if within(n.at, 180) || within(n.tried, 15) {
                return;
            }
        }
        match source::notices().await {
            Ok(items) => {
                let (t, mut by_trip) = (now(), HashMap::<String, Vec<usize>>::new());
                for (i, a) in items.iter().enumerate().filter(|(_, a)| a.active(t)) {
                    for trip in &a.trips {
                        by_trip.entry(trip.id.clone()).or_default().push(i);
                    }
                }
                store::put(store::LIVE, "notices", &serde_json::to_vec(&items).unwrap_or_default());
                *lock(&self.notices) = Notices { items: Arc::new(items), by_trip, at: Some(Instant::now()), tried: None };
            }
            Err(e) => {
                eprintln!("Zavarok: {}", e.1);
                lock(&self.notices).tried = Some(Instant::now());
            }
        }
    }

    /// The notices as JSON: the latest that came, or else the ones kept on the phone.
    pub fn notices(&self) -> Result<Vec<u8>, Failure> {
        let (items, came) = { let n = lock(&self.notices); (n.items.clone(), n.at.is_some()) };
        if came {
            return Ok(serde_json::to_vec(&*items).unwrap_or_default());
        }
        store::get(store::LIVE, "notices").map(|k| k.1).ok_or_else(|| lock(&self.state).error.clone().unwrap_or_else(source::no_connection))
    }

    /// MÁV often announces a cancelled or replaced train only in a notice, while its timetable still looks normal.
    pub fn apply(&self, trip: &str, replacement: &mut bool, cancelled: &mut bool, reason: &mut Option<String>) {
        let n = lock(&self.notices);
        for a in n.by_trip.get(trip).into_iter().flatten().map(|&i| &n.items[i]) {
            *replacement |= a.replacement;
            *cancelled |= a.kind == Kind::Cancelled;
            if a.kind == Kind::Delay && reason.is_none() {
                *reason = Some(a.title.clone());
            }
        }
    }

    pub fn trail(&self, id: &str) -> Vec<Fix> {
        lock(&self.state).vehicles.get(id).map(|e| e.trail.iter().cloned().collect()).unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speed_from_two_reports() {
        let trail = |dt| VecDeque::from([Fix(0, 47.0, 19.0, None, None), Fix(dt, 47.001, 19.0, None, None)]);
        assert_eq!(calculated(&trail(10)), Some(40)); // 111 m in 10 s
        assert_eq!(calculated(&trail(1)), None); // a position jump
        assert_eq!(calculated(&trail(600)), None);
        assert_eq!(calculated(&VecDeque::new()), None);
        let same = |speed| VecDeque::from([Fix(0, 47.0, 19.0, Some(76), None), Fix(20, 47.0, 19.0, Some(speed), None)]);
        assert_eq!((calculated(&same(0)), calculated(&same(76))), (Some(0), None));
    }

    #[test]
    fn odd_reports_are_doubted() {
        let trail = VecDeque::from([Fix(0, 47.0, 19.0, None, None), Fix(20, 47.002, 19.0, None, None)]);
        let at = |ts, lat, lon| Moving { lat, lon, heading: None, speed: None, calc_speed: None, delay: None, next_at: None, ts: Some(ts) };
        assert!(!doubtful(&trail, &at(40, 47.004, 19.0))); // onwards
        assert!(!doubtful(&trail, &at(40, 47.002, 19.003))); // round a corner
        assert!(!doubtful(&trail, &at(40, 47.0018, 19.0))); // wavering while standing
        assert!(doubtful(&trail, &at(40, 47.0, 19.0))); // back where it was before
        assert!(doubtful(&trail, &at(40, 47.05, 19.0))); // 5 km in 20 s
        assert!(!doubtful(&VecDeque::new(), &at(40, 47.0, 19.0)));
    }
}
