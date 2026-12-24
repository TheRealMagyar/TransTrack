import CoreLocation
import SwiftUI

@main struct TransTrackApp: App {
    @State private var app = AppState()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView().environment(app).environment(app.page)
                #if DEBUG
                .task { await app.demo(ProcessInfo.processInfo.environment["TT_SHOW"] ?? "") }
                #endif
        }
            .onChange(of: phase) { old, new in
                if new == .background { app.page.sleep() } else if new == .active { app.page.wake() }
            }
    }
}

enum Screen: Hashable { case map, plan, alerts, stats, search }
/// What the sheet over the map can show.
enum Sheet: Hashable { case list, trip(id: String, day: String, vehicle: String), board(id: String) }

@MainActor @Observable final class AppState {
    let page = MapPage()
    var screen = Screen.map
    var sheet = false { didSet { if oldValue, !sheet { closed() } } }
    var detent = PresentationDetent.medium
    private(set) var stack: [Sheet] = []
    /// The journey whose vehicles alone are on the map.
    private(set) var journey: String?
    var problem: String?

    init() {
        page.onVehicle = { [unowned self] id, day, vehicle in
            let next = Sheet.trip(id: id, day: day, vehicle: vehicle)
            // In focus the vehicle has begun its next trip: the sheet goes along with it.
            if !page.focus.mode.isEmpty, case .trip = stack.last { stack[stack.count - 1] = next } else { show(next, over: false) }
        }
        page.onStop = { [unowned self] in show(.board(id: $0)) }
    }

    /// Opens something over the map. From another page of the sheet, the way back is kept.
    func show(_ next: Sheet, over: Bool = true) {
        screen = .map
        stack = sheet && over ? stack + [next] : [next]
        if !sheet || detent == .large { detent = .medium }
        sheet = true
    }
    func show(_ row: Row) { show(.trip(id: row.id, day: row.day, vehicle: row.vehicle ?? "")) }
    func back() { if stack.count > 1 { stack.removeLast() } else { sheet = false } }

    func showJourney(_ key: String, named name: String) {
        journey = name
        sheet = false
        screen = .map
        page.tell("onMap", ["key": key, "fresh": true])
    }
    func endJourney() { journey = nil; page.tell("endPlan") }

    func focus(_ mode: String) {
        detent = mode.isEmpty ? .medium : .low
        Task {
            do { let _: Nothing = try await page.ask("focus", ["mode": mode]) } catch { problem = error.localizedDescription }
        }
    }
    private func closed() { stack = []; page.tell("clear") }

    // ---- Where the person is
    private(set) var locating = false
    func whereAmI() async -> CLLocation? {
        locating = true
        defer { locating = false }
        let session = CLServiceSession(authorization: .whenInUse), end = Date.now + 20
        defer { session.invalidate() }
        do {
            for try await u in CLLocationUpdate.liveUpdates() {
                if u.authorizationDenied || u.authorizationDeniedGlobally {
                    problem = say("A helyed meghatározásához engedélyezd a helyadatokat: Beállítások, Alkalmazások, TransTrack.")
                    return nil
                }
                if let l = u.location {
                    page.tell("me", ["lat": l.coordinate.latitude, "lon": l.coordinate.longitude])
                    return l
                }
                if Date.now > end { break }
            }
        } catch {}
        problem = say("Nem sikerült meghatározni a helyedet.")
        return nil
    }
}

#if DEBUG
extension AppState {
    /// Opens a screen by itself, so that a build machine can take its picture.
    func demo(_ name: String) async {
        guard !name.isEmpty else { return }
        for _ in 0..<60 where !page.status.live { try? await Task.sleep(for: .seconds(1)) }
        switch name {
        case "list": show(.list)
        case "plan": screen = .plan
        case "alerts": screen = .alerts
        case "stats": screen = .stats
        case "search": screen = .search
        case "board": if let f: Found = try? await page.ask("places", ["q": "Budapest-Keleti"]), let s = f.stops.first { show(.board(id: s.id)) }
        case "trip", "flat", "deep":
            guard let s: Stats = try? await page.ask("stats"), let row = s.fastest.first(where: { $0.badge.mode == "train" }) else { return }
            show(row)
            if name != "trip" { try? await Task.sleep(for: .seconds(6)); focus(name) }
        default: break
        }
    }
}
#endif

extension PresentationDetent { static let low = PresentationDetent.height(250) }

struct RootView: View {
    @Environment(AppState.self) private var app
    @Environment(MapPage.self) private var page

    var body: some View {
        @Bindable var app = app
        TabView(selection: $app.screen) {
            Tab(say("Térkép"), systemImage: "map.fill", value: .map) { MapScreen() }
            Tab(say("Útvonal"), systemImage: "arrow.triangle.turn.up.right.diamond.fill", value: .plan) { PlanScreen() }
            Tab(say("Zavarok"), systemImage: "exclamationmark.triangle.fill", value: .alerts) { AlertsScreen() }
            Tab(say("Adatok"), systemImage: "chart.bar.fill", value: .stats) { StatsScreen() }
            Tab(value: .search, role: .search) { SearchScreen() }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tabViewBottomAccessory { LiveBar() }
        .sheet(isPresented: $app.sheet) {
            SheetView()
                .presentationDetents([.low, .medium, .large], selection: $app.detent)
                .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                .presentationDragIndicator(.visible)
        }
        .alert(say("Nem sikerült"), isPresented: Binding { app.problem != nil } set: { if !$0 { app.problem = nil } }) {} message: { Text(app.problem ?? "") }
        .tint(Color.accentColor)
        .environment(\.locale, Words.shared.locale)
        .onChange(of: Words.shared.language) { page.languageChanged() }
    }
}

/// The glass strip above the tab bar: how many vehicles are live, or the journey that is on the map.
private struct LiveBar: View {
    @Environment(AppState.self) private var app
    @Environment(MapPage.self) private var page

    var body: some View {
        HStack(spacing: 10) {
            if let journey = app.journey {
                Image(systemName: "arrow.triangle.turn.up.right.diamond.fill").foregroundStyle(.tint)
                Text(journey).lineLimit(1)
                if page.status.offline { Image(systemName: "wifi.slash").foregroundStyle(.orange).accessibilityLabel(say("Offline mód")) }
                Spacer(minLength: 0)
                Button(say("Minden jármű újra"), systemImage: "xmark.circle.fill") { app.endJourney() }.labelStyle(.iconOnly).foregroundStyle(.secondary)
            } else {
                Button { app.show(.list, over: false) } label: {
                    HStack(spacing: 10) {
                        if page.status.offline { Image(systemName: "wifi.slash").foregroundStyle(.orange) } else {
                            Circle().fill(!page.status.note.isEmpty ? .orange : page.status.live ? .green : .gray).frame(width: 9, height: 9)
                        }
                        Text(page.status.text).monospacedDigit().contentTransition(.numericText())
                        Spacer(minLength: 0)
                        Image(systemName: "list.bullet").foregroundStyle(.secondary)
                    }.contentShape(.rect)
                }.buttonStyle(.plain).accessibilityHint(say("Megnyitja a térképen látható járművek listáját"))
            }
        }.font(.subheadline.weight(.semibold)).padding(.horizontal, 18)
    }
}
