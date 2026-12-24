//! MÁVPlusz: the backend of MÁV's public journey planner (OpenTripPlanner GraphQL). It carries the whole
//! country: MÁV, GYSEV, HÉV, Volán, BKK and several city operators. It is not a documented public API,
//! so field names here come from looking at live answers and can change without notice.
use crate::geo::{decode_polyline, Point};
use crate::model::*;
use crate::raw;
use crate::store;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;

const ENDPOINT: &str = "https://mavplusz.hu/otp2-backend/otp/routers/default/index/graphql";
const TRIP: &str = "gtfsId tripShortName tripNumber trainCategoryName tripHeadsign route { shortName longName desc mode color textColor agency { name } }";
const ALERT: &str = "id alertHeaderText alertDescriptionText alertUrl effectiveStartDate effectiveEndDate";
const TIMES: &str = "serviceDay scheduledArrival realtimeArrival scheduledDeparture realtimeDeparture realtime realtimeState headsign";
const STOP: &str = "stop { gtfsId name platformCode lat lon parentStation { gtfsId } }";

static HTTP: Mutex<Option<reqwest::Client>> = Mutex::new(None);

fn http() -> reqwest::Client {
    let build = || {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        // Pings notice when the phone has changed networks and the old connection leads nowhere.
        reqwest::Client::builder().connect_timeout(Duration::from_secs(8)).pool_idle_timeout(Duration::from_secs(90)).http2_keep_alive_interval(Duration::from_secs(10)).http2_keep_alive_timeout(Duration::from_secs(6)).build().expect("HTTP kliens")
    };
    HTTP.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(build).clone()
}

/// Forgets the open connections.
pub fn reconnect() {
    *HTTP.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Set when MÁVPlusz refuses requests: nothing at all is sent to it until `until`, and each refusal in a row doubles the wait.
struct Pause { until: i64, wait: i64, status: u16 }
static PAUSE: Mutex<Pause> = Mutex::new(Pause { until: 0, wait: 0, status: 0 });

impl Pause {
    fn refused(&mut self, t: i64, status: u16, asked: Option<i64>) {
        // Requests that were already on their way count as one refusal.
        if t >= self.until {
            self.wait = asked.unwrap_or(0).clamp((self.wait * 2).clamp(60, 1800), 3600);
            self.until = t + self.wait;
            self.status = status;
        }
    }
    fn message(&self) -> Failure {
        Failure(503, format!("A MÁVPlusz most nem ad adatot ({}). Újrapróbálom {}-kor", self.status, local_time(self.until + 59)))
    }
}

/// The status of a failure to reach MÁVPlusz at all: most often the phone has no internet.
pub const OFFLINE: u16 = 504;
pub fn no_connection() -> Failure {
    Failure(OFFLINE, "Nincs internetkapcsolat, vagy a MÁVPlusz nem érhető el".into())
}

static SENT: AtomicU64 = AtomicU64::new(0);

/// MÁVPlusz refuses bursts, so requests queue up: four may go at once, after that one a second.
struct Queue { free_at: Option<tokio::time::Instant> }
static QUEUE: Mutex<Queue> = Mutex::new(Queue { free_at: None });
const STEP: Duration = Duration::from_secs(1);

impl Queue {
    /// Books a place for a request and says when it may go.
    fn book(&mut self, now: tokio::time::Instant) -> tokio::time::Instant {
        let next = self.free_at.map_or(now, |f| f.max(now)) + STEP;
        self.free_at = Some(next);
        next.checked_sub(STEP * 4).map_or(now, |t| t.max(now))
    }
}

fn pause() -> std::sync::MutexGuard<'static, Pause> {
    PAUSE.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Deserialize)]
struct Answer<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<Value>,
}

