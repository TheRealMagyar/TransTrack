import SwiftUI

// What the map page (web/app.js) answers. Every text arrives ready to print.

struct Badge: Decodable, Hashable { let text, color, ink, mode: String }
struct Mark: Decodable, Hashable { let text: String; let tone: Tone }
enum Tone: String, Decodable { case late, warn, ok, plain
    var color: Color { switch self { case .late: .red; case .warn: .orange; case .ok: .green; case .plain: .primary } }
}
struct Notice: Decodable, Hashable { let title, text, url: String }
struct Pair: Decodable, Hashable { let name, value: String }

struct Row: Decodable, Identifiable {
    let key, id, day: String
    let vehicle: String?
    let badge: Badge
    let title, flag, sub: String
    let delay: Mark?
    let end, time, was, platform: String?
    let late: Bool?
}
struct VehicleList: Decodable { let rows: [Row]; let total: Int; let note: String }

struct Board: Decodable { let name: String; let alerts: [Notice]; let rows: [Row] }

struct Trip: Decodable {
    struct Big: Decodable { let value, name: String; let tone: Tone }
    struct Stop: Decodable { let key, id, name, time, was, platform: String; let late, past, next, gone: Bool }
    let id, vehicle, kind, from, to, age, atStop: String
    let badge: Badge
    let replacement, cancelled, live, deep: Bool
    let big: [Big]
    let done, ts: Double
    let alerts: [Notice]
    let facts: [Pair]
    let stops: [Stop]
}

struct Alerts: Decodable {
    struct Group: Decodable { let kind, title: String; let items: [Item] }
    struct Item: Decodable { let key, title, text, url, sub: String; let trips: [Ref] }
    struct Ref: Decodable, Hashable { let id, text: String }
    let groups: [Group]
}

struct Stats: Decodable {
    struct Mode: Decodable { let badge: Badge; let count, sub: String; let share: Int }
    let total: String
    let share: Int
    let modes: [Mode]
    let reasons: [Pair]
    let fastest, latest: [Row]
}

struct Place: Codable, Hashable {
    var id: String?
    let name: String
    let lat, lon: Double
    var json: [String: Any] { ["name": name, "lat": lat, "lon": lon] }
}
struct FoundStop: Decodable { let id, name: String; let lat, lon: Double; let modes: [Badge]
    var place: Place { Place(id: id, name: name, lat: lat, lon: lon) }
}
struct Found: Decodable { let stops: [FoundStop]; let rows: [Row]?; let stopsFirst: Bool? }

struct Journey: Decodable {
    struct Leg: Decodable {
        let key, id: String
        let walk, day, start, end, from, to, fromPlatform, toPlatform, sub, flag, `where`: String?
        let badge: Badge?
        let delay: Mark?
    }
    let key, time, duration, changes: String
    let legs: [Leg]
}
struct Plan: Decodable { let items, underway: [Journey]; let hint, empty: String }

struct ModeSwitch: Decodable { let badge: Badge; let on: Bool }
struct Modes: Decodable { let modes: [ModeSwitch] }
struct Nothing: Decodable {}
