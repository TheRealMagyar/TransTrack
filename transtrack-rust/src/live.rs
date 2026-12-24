//! Live vehicles: one poller feeds every open page, and rests when nobody is watching.
use crate::geo::metres;
use crate::metro::Metro;
use crate::model::{now, About, Alert, Failure, Kind, Moving, Vehicle};
use crate::source;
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

#[derive(Default)]
struct State { vehicles: HashMap<String, Entry>, count: u32, error: Option<String>, updated: Option<i64>, polled: Option<Instant> }

#[derive(Default)]
struct Notices { items: Arc<Vec<Alert>>, by_trip: HashMap<String, Vec<usize>>, at: Option<Instant> }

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
    format!("event: {name}\ndata: {}\n\n", serde_json::to_string(data).unwrap_or_default()).into()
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

impl Live {
    pub fn new(every: u64) -> Arc<Self> {
        Arc::new(Live { state: Mutex::default(), notices: Mutex::default(), refresh: Default::default(), tx: broadcast::channel(32).0, wake: Notify::new(), every })
    }

    fn status(&self, s: &State) -> Event {
        event("status", &json!({ "error": s.error, "updated": s.updated, "every": self.every * 1000 }))
    }

    /// The current picture, and everything after it with nothing lost in between.
    pub fn subscribe(&self) -> (Event, broadcast::Receiver<Event>) {
        let mut s = lock(&self.state);
        // Positions from before the poller rested are not shown as live.
        if self.tx.receiver_count() == 0 && s.polled.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
            s.vehicles.clear();
        }
        let rx = self.tx.subscribe();
        let all = Update { about: s.vehicles.values().map(|e| Stated { n: e.n, about: &e.vehicle.about }).collect(), moving: s.vehicles.values().map(|e| row(e.n, &e.vehicle.moving)).collect(), gone: vec![] };
        let first = format!("{}{}", self.status(&s), event("snapshot", &all)).into();
        self.wake.notify_one();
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
                    failures += 1;
                    lock(&self.state).error = Some(e.1);
                }
            }
            let status = self.status(&lock(&self.state));
            let _ = self.tx.send(status);
            // Back off while the source is failing, up to two minutes.
            tokio::time::sleep_until(started + Duration::from_secs((self.every << failures.min(6)).min(120.max(self.every)))).await;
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
        s.polled = Some(Instant::now());
        let entry = |id: &String| s.vehicles.get(id);
        let update = Update {
            about: told.iter().filter_map(entry).map(|e| Stated { n: e.n, about: &e.vehicle.about }).collect(),
            moving: moved.iter().filter_map(entry).map(|e| row(e.n, &e.vehicle.moving)).collect(),
            gone,
        };
        // Written once, then shared by every open page.
        let _ = self.tx.send(event("update", &update));
        Ok(())
    }

    pub async fn refresh_notices(&self) {
        let _one = self.refresh.lock().await;
        if lock(&self.notices).at.is_some_and(|t| t.elapsed() < Duration::from_secs(180)) {
            return;
        }
        match source::notices().await {
            Ok(items) => {
                let (t, mut by_trip) = (now(), HashMap::<String, Vec<usize>>::new());
                for (i, a) in items.iter().enumerate().filter(|(_, a)| a.active(t)) {
                    for trip in &a.trips {
                        by_trip.entry(trip.id.clone()).or_default().push(i);
                    }
                }
                *lock(&self.notices) = Notices { items: Arc::new(items), by_trip, at: Some(Instant::now()) };
            }
            Err(e) => eprintln!("Zavarok: {}", e.1),
        }
    }

    pub fn notices(&self) -> Arc<Vec<Alert>> {
        lock(&self.notices).items.clone()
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

    pub fn json(&self) -> String {
        let s = lock(&self.state);
        let list: Vec<&Vehicle> = s.vehicles.values().map(|e| &e.vehicle).collect();
        json!({ "updated": s.updated, "vehicles": list }).to_string()
    }

    pub fn csv(&self) -> String {
        const COLUMNS: [&str; 27] = ["id", "mode", "line", "name", "category", "desc", "to", "operator", "plate", "model", "lat", "lon", "heading", "speed", "calcSpeed", "delay", "reason", "atStop", "next", "nextPlatform", "nextAt", "replacement", "cancelled", "estimated", "ts", "tripId", "day"];
        let mut out = format!("\u{feff}{}", COLUMNS.join(","));
        for e in lock(&self.state).vehicles.values() {
            let v = serde_json::to_value(&e.vehicle).unwrap_or_default();
            out.push_str("\r\n");
            for (i, c) in COLUMNS.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                match &v[*c] {
                    serde_json::Value::Null => {}
                    serde_json::Value::String(t) => {
                        // A leading quote keeps spreadsheet programs from running a cell as a formula.
                        let guard = if t.starts_with(['=', '+', '-', '@', '\t']) { "'" } else { "" };
                        out.push_str(&format!("\"{guard}{}\"", t.replace('"', "\"\"")));
                    }
                    other => out.push_str(&other.to_string()),
                }
            }
        }
        out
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