async fn gql<T: DeserializeOwned>(query: &str, variables: Value, seconds: u64) -> Res<T> {
    let turn = QUEUE.lock().unwrap_or_else(|e| e.into_inner()).book(tokio::time::Instant::now());
    tokio::time::sleep_until(turn).await;
    {
        let p = pause();
        if now() < p.until {
            return Err(p.message());
        }
    }
    let down = |e: reqwest::Error| {
        let mut cause: &dyn std::error::Error = &e;
        while let Some(deeper) = cause.source() {
            cause = deeper;
        }
        eprintln!("MÁVPlusz: {}", cause.to_string().chars().take(200).collect::<String>());
        no_connection()
    };
    SENT.fetch_add(1, Relaxed);
    let body = serde_json::to_vec(&json!({ "query": query, "variables": variables })).unwrap_or_default();
    let res = http().post(ENDPOINT).timeout(Duration::from_secs(seconds)).header("Content-Type", "application/json").header("Accept", "application/json").header("Accept-Language", "hu").body(body).send().await.map_err(down)?;
    let status = res.status().as_u16();
    if matches!(status, 403 | 429) {
        // What the refusal looks like helps to tell a rate limit from a ban.
        let server = res.headers().get("server").and_then(|v| v.to_str().ok()).unwrap_or("-").to_owned();
        let asked = res.headers().get("retry-after").and_then(|v| v.to_str().ok()?.parse().ok());
        let failure = {
            let mut p = pause();
            p.refused(now(), status, asked);
            eprintln!("{} MÁVPlusz: {status}, szünet {} mp, retry-after: {asked:?}, server: {server}, {} kérés ment ki az indulás óta", local_time(now()), p.wait, SENT.load(Relaxed));
            p.message()
        };
        let body = clean(&res.text().await.unwrap_or_default());
        eprintln!("  A válasz: {}", body.replace('\n', " ").chars().take(300).collect::<String>());
        return Err(failure);
    }
    if !res.status().is_success() {
        return Err(Failure(502, format!("A MÁVPlusz hibát jelzett ({})", res.status().as_u16())));
    }
    pause().wait = 0;
    let bytes = res.bytes().await.map_err(down)?;
    let odd = || Failure(502, "A MÁVPlusz értelmezhetetlen választ adott".into());
    let answer: Answer<T> = serde_json::from_slice(&bytes).map_err(|e| {
        eprintln!("MÁVPlusz: {e}");
        odd()
    })?;
    answer.data.ok_or_else(|| {
        eprintln!("MÁVPlusz: {}", answer.errors.first().map(Value::to_string).unwrap_or_default());
        odd()
    })
}

const TILES: &str = "https://tiles.openfreemap.org/";

/// Tiles get a new dated address every week ("planet/20261216_001001_pt/9/283/178.pbf"). They are kept without the
/// date, or last week's map would be lost offline as soon as the new list of tiles has come.
fn undated(path: &str) -> Option<String> {
    let (date, tile) = path.strip_prefix("planet/")?.split_once('/')?;
    date.starts_with(|c: char| c.is_ascii_digit()).then(|| format!("planet/{tile}"))
}

/// A piece of the base map. Letters and icons never change under the same address, so one that is on the phone is used
/// as it is, and a tile for a month; the rest is asked for again, and the kept one serves when that fails.
pub async fn map_piece(path: &str) -> Res<Vec<u8>> {
    let tile = undated(path);
    let key = tile.as_deref().unwrap_or(path);
    let kept = store::get(store::TILES, key);
    let lasting = [".pbf", ".png"].iter().any(|end| path.ends_with(end)) || path.starts_with("sprites/");
    if lasting {
        match kept {
            Some((at, bytes)) if tile.is_none() => {
                store::used(store::TILES, key, at);
                return Ok(bytes);
            }
            Some((at, bytes)) if crate::model::now() - at < 30 * 86_400 => return Ok(bytes),
            _ => {}
        }
    }
    let load = async {
        let res = http().get(format!("{TILES}{path}")).timeout(Duration::from_secs(if kept.is_some() { 5 } else { 20 })).send().await.map_err(|_| no_connection())?;
        match res.status().as_u16() {
            200 => res.bytes().await.map(|b| b.to_vec()).map_err(|_| no_connection()),
            // There is nothing to draw there, which is an answer too.
            204 => Ok(Vec::new()),
            status => Err(Failure(status, "A térkép nem elérhető".into())),
        }
    };
    match (load.await, kept) {
        (Ok(bytes), _) => {
            store::put(store::TILES, key, &bytes);
            Ok(bytes)
        }
        (Err(_), Some((_, bytes))) => Ok(bytes),
        (Err(e), None) => Err(e),
    }
}

