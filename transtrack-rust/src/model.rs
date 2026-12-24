//! What the page receives, and the rules that turn feed fields into it.
use crate::geo::{decode_polyline, Point};
use crate::raw;
use chrono::{DateTime, NaiveDate, TimeZone, Timelike, Utc};
use chrono_tz::Europe::Budapest;
use serde::{Serialize, Serializer};

/// A request that failed, with a message that is safe and useful to show in the app.
#[derive(Debug, Clone)]
pub struct Failure(pub u16, pub String);
pub type Res<T> = Result<T, Failure>;

pub fn now() -> i64 {
    Utc::now().timestamp()
}

fn utc(t: i64) -> DateTime<Utc> {
    DateTime::from_timestamp(t, 0).unwrap_or_default()
}

/// Service day in Budapest, whatever time zone the server runs in. Written as YYYY-MM-DD.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Day(NaiveDate);

impl Day {
    pub fn at(t: i64) -> Self {
        Day(utc(t).with_timezone(&Budapest).date_naive())
    }
    /// The feeds disagree on when a service day starts (local or UTC midnight), so only its date is used.
    pub fn of_service(service_day: i64) -> Self {
        Self::at(service_day + 39_600)
    }
    pub fn parse(text: &str) -> Option<Self> {
        NaiveDate::parse_from_str(text, "%Y-%m-%d").ok().map(Day)
    }
    /// Timetable times count from "noon minus 12 hours" of the service day.
    pub fn start(self) -> i64 {
        let noon = self.0.and_hms_opt(12, 0, 0).unwrap_or_default();
        Budapest.from_local_datetime(&noon).earliest().map_or(0, |t| t.timestamp()) - 43_200
    }
}
impl std::fmt::Display for Day {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}
impl Serialize for Day {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

/// HH:MM in Budapest.
pub fn local_time(t: i64) -> String {
    let t = utc(t).with_timezone(&Budapest);
    format!("{:02}:{:02}", t.hour(), t.minute())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode { Train, Hev, Metro, Tram, Trolley, Bus, Coach, Ferry }

impl Mode {
    pub fn of(feed: Option<&str>) -> Self {
        match feed.unwrap_or_default() {
            "RAIL" | "TRAMTRAIN" => Mode::Train,
            "SUBURBAN_RAILWAY" => Mode::Hev,
            "SUBWAY" => Mode::Metro,
            "TRAM" => Mode::Tram,
            "TROLLEYBUS" => Mode::Trolley,
            "COACH" => Mode::Coach,
            "FERRY" => Mode::Ferry,
            _ => Mode::Bus,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Naming {
    pub mode: Mode,
    pub line: String,
    pub name: String,
    pub category: Option<String>,
    pub desc: String,
    pub operator: String,
    pub color: Option<String>,
    pub replacement: bool,
}

fn color(c: &Option<String>) -> Option<String> {
    let c = c.as_deref()?.trim_start_matches('#');
    (c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit())).then(|| format!("#{}", c.to_ascii_lowercase()))
}

pub fn is_replacement(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("pótló") || t.contains("pótlás")
}

/// "S21", "IC", "Sz", "1A": letters then digits, or digits then one letter.
fn is_line(t: &str) -> bool {
    let letters = t.chars().take_while(|c| c.is_alphabetic()).count();
    let mut rest = t.chars().skip(letters);
    if letters > 0 {
        return letters <= 4 && rest.all(|c| c.is_ascii_digit());
    }
    let digits = t.chars().take_while(char::is_ascii_digit).count();
    let mut tail = t.chars().skip(digits);
    digits > 0 && tail.next().is_none_or(char::is_alphabetic) && tail.next().is_none()
}

pub fn naming(t: &raw::Trip) -> Naming {
    let empty = raw::Route::default();
    let r = t.route.as_ref().unwrap_or(&empty);
    let text = |s: &Option<String>| s.clone().unwrap_or_default();
    let (long, desc) = (text(&r.long_name), text(&r.desc));
    // Rail short names are glyph codes for MÁV's own font, so the line comes from the long name.
    let line = match r.short_name.as_deref() {
        Some(s) if !s.is_empty() && !s.contains('<') => s.to_owned(),
        _ => match long.split(|c: char| c.is_whitespace() || c == '/').next() {
            Some(first) if is_line(first) => first.to_owned(),
            _ => text(&t.trip_number),
        },
    };
    // Rail routes come as coloured text on white; the text colour is the one people know.
    let (bg, fg) = (color(&r.color), color(&r.text_color));
    let pale = bg.as_deref().is_none_or(|c| matches!(c, "#ffffff" | "#fefefe"));
    let name = text(&t.trip_short_name);
    Naming {
        mode: Mode::of(r.mode.as_deref()),
        line,
        category: t.train_category_name.clone(),
        replacement: r.mode.as_deref() == Some("RAIL_REPLACEMENT_BUS") || [&long, &desc, &name].iter().any(|s| is_replacement(s)),
        desc: if !desc.is_empty() { desc } else if long.contains(['/', '<']) { String::new() } else { long },
        operator: r.agency.as_ref().map(|a| text(&a.name)).unwrap_or_default(),
        color: if pale { fg } else { bg },
        name,
    }
}

/// Plain text of an HTML notice, with its line breaks kept.
pub fn clean(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(i) = rest.find(['<', '&']) {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        if rest.starts_with('<') {
            let Some(end) = rest.find('>') else { break };
            let tag = rest[1..end].to_ascii_lowercase();
            if tag.starts_with("br") || tag == "/p" || tag == "/li" {
                out.push('\n');
            }
            rest = &rest[end + 1..];
        } else {
            let end = rest.find(';').filter(|&e| e < 10);
            let known = end.and_then(|e| match &rest[1..e] {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "nbsp" => Some(' '),
                "apos" => Some('\''),
                n => n.strip_prefix('#')?.parse().ok().and_then(char::from_u32),
            });
            out.push(known.unwrap_or('&'));
            rest = &rest[if known.is_some() { end.unwrap_or(0) + 1 } else { 1 }..];
        }
    }
    if !rest.starts_with('<') {
        out.push_str(rest);
    }
    out.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind { Replacement, Cancelled, Delay, Info }

#[derive(Debug, Clone, Serialize)]
pub struct TripRef { pub id: String, pub name: String, pub to: String }

#[derive(Debug, Clone, Serialize)]
pub struct Alert {
    pub id: String,
    pub title: String,
    pub text: String,
    pub kind: Kind,
    pub replacement: bool,
    pub url: Option<String>,
    pub start: Option<i64>,
    pub end: Option<i64>,
    pub trips: Vec<TripRef>,
    pub routes: Vec<String>,
}

impl Alert {
    pub fn active(&self, t: i64) -> bool {
        self.start.is_none_or(|s| s <= t) && self.end.is_none_or(|e| e >= t)
    }
}

pub fn alert(a: &raw::Alert) -> Option<Alert> {
    let mut text = clean(a.alert_description_text.as_deref().unwrap_or_default());
    let mut title = clean(a.alert_header_text.as_deref().unwrap_or_default());
    if title.is_empty() {
        title = text.lines().next()?.to_owned();
    }
    if text == title {
        text.clear();
    }
    let mut trips = Vec::new();
    let mut routes: Vec<String> = Vec::new();
    for e in a.entities.iter().flatten().flatten() {
        if e.typename == "Trip" {
            if let Some(id) = &e.gtfs_id {
                trips.push(TripRef { id: id.clone(), name: e.trip_short_name.clone().unwrap_or_default(), to: e.trip_headsign.clone().unwrap_or_default() });
            }
        }
        let name = e.route.as_ref().and_then(|r| r.short_name.as_ref()).or(e.short_name.as_ref());
        if let Some(n) = name.filter(|n| !n.is_empty() && !n.contains('<') && !routes.contains(n)) {
            routes.push(n.clone());
        }
    }
    // City notices mention replacement buses in passing, so only their title decides.
    let scope = if a.entities.is_none() || !trips.is_empty() { format!("{title} {text}") } else { title.clone() }.to_lowercase();
    let replacement = is_replacement(&scope);
    let has = |words: &[&str]| words.iter().any(|w| scope.contains(w));
    let kind = if title.trim_end_matches('.').to_lowercase() == "nem közlekedik" {
        Kind::Cancelled
    } else if replacement {
        Kind::Replacement
    } else if has(&["nem közlekedi", "kimarad", "törölve", "törlés"]) {
        Kind::Cancelled
    } else if has(&["késés", "tartózkodási idő"]) {
        Kind::Delay
    } else {
        Kind::Info
    };
    let url = a.alert_url.clone().filter(|u| u.starts_with("https:") || u.starts_with("http:"));
    Some(Alert { id: a.id.clone().unwrap_or_default(), title, text, kind, replacement, url, start: a.effective_start_date.filter(|&t| t > 0), end: a.effective_end_date.filter(|&t| t > 0), trips, routes })
}

pub fn alerts(list: &Option<Vec<raw::Alert>>) -> Vec<Alert> {
    list.iter().flatten().filter_map(alert).collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct StopTime {
    pub id: Option<String>,
    pub name: String,
    pub platform: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub sa: Option<i64>,
    pub sd: Option<i64>,
    pub ra: Option<i64>,
    pub rd: Option<i64>,
    pub live: bool,
    pub cancelled: bool,
}

pub fn stop_time(s: &raw::StopTime) -> StopTime {
    let base = s.service_day.map(|d| Day::of_service(d).start());
    let at = |x: Option<i64>| Some(base? + x.filter(|&x| x >= 0)?);
    let live = s.realtime.unwrap_or(false);
    let stop = s.stop.as_ref();
    let parent = stop.and_then(|p| p.parent_station.as_ref()).and_then(|p| p.gtfs_id.as_ref());
    StopTime {
        id: parent.map(|p| format!("station:{p}")).or_else(|| stop?.gtfs_id.as_ref().map(|g| format!("stop:{g}"))),
        name: stop.and_then(|p| p.name.clone()).unwrap_or_default(),
        platform: stop.and_then(|p| p.platform_code.clone()).filter(|p| !p.is_empty()),
        lat: stop.and_then(|p| p.lat),
        lon: stop.and_then(|p| p.lon),
        sa: at(s.scheduled_arrival),
        sd: at(s.scheduled_departure),
        ra: at(s.realtime_arrival).filter(|_| live),
        rd: at(s.realtime_departure).filter(|_| live),
        live,
        cancelled: s.realtime_state.as_deref() == Some("CANCELED"),
    }
}

/// The part of a vehicle that changes only now and then; sent again only when it does.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    pub id: String,
    #[serde(flatten)]
    pub naming: Naming,
    pub trip_id: String,
    pub day: Option<Day>,
    pub to: String,
    pub plate: String,
    pub model: String,
    pub at_stop: Option<String>,
    pub next: Option<String>,
    pub next_platform: Option<String>,
    pub estimated: Option<&'static str>,
    pub reason: Option<String>,
    pub cancelled: bool,
}

/// The part that changes with nearly every report.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moving {
    pub lat: f64,
    pub lon: f64,
    pub heading: Option<i32>,
    pub speed: Option<i32>,
    pub calc_speed: Option<i32>,
    pub delay: Option<i32>,
    pub next_at: Option<i64>,
    pub ts: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Vehicle {
    #[serde(flatten)]
    pub about: About,
    #[serde(flatten)]
    pub moving: Moving,
}

pub fn round5(x: f64) -> f64 {
    (x * 1e5).round() / 1e5
}

pub fn vehicle(v: raw::Vehicle) -> Option<Vehicle> {
    let (lat, lon) = (v.lat.filter(|&x| x != 0.0)?, v.lon.filter(|&x| x != 0.0)?);
    let trip = v.trip?;
    trip.route.as_ref()?;
    let next = v.next_stop.as_ref().map(stop_time);
    let day = v.next_stop.as_ref().or(v.prev_or_current_stop.as_ref()).and_then(|s| s.service_day).map(Day::of_service);
    let at_stop = v.stop_relationship.filter(|r| r.status.as_deref() == Some("STOPPED_AT")).and_then(|r| r.stop?.name);
    let filled = |s: Option<String>| s.filter(|s| !s.is_empty());
    Some(Vehicle {
        about: About {
            id: v.vehicle_id?,
            naming: naming(&trip),
            trip_id: trip.gtfs_id?,
            day,
            to: trip.trip_headsign.unwrap_or_default(),
            plate: filled(v.license_plate).or(filled(v.label)).or(filled(v.uic_code)).unwrap_or_default(),
            model: v.vehicle_model.unwrap_or_default(),
            at_stop,
            next: next.as_ref().map(|n| n.name.clone()),
            next_platform: next.as_ref().and_then(|n| n.platform.clone()),
            estimated: v.is_estimated.unwrap_or(false).then_some("operator"),
            reason: None,
            cancelled: false,
        },
        moving: Moving {
            lat: round5(lat),
            lon: round5(lon),
            heading: v.heading.map(|h| h.round() as i32),
            speed: v.speed.map(|s| (s * 3.6).round() as i32),
            calc_speed: None,
            delay: v.next_stop.as_ref().and_then(|n| n.arrival_delay),
            next_at: next.and_then(|n| n.ra.or(n.sa)),
            ts: v.last_updated,
        },
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct End { pub name: String, pub lat: f64, pub lon: f64, pub platform: Option<String> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ride {
    #[serde(flatten)]
    pub naming: Naming,
    pub trip_id: String,
    pub day: Option<String>,
    pub dest: String,
    pub live: bool,
    pub sched_start: i64,
    pub sched_end: i64,
    pub cancelled: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Leg {
    pub transit: bool,
    pub start: i64,
    pub end: i64,
    pub distance: i64,
    pub from: End,
    pub to: End,
    pub shape: Vec<Point>,
    #[serde(flatten)]
    pub ride: Option<Ride>,
}

pub fn leg(l: raw::Leg) -> Leg {
    let end = |p: raw::Place| End { name: p.name.unwrap_or_default(), lat: p.lat, lon: p.lon, platform: p.stop.and_then(|s| s.platform_code).filter(|p| !p.is_empty()) };
    let (start, stop) = ((l.start_time / 1000.0).round() as i64, (l.end_time / 1000.0).round() as i64);
    let live = l.real_time.unwrap_or(false);
    let late = |d: Option<f64>| if live { d.unwrap_or(0.0) as i64 } else { 0 };
    let ride = l.trip.filter(|_| l.transit_leg.unwrap_or(false)).map(|t| Ride {
        naming: naming(&t),
        dest: l.headsign.filter(|h| !h.is_empty()).or(t.trip_headsign).unwrap_or_default(),
        trip_id: t.gtfs_id.unwrap_or_default(),
        day: l.service_date,
        live,
        sched_start: start - late(l.departure_delay),
        sched_end: stop - late(l.arrival_delay),
        cancelled: l.realtime_state.as_deref() == Some("CANCELED"),
        reason: None,
    });
    Leg {
        transit: ride.is_some(), start, end: stop, distance: l.distance.unwrap_or(0.0).round() as i64, from: end(l.from), to: end(l.to),
        shape: l.leg_geometry.and_then(|g| g.points).map(|p| decode_polyline(&p)).unwrap_or_default(), ride,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn from<T: serde::de::DeserializeOwned>(v: serde_json::Value) -> T {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn service_days() {
        let day = Day::parse("2026-12-23").unwrap();
        assert_eq!(Day::of_service(1797980400), day); // local midnight (MÁV)
        assert_eq!(Day::of_service(1797984000), day); // UTC midnight (BKK)
        assert_eq!(day.start(), 1797980400);
        let utc = |y, m, d, h| Utc.with_ymd_and_hms(y, m, d, h, 0, 0).unwrap().timestamp();
        assert_eq!(Day::of_service(utc(2026, 7, 14, 22)).to_string(), "2026-07-15");
        assert_eq!(Day::parse("2026-07-15").unwrap().start(), utc(2026, 7, 14, 22));
        assert_eq!(Day::parse("2026-10-25").unwrap().start(), utc(2026, 10, 24, 23)); // clocks go back
        assert_eq!(local_time(1797980400), "00:00");
    }

    #[test]
    fn stop_times() {
        let s = |live: bool, state: &str| stop_time(&from(json!({ "serviceDay": 1797980400, "scheduledArrival": 90000, "scheduledDeparture": 90060, "realtimeArrival": 90300, "realtimeDeparture": 90360,
            "realtime": live, "realtimeState": state, "stop": { "gtfsId": "1:x", "name": "A", "platformCode": "7" } })));
        let live = s(true, "MODIFIED");
        assert_eq!(live.rd.unwrap() - live.sd.unwrap(), 300);
        assert_eq!(live.sa, Some(1797980400 + 90000)); // after midnight
        assert_eq!(live.platform.as_deref(), Some("7"));
        assert_eq!(s(false, "SCHEDULED").rd, None);
        assert!(s(true, "CANCELED").cancelled);
    }

    #[test]
    fn line_names_and_colours() {
        let n = |long: Option<&str>, short: &str| naming(&from(json!({ "tripNumber": "99", "route": { "mode": "RAIL", "shortName": short, "longName": long, "color": "FEFEFE", "textColor": "274F96" } })));
        let glyph = "<span class=\"MNR2007\">&#484;</span>";
        assert_eq!(n(Some("S21"), glyph).line, "S21");
        assert_eq!(n(Some("IC TOKAJ"), glyph).line, "IC");
        assert_eq!(n(Some("Sz 32610/32612"), glyph).line, "Sz");
        assert_eq!(n(Some("1A"), glyph).line, "1A");
        assert_eq!(n(None, glyph).line, "99");
        assert_eq!(n(None, "7E").line, "7E");
        assert_eq!(n(Some("S21"), glyph).color.as_deref(), Some("#274f96"));
        assert!(n(Some("Pótló 1000/1010"), glyph).replacement);
        assert_eq!(color(&Some("red;x".into())), None);
    }

    #[test]
    fn notices() {
        let a = |v| alert(&from(v)).unwrap();
        assert_eq!(a(json!({ "alertHeaderText": "", "alertDescriptionText": "Pálya állapota miatti késés" })).kind, Kind::Delay);
        assert_eq!(a(json!({ "alertDescriptionText": "Pótlóbusz közlekedik.\n\nMegállói:" })).kind, Kind::Replacement);
        let gone = a(json!({ "alertDescriptionText": "Nem közlekedik.\nHatvanig pótlóbusszal utazhatnak", "entities": [{ "__typename": "Trip", "gtfsId": "1:1" }, null] }));
        assert!(gone.kind == Kind::Cancelled && gone.replacement && gone.trips.len() == 1);
        let moved = a(json!({ "alertHeaderText": "megállóáthelyezés", "alertDescriptionText": "A pótlóbusz megállója is", "entities": [{ "__typename": "Route", "shortName": "181" }] }));
        assert_eq!((moved.kind, moved.routes), (Kind::Info, vec!["181".to_owned()]));
        assert!(alert(&from(json!({ "alertHeaderText": "" }))).is_none());
        assert_eq!(clean("<p>x &amp; <b>y</b></p><ul><li>M&#369; &bad</li></ul> a < b"), "x & y\nMű &bad\na");
    }

    #[test]
    fn journey_leg_gives_back_the_planned_time() {
        let p = json!({ "name": "A", "lat": 47.0, "lon": 19.0, "stop": { "platformCode": "3" } });
        let l = leg(from(json!({ "transitLeg": true, "startTime": 1000300000i64, "endTime": 1000900000i64, "departureDelay": 300, "arrivalDelay": 240, "realTime": true, "distance": 10, "from": p, "to": p,
            "serviceDate": "2026-12-23", "trip": { "gtfsId": "1:1", "tripHeadsign": "B", "route": { "mode": "RAIL", "longName": "S21" } } })));
        let r = l.ride.unwrap();
        assert_eq!((r.sched_start, r.sched_end, l.from.platform.as_deref(), r.naming.line.as_str()), (1000000, 1000660, Some("3"), "S21"));
        assert!(!leg(from(json!({ "transitLeg": false, "startTime": 0, "endTime": 60000, "distance": 80.4, "from": p, "to": p }))).transit);
    }
}
