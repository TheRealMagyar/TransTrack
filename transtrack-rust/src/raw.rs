//! Answers of the MÁVPlusz GraphQL server. Every field may be missing or null.
use serde::Deserialize;

macro_rules! raw {
    ($($name:ident { $($field:ident: $ty:ty),* $(,)? })*) => { $(
        #[derive(Debug, Default, Deserialize)]
        #[serde(rename_all = "camelCase", default)]
        pub struct $name { $(pub $field: Option<$ty>),* }
    )* };
}

raw! {
    Agency { name: String }
    Route { short_name: String, long_name: String, desc: String, mode: String, color: String, text_color: String, agency: Agency, patterns: Vec<Pattern> }
    Trip {
        gtfs_id: String, trip_short_name: String, trip_number: String, train_category_name: String, trip_headsign: String, route: Route,
        wheelchair_accessible: String, bikes_allowed: String, alerts: Vec<Alert>, trip_geometry: Geometry, occupancy: Occupancy,
        info_services: Vec<Service>, stoptimes_for_date: Vec<StopTime>,
    }
    Geometry { points: String }
    Occupancy { occupancy_status: String }
    Service { name: String }
    Stop { gtfs_id: String, name: String, lat: f64, lon: f64, platform_code: String, vehicle_mode: String, parent_station: Parent }
    Parent { gtfs_id: String, name: String }
    StopTime {
        service_day: i64, scheduled_arrival: i64, realtime_arrival: i64, scheduled_departure: i64, realtime_departure: i64, arrival_delay: i32,
        realtime: bool, realtime_state: String, headsign: String, stop: Stop, trip: Trip,
    }
    Relationship { status: String, stop: Stop }
    Vehicle {
        vehicle_id: String, label: String, license_plate: String, vehicle_model: String, uic_code: String, lat: f64, lon: f64, heading: f64, speed: f64,
        last_updated: i64, is_estimated: bool, stop_relationship: Relationship, prev_or_current_stop: StopTime, next_stop: StopTime, trip: Trip,
    }
    Alert {
        id: String, alert_header_text: String, alert_description_text: String, alert_url: String, effective_start_date: i64, effective_end_date: i64,
        entities: Vec<Option<Entity>>,
    }
    Pattern { headsign: String, pattern_geometry: Geometry, stops: Vec<Stop>, trips_for_date: Vec<Trip> }
    Board { name: String, lat: f64, lon: f64, alerts: Vec<Alert>, stoptimes_without_patterns: Vec<StopTime> }
    Itinerary { duration: i64, number_of_transfers: i64, legs: Vec<Leg> }
    Plan { itineraries: Vec<Itinerary> }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Entity {
    #[serde(rename = "__typename")]
    pub typename: String,
    pub gtfs_id: Option<String>,
    pub trip_short_name: Option<String>,
    pub trip_headsign: Option<String>,
    pub short_name: Option<String>,
    pub route: Option<Route>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Place { pub name: Option<String>, pub lat: f64, pub lon: f64, pub stop: Option<Stop> }

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Leg {
    pub transit_leg: Option<bool>,
    pub start_time: f64,
    pub end_time: f64,
    pub departure_delay: Option<f64>,
    pub arrival_delay: Option<f64>,
    pub real_time: Option<bool>,
    pub realtime_state: Option<String>,
    pub headsign: Option<String>,
    pub distance: Option<f64>,
    pub service_date: Option<String>,
    pub from: Place,
    pub to: Place,
    pub leg_geometry: Option<Geometry>,
    pub trip: Option<Trip>,
}