pub async fn vehicles() -> Res<Vec<Vehicle>> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Data { vehicle_positions: Option<Vec<raw::Vehicle>> }
    let query = format!("{{ vehiclePositions(swLat: 45.5, swLon: 16.0, neLat: 48.7, neLon: 23.0) {{
        vehicleId label licensePlate vehicleModel uicCode lat lon heading speed lastUpdated isEstimated
        stopRelationship {{ status stop {{ name }} }} prevOrCurrentStop {{ serviceDay }}
        nextStop {{ serviceDay scheduledArrival realtimeArrival arrivalDelay realtime stop {{ name platformCode }} }} trip {{ {TRIP} }} }} }}");
    let d: Data = gql(&query, json!({}), 20).await?;
    Ok(d.vehicle_positions.unwrap_or_default().into_iter().filter_map(vehicle).collect())
}

pub async fn notices() -> Res<Vec<Alert>> {
    #[derive(Deserialize)]
    struct Data { alerts: Option<Vec<raw::Alert>> }
    let query = format!("{{ alerts {{ {ALERT} entities {{ __typename ... on Trip {{ gtfsId tripShortName tripHeadsign }} ... on Route {{ shortName }} ... on StopOnRoute {{ route {{ shortName }} }} }} }} }}");
    let d: Data = gql(&query, json!({}), 20).await?;
    Ok(alerts(&d.alerts))
}

#[derive(Serialize)]
pub struct TripView {
    pub id: String,
    pub day: Day,
    #[serde(flatten)]
    pub naming: Naming,
    pub from: String,
    pub to: String,
    pub cancelled: bool,
    pub reason: Option<String>,
    wheelchair: bool,
    bikes: bool,
    occupancy: Option<String>,
    services: Vec<String>,
    alerts: Vec<Alert>,
    shape: Vec<Point>,
    stops: Vec<StopTime>,
}

