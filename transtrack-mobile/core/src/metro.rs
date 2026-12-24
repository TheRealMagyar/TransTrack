//! Metro trains placed by timetable: where each one should be at a moment, along the real track geometry.
use crate::geo::{cumulative, point_at, stop_distances};
use crate::model::{now, round5, About, Day, Moving, Vehicle};
use crate::source::{metro_timetable, MetroPattern};
use std::time::{Duration, Instant};

struct Track { pattern: MetroPattern, cum: Vec<f64>, dist: Vec<f64> }
struct Loaded { day: Day, tracks: Vec<Track>, until: Instant }

#[derive(Default)]
pub struct Metro { days: Vec<Loaded> }

impl Track {
    fn new(pattern: MetroPattern) -> Self {
        let cum = cumulative(&pattern.shape);
        let dist = stop_distances(&pattern.shape, &cum, pattern.stops.iter().map(|s| s.1));
        Track { pattern, cum, dist }
    }

    fn place(&self, day: Day, i: usize, at: i64) -> Option<Vehicle> {
        let (p, trip) = (&self.pattern, &self.pattern.trips[i]);
        let t = &trip.times;
        if at < t.first()?.1 || at >= t.last()?.0 {
            return None;
        }
        let k = t.partition_point(|x| x.1 <= at).clamp(1, t.len() - 1);
        let (leave, arrive) = (t[k - 1].1, t[k].0);
        let part = if arrive > leave { ((at - leave) as f64 / (arrive - leave) as f64).min(1.0) } else { 1.0 };
        let (at, heading) = point_at(&p.shape, &self.cum, self.dist[k - 1] + (self.dist[k] - self.dist[k - 1]) * part);
        Some(Vehicle {
            about: About {
                id: format!("metro:{}", trip.id), naming: p.naming.clone(), trip_id: trip.id.clone(), day: Some(day), to: p.to.clone(), plate: String::new(), model: String::new(),
                at_stop: None, next: Some(p.stops[k].0.clone()), next_platform: None, estimated: Some("timetable"), reason: None, cancelled: false,
            },
            moving: Moving { lat: round5(at[0]), lon: round5(at[1]), heading: Some(heading as i32), speed: None, calc_speed: None, delay: None, next_at: Some(arrive), ts: None },
        })
    }
}

impl Metro {
    async fn load(&mut self, day: Day) {
        let have = self.days.iter().position(|d| d.day == day);
        if have.is_some_and(|i| self.days[i].until > Instant::now()) {
            return;
        }
        let (tracks, wait) = match metro_timetable(day).await {
            Ok(list) => (Some(list.into_iter().map(Track::new).collect()), 3600),
            Err(e) => {
                eprintln!("Metrómenetrend: {}", e.1);
                (None, 300)
            }
        };
        let until = Instant::now() + Duration::from_secs(wait);
        match have {
            Some(i) => {
                self.days[i].until = until;
                if let Some(t) = tracks {
                    self.days[i].tracks = t;
                }
            }
            None => self.days.push(Loaded { day, tracks: tracks.unwrap_or_default(), until }),
        }
    }

    /// Positions `ahead` seconds from now, so that a page gliding to them stays on time.
    pub async fn vehicles(&mut self, ahead: i64) -> Vec<Vehicle> {
        let t = now();
        let (today, yesterday) = (Day::at(t), Day::at(t - 86_400));
        self.days.retain(|d| d.day == today || d.day == yesterday);
        self.load(today).await;
        // The last trains of the evening belong to the day before.
        if Day::at(t - 4 * 3600) == yesterday {
            self.load(yesterday).await;
        }
        self.days.iter().flat_map(|d| d.tracks.iter().flat_map(move |k| (0..k.pattern.trips.len()).filter_map(move |i| k.place(d.day, i, t + ahead)))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::MetroTrip;

    #[test]
    fn between_stops_and_only_while_running() {
        let naming = crate::model::naming(&Default::default());
        let track = Track::new(MetroPattern {
            naming, to: "B".into(), shape: vec![[47.0, 19.0], [47.0, 19.1]], stops: vec![("A".into(), [47.0, 19.0]), ("B".into(), [47.0, 19.1])],
            trips: vec![MetroTrip { id: "x".into(), times: vec![(0, 0), (100, 120)] }],
        });
        let day = Day::at(0);
        assert!((track.place(day, 0, 50).unwrap().moving.lon - 19.05).abs() < 1e-4);
        assert!(track.place(day, 0, 100).is_none());
        assert!(track.place(day, 0, -1).is_none());
    }
}