pub async fn trip(id: &str, day: Day) -> Res<TripView> {
    #[derive(Deserialize)]
    struct Data { trip: Option<raw::Trip> }
    let query = format!("query($id: String!, $day: String!) {{ trip(id: $id) {{ {TRIP} wheelchairAccessible bikesAllowed alerts {{ {ALERT} }} tripGeometry {{ points }}
        occupancy {{ occupancyStatus }} infoServices(language: \"hu\", onlyDisplayable: true) {{ name }} stoptimesForDate(serviceDate: $day) {{ {TIMES} {STOP} }} }} }}");
    let d: Data = gql(&query, json!({ "id": id, "day": day }), 20).await?;
    let t = d.trip.ok_or(Failure(404, "Ez a járat már nem található".into()))?;
    let stops: Vec<StopTime> = t.stoptimes_for_date.iter().flatten().map(stop_time).collect();
    let mut services: Vec<String> = Vec::new();
    for s in t.info_services.iter().flatten().filter_map(|s| s.name.as_deref()).map(clean) {
        if !s.is_empty() && !services.contains(&s) {
            services.push(s);
        }
    }
    Ok(TripView {
        id: id.to_owned(), day, naming: naming(&t),
        from: stops.first().map(|s| s.name.clone()).unwrap_or_default(),
        to: t.trip_headsign.filter(|h| !h.is_empty()).or_else(|| stops.last().map(|s| s.name.clone())).unwrap_or_default(),
        cancelled: !stops.is_empty() && stops.iter().all(|s| s.cancelled), reason: None,
        wheelchair: t.wheelchair_accessible.as_deref() == Some("POSSIBLE"), bikes: t.bikes_allowed.as_deref() == Some("ALLOWED"),
        occupancy: t.occupancy.and_then(|o| o.occupancy_status), services, alerts: alerts(&t.alerts),
        shape: t.trip_geometry.and_then(|g| g.points).map(|p| decode_polyline(&p)).unwrap_or_default(), stops,
    })
}

#[derive(Serialize)]
pub struct Found { id: String, name: String, lat: f64, lon: f64, modes: Vec<Mode> }

/// Stops with the same name count as one place, so its board shows every direction and platform.
pub async fn search(q: &str) -> Res<Vec<Found>> {
    #[derive(Deserialize)]
    struct Data { stops: Option<Vec<raw::Stop>> }
    let d: Data = gql("query($q: String!) { stops(name: $q) { gtfsId name lat lon vehicleMode parentStation { gtfsId name } } }", json!({ "q": q }), 20).await?;
    let mut places: Vec<(Found, Vec<String>)> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for s in d.stops.unwrap_or_default() {
        let (Some(id), Some(own), Some(lat), Some(lon), Some(mode)) = (s.gtfs_id, s.name, s.lat, s.lon, s.vehicle_mode) else { continue };
        if !(45.5..=48.7).contains(&lat) || !(16.0..=23.0).contains(&lon) {
            continue;
        }
        let parent = s.parent_station.unwrap_or_default();
        let name = parent.name.filter(|n| !n.is_empty()).unwrap_or(own);
        let reference = parent.gtfs_id.map_or_else(|| format!("stop:{id}"), |p| format!("station:{p}"));
        let i = *index.entry(name.clone()).or_insert_with(|| {
            places.push((Found { id: String::new(), name, lat, lon, modes: Vec::new() }, Vec::new()));
            places.len() - 1
        });
        let (place, refs) = &mut places[i];
        if refs.len() < 16 && !refs.contains(&reference) {
            refs.push(reference);
        }
        let mode = Mode::of(Some(&mode));
        if !place.modes.contains(&mode) {
            place.modes.push(mode);
        }
    }
    let low = q.to_lowercase();
    places.sort_by_cached_key(|(p, _)| {
        let name = p.name.to_lowercase();
        let rank = if name == low { 0 } else if p.modes.contains(&Mode::Train) { 1 } else if p.modes.contains(&Mode::Hev) || p.modes.contains(&Mode::Metro) { 2 } else if name.starts_with(&low) { 3 } else { 4 };
        (rank, name.chars().count())
    });
    places.truncate(40);
    Ok(places.into_iter().map(|(p, refs)| Found { id: refs.join(","), ..p }).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Departure {
    #[serde(flatten)]
    pub naming: Naming,
    pub trip_id: String,
    day: Option<Day>,
    to: String,
    platform: Option<String>,
    sched: Option<i64>,
    real: Option<i64>,
    live: bool,
    pub cancelled: bool,
    pub reason: Option<String>,
}

#[derive(Serialize)]
pub struct BoardView { id: String, name: String, lat: Option<f64>, lon: Option<f64>, alerts: Vec<Alert>, pub rows: Vec<Departure> }

pub async fn board(reference: &str) -> Res<BoardView> {
    let refs: Option<Vec<(&str, &str)>> = reference.split(',').take(16).map(|r| r.split_once(':').filter(|(kind, id)| matches!(*kind, "station" | "stop") && !id.is_empty() && id.len() <= 80)).collect();
    let refs = refs.ok_or(Failure(400, "Hibás megállóazonosító".into()))?;
    let each = if refs.len() > 4 { 15 } else { 60 };
    let (mut head, mut body, mut vars) = (Vec::new(), String::new(), serde_json::Map::new());
    for (i, (kind, id)) in refs.iter().enumerate() {
        head.push(format!("$i{i}: String!"));
        body += &format!("p{i}: {kind}(id: $i{i}) {{ ...Place }}\n");
        vars.insert(format!("i{i}"), json!(id));
    }
    let query = format!("query({}) {{ {body} }} fragment Place on Stop {{ name lat lon alerts {{ {ALERT} }}
        stoptimesWithoutPatterns(numberOfDepartures: {each}, timeRange: 21600, omitNonPickups: true, omitCanceled: false) {{ {TIMES} {STOP} trip {{ {TRIP} }} }} }}", head.join(", "));
    let d: BTreeMap<String, Option<raw::Board>> = gql(&query, Value::Object(vars), 20).await?;
    let mut out: Option<BoardView> = None;
    let (mut seen, mut noted) = (HashSet::new(), HashSet::new());
    for place in d.into_values().flatten() {
        let b = out.get_or_insert_with(|| BoardView { id: reference.to_owned(), name: place.name.clone().unwrap_or_default(), lat: place.lat, lon: place.lon, alerts: Vec::new(), rows: Vec::new() });
        b.alerts.extend(alerts(&place.alerts).into_iter().filter(|a| noted.insert(a.id.clone())));
        for s in place.stoptimes_without_patterns.unwrap_or_default() {
            let t = stop_time(&s);
            let Some(trip) = s.trip else { continue };
            let id = trip.gtfs_id.clone().unwrap_or_default();
            if !seen.insert((id.clone(), t.sd)) {
                continue;
            }
            b.rows.push(Departure {
                naming: naming(&trip), trip_id: id, day: s.service_day.map(Day::of_service), to: s.headsign.filter(|h| !h.is_empty()).or(trip.trip_headsign).unwrap_or_default(),
                platform: t.platform, sched: t.sd, real: t.rd, live: t.live, cancelled: t.cancelled, reason: None,
            });
        }
    }
    let mut b = out.ok_or(Failure(404, "Ez a megálló nem található".into()))?;
    b.rows.sort_by_key(|r| r.real.or(r.sched));
    b.rows.truncate(100);
    Ok(b)
}

#[derive(Serialize)]
pub struct Journey { duration: i64, transfers: i64, pub legs: Vec<Leg> }
impl Journey {
    fn rides(&self) -> Vec<&str> {
        self.legs.iter().filter_map(|l| l.ride.as_ref()).map(|r| r.trip_id.as_str()).collect()
    }
}

#[derive(Serialize)]
pub struct PlanView { pub items: Vec<Journey>, pub underway: Vec<Journey> }

async fn itineraries(from: Point, to: Point, at: i64, count: u32, window: Option<i64>) -> Res<Vec<Journey>> {
    #[derive(Deserialize)]
    struct Data { plan: Option<raw::Plan> }
    const END: &str = "{ name lat lon stop { platformCode } }";
    let query = format!("query($from: String!, $to: String!, $date: String!, $time: String!, $n: Int!, $w: Long) {{
        plan(fromPlace: $from, toPlace: $to, date: $date, time: $time, numItineraries: $n, searchWindow: $w, transportModes: [{{ mode: TRANSIT }}, {{ mode: WALK }}]) {{
        itineraries {{ duration numberOfTransfers legs {{ transitLeg startTime endTime departureDelay arrivalDelay realTime realtimeState headsign distance serviceDate
        from {END} to {END} legGeometry {{ points }} trip {{ {TRIP} }} }} }} }} }}");
    let vars = json!({ "from": format!("from::{},{}", from[0], from[1]), "to": format!("to::{},{}", to[0], to[1]), "date": Day::at(at), "time": local_time(at), "n": count, "w": window });
    let d: Data = gql(&query, vars, 30).await?;
    let mut seen = HashSet::new();
    Ok(d.plan.and_then(|p| p.itineraries).unwrap_or_default().into_iter()
        .map(|i| Journey { duration: i.duration.unwrap_or(0), transfers: i.number_of_transfers.unwrap_or(0).max(0), legs: i.legs.unwrap_or_default().into_iter().map(leg).collect() })
        // The planner repeats a train that carries through coaches, and lists the same trip with different walks.
        .filter(|j| { let key = j.rides().join(","); !key.is_empty() && seen.insert(key) })
        .collect())
}

/// Ways to get from one place to another, plus the direct services that have already left and are still on their way.
pub async fn plan(from: Point, to: Point, at: i64) -> Res<PlanView> {
    let t = now();
    let leave_now = at < t + 120;
    let items = itineraries(from, to, if leave_now { t } else { at }, 12, None).await?;
    let mut underway = Vec::new();
    if let Some(shortest) = items.iter().map(|i| i.duration).min().filter(|_| leave_now) {
        let back = shortest.clamp(900, 6 * 3600);
        let known: HashSet<&str> = items.iter().flat_map(Journey::rides).collect();
        underway = itineraries(from, to, t - back, 25, Some(back)).await.unwrap_or_default();
        underway.retain(|j| {
            let mut rides = j.legs.iter().filter(|l| l.transit);
            matches!((rides.next(), rides.next()), (Some(l), None) if l.start <= t && l.end > t && l.ride.as_ref().is_some_and(|r| !known.contains(r.trip_id.as_str())))
        });
    }
    Ok(PlanView { items, underway })
}

pub struct MetroTrip { pub id: String, pub times: Vec<(i64, i64)> }
pub struct MetroPattern { pub naming: Naming, pub to: String, pub shape: Vec<Point>, pub stops: Vec<(String, Point)>, pub trips: Vec<MetroTrip> }

/// The day's metro timetable. No live metro positions are published, so metro.rs works them out from this.
pub async fn metro_timetable(day: Day) -> Res<Vec<MetroPattern>> {
    #[derive(Deserialize)]
    struct Data { routes: Option<Vec<raw::Route>> }
    let query = "query($day: String!) { routes(transportModes: [SUBWAY]) { shortName desc mode color textColor agency { name } patterns { headsign patternGeometry { points } stops { name lat lon }
        tripsForDate(serviceDate: $day) { gtfsId stoptimesForDate(serviceDate: $day) { scheduledArrival scheduledDeparture } } } } }";
    let d: Data = gql(query, json!({ "day": day }), 60).await?;
    let start = day.start();
    let mut out = Vec::new();
    for mut route in d.routes.unwrap_or_default() {
        let patterns = route.patterns.take().unwrap_or_default();
        let naming = naming(&raw::Trip { route: Some(route), ..Default::default() });
        for p in patterns {
            let shape = p.pattern_geometry.and_then(|g| g.points).map(|g| decode_polyline(&g)).unwrap_or_default();
            let stops: Vec<(String, Point)> = p.stops.unwrap_or_default().into_iter().filter_map(|s| Some((s.name?, [s.lat?, s.lon?]))).collect();
            let trips: Vec<MetroTrip> = p.trips_for_date.unwrap_or_default().into_iter().filter_map(|t| {
                let times: Vec<_> = t.stoptimes_for_date?.iter().filter_map(|s| Some((start + s.scheduled_arrival?, start + s.scheduled_departure?))).collect();
                (times.len() == stops.len() && times.len() > 1).then_some(MetroTrip { id: t.gtfs_id?, times })
            }).collect();
            if shape.len() > 1 && !trips.is_empty() {
                let to = p.headsign.or_else(|| stops.last().map(|s| s.0.clone())).unwrap_or_default();
                out.push(MetroPattern { naming: naming.clone(), to, shape, stops, trips });
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_are_kept_without_their_date() {
        assert_eq!(undated("planet/20261216_001001_pt/9/283/178.pbf").as_deref(), Some("planet/9/283/178.pbf"));
        assert!(undated("planet").is_none() && undated("fonts/Noto Sans Bold/0-255.pbf").is_none());
    }

    #[test]
    fn bursts_are_spread_out() {
        let (mut q, t) = (Queue { free_at: None }, tokio::time::Instant::now());
        let waits: Vec<u64> = (0..7).map(|_| (q.book(t) - t).as_secs()).collect();
        assert_eq!(waits, [0, 0, 0, 0, 1, 2, 3]);
        let later = t + Duration::from_secs(60);
        assert_eq!(q.book(later), later);
    }

    #[test]
    fn waits_longer_after_each_refusal() {
        let mut p = Pause { until: 0, wait: 0, status: 0 };
        p.refused(1000, 403, None);
        assert_eq!((p.wait, p.until), (60, 1060));
        p.refused(1001, 403, None); // sent before the pause began
        assert_eq!(p.wait, 60);
        p.refused(1060, 403, None);
        assert_eq!(p.wait, 120);
        p.refused(1180, 429, Some(600));
        assert_eq!((p.wait, p.status), (600, 429));
        p.refused(9000, 403, Some(999_999));
        assert_eq!(p.wait, 3600);
    }
}
