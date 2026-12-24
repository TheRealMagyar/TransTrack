import SwiftUI

struct AlertsScreen: View {
    @Environment(AppState.self) private var app
    var body: some View {
        NavigationStack {
            Live<Alerts, _>(command: "alerts", every: 60) { all in
                List {
                    ForEach(all.groups, id: \.kind) { g in
                        Section("\(g.title) (\(g.items.count))") {
                            ForEach(g.items, id: \.key) { a in
                                VStack(alignment: .leading, spacing: 6) {
                                    ForEach(a.trips, id: \.self) { t in Button(t.text) { app.show(.trip(id: t.id, day: "", vehicle: ""), over: false) }.buttonStyle(.borderless).fontWeight(.semibold) }
                                    if a.text.isEmpty { Text(a.title) } else { DisclosureGroup(a.title) { MoreText(text: a.text, url: a.url) } }
                                    if !a.sub.isEmpty { Text(a.sub).font(.footnote).foregroundStyle(.secondary) }
                                }
                            }
                        }
                    }
                }.overlay { if all.groups.isEmpty { ContentUnavailableView(say("Nincs közzétett zavar"), systemImage: "checkmark.circle") } }
            }.navigationTitle(say("Zavarok")).languageMenu()
        }
    }
}

struct StatsScreen: View {
    var body: some View {
        NavigationStack {
            Live<Stats, _>(command: "stats", every: 10) { s in
                List {
                    Section {
                        HStack(alignment: .firstTextBaseline) { big(s.total, say("jármű úton")); big("\(s.share)%", say("5 percen belül pontos")) }
                    }
                    Section {
                        ForEach(s.modes, id: \.badge.mode) { m in
                            HStack(spacing: 12) {
                                ModeIcon(badge: m.badge)
                                VStack(alignment: .leading) { Text(m.badge.text).fontWeight(.semibold); Text(m.sub).font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8) }
                                Spacer()
                                VStack(alignment: .trailing) { Text(m.count).fontWeight(.semibold); if m.share >= 0 { Text(say("{}% pontos", m.share)).font(.footnote).foregroundStyle(.secondary) } }
                            }.monospacedDigit()
                        }
                    } header: { Text(say("Járműtípusok")) } footer: { Text(say("Az átlagsebesség csak a mozgó járművekre vonatkozik. A metrók helyét a menetrend adja.")) }
                    if !s.reasons.isEmpty { Section(say("Miért késnek a vonatok?")) { ForEach(s.reasons, id: \.name) { LabeledContent($0.name, value: $0.value) } } }
                    Section(say("Leggyorsabb")) { ForEach(s.fastest, id: \.key) { RowView(row: $0) } }
                    Section(say("Legtöbbet késik")) { ForEach(s.latest, id: \.key) { RowView(row: $0) } }
                }
            }.navigationTitle(say("Az ország most")).languageMenu()
        }
    }
    private func big(_ value: String, _ name: String) -> some View {
        VStack(alignment: .leading) { Text(value).font(.system(.largeTitle, design: .rounded, weight: .heavy)).monospacedDigit().contentTransition(.numericText()); Text(name).font(.footnote).foregroundStyle(.secondary) }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Results of a search that waits until the typing pauses.
private struct Results<Content: View>: View {
    @Environment(MapPage.self) private var page
    let command, text: String
    @ViewBuilder let content: (Found) -> Content
    @State private var found: Found?
    @State private var problem: String?

    var body: some View {
        Group {
            if text.count < 2 { ContentUnavailableView(command == "places" ? say("Állomás vagy megálló") : say("Állomás, megálló vagy járat"), systemImage: "magnifyingglass", description: Text(say("Írj be legalább két betűt."))) } else if let problem { ContentUnavailableView(say("Nem sikerült a keresés"), systemImage: "wifi.exclamationmark", description: Text(problem)) } else if let found {
                if found.stops.isEmpty, found.rows?.isEmpty ?? true { ContentUnavailableView(say("Nincs találat erre: „{}”.", text), systemImage: "magnifyingglass") } else { List { content(found) } }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task(id: "\(text) \(Words.shared.language)") {
            guard text.count >= 2 else { found = nil; return }
            do {
                try await Task.sleep(for: .milliseconds(350))
                let f: Found = try await page.ask(command, ["q": text])
                if !Task.isCancelled { found = f; problem = nil }
            } catch { if !Task.isCancelled { problem = error.localizedDescription } }
        }
    }
}
private struct StopRow: View {
    let stop: FoundStop
    var body: some View {
        HStack(spacing: 12) {
            HStack(spacing: -9) { ForEach(stop.modes, id: \.self) { ModeIcon(badge: $0) } }.frame(minWidth: 46, alignment: .leading)
            Text(stop.name).fontWeight(.medium)
            Spacer(minLength: 0)
        }.contentShape(.rect)
    }
}

struct SearchScreen: View {
    @Environment(AppState.self) private var app
    @State private var text = ""
    var body: some View {
        NavigationStack {
            Results(command: "search", text: text.trimmingCharacters(in: .whitespaces)) { f in
                let stops = Section(say("Megállók")) { ForEach(f.stops, id: \.id) { s in Button { app.show(.board(id: s.id), over: false) } label: { StopRow(stop: s) }.buttonStyle(.plain) } }
                let cars = Section(say("Járművek")) { ForEach(f.rows ?? [], id: \.key) { RowView(row: $0) } }
                if f.stopsFirst == true { stops; if f.rows?.isEmpty == false { cars } } else { if f.rows?.isEmpty == false { cars }; if !f.stops.isEmpty { stops } }
            }.navigationTitle(say("Keresés")).searchable(text: $text, prompt: say("Állomás, megálló vagy járat")).autocorrectionDisabled()
        }
    }
}

struct PlanScreen: View {
    @Environment(AppState.self) private var app
    @AppStorage("from") private var fromData = Data()
    @AppStorage("to") private var toData = Data()
    @AppStorage("direct") private var direct = false
    @State private var at: Date?
    @State private var picking: End?
    enum End: Identifiable { case from, to
        var id: Self { self }
        @MainActor var name: String { self == .from ? say("Honnan") : say("Hová") }
    }

    private func place(_ d: Data) -> Place? { try? JSONDecoder().decode(Place.self, from: d) }
    private var from: Place? { place(fromData) }
    private var to: Place? { place(toData) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        VStack(alignment: .leading, spacing: 0) { field(.from, from); Divider(); field(.to, to) }
                        Button(say("Irány megfordítása"), systemImage: "arrow.up.arrow.down") { (fromData, toData) = (toData, fromData) }.labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle)
                    }
                    Toggle(say("Csak átszállás nélkül"), isOn: $direct)
                    Toggle(say("Indulás most"), isOn: Binding { at == nil } set: { at = $0 ? nil : .now })
                    if at != nil { DatePicker(say("Indulás"), selection: Binding { at ?? .now } set: { at = $0 }).environment(\.timeZone, TimeZone(identifier: "Europe/Budapest")!) }
                }
                if let from, let to { Answers(from: from, to: to, at: at, direct: direct).id([fromData, toData, Data("\(direct)\(at?.timeIntervalSince1970 ?? 0)".utf8)]) } else {
                    Section { Text(say("Add meg, honnan hová mennél. A térképen csak azok a járművek maradnak, amelyek odavisznek.")).foregroundStyle(.secondary) }
                }
            }.navigationTitle(say("Útvonal")).languageMenu()
        }
        .sheet(item: $picking) { end in
            PlacePicker(title: end.name, here: end == .from) { p in
                let data = (try? JSONEncoder().encode(p)) ?? Data()
                if end == .from { fromData = data } else { toData = data }
            }
        }
    }
    private func field(_ end: End, _ p: Place?) -> some View {
        Button { picking = end } label: {
            HStack { Text(end.name).foregroundStyle(.secondary).frame(width: 66, alignment: .leading); Text(p?.name ?? say("Válassz megállót")).fontWeight(p == nil ? .regular : .semibold).foregroundStyle(p == nil ? .secondary : .primary); Spacer(minLength: 0) }.frame(minHeight: 44).contentShape(.rect)
        }.buttonStyle(.plain)
    }

    private struct Answers: View {
        let from, to: Place, at: Date?, direct: Bool
        var body: some View {
            Live<Plan, _>(command: "plan", args: ["from": from.json, "to": to.json, "direct": direct, "at": at.map { Int($0.timeIntervalSince1970) } ?? NSNull()], every: 20) { plan in
                if plan.items.isEmpty { Section { Text(plan.empty).foregroundStyle(.secondary) } } else {
                    ForEach(Array(plan.items.enumerated()), id: \.element.key) { i, j in Section(i == 0 ? plan.hint : "") { JourneyView(journey: j, name: "\(from.name) → \(to.name)") } }
                }
                ForEach(Array(plan.underway.enumerated()), id: \.element.key) { i, j in Section(i == 0 ? say("Már úton vannak oda") : "") { JourneyView(journey: j, name: "\(from.name) → \(to.name)") } }
            }
        }
    }
}

private struct JourneyView: View {
    @Environment(AppState.self) private var app
    let journey: Journey, name: String
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(journey.time).font(.system(.title3, design: .rounded, weight: .bold)).monospacedDigit()
            Spacer()
            Text("\(journey.duration), \(journey.changes)").font(.footnote).foregroundStyle(.secondary)
        }
        ForEach(journey.legs, id: \.key) { l in
            if let walk = l.walk { Label(walk, systemImage: "figure.walk").font(.footnote).foregroundStyle(.secondary) } else if let badge = l.badge {
                Button { app.show(.trip(id: l.id, day: l.day ?? "", vehicle: ""), over: false) } label: {
                    HStack(alignment: .top, spacing: 12) {
                        LineBadge(badge: badge)
                        VStack(alignment: .leading, spacing: 5) {
                            end(l.start, l.from, l.fromPlatform)
                            end(l.end, l.to, l.toPlatform)
                            Text(l.sub ?? "").font(.footnote).foregroundStyle(.secondary)
                            HStack { if let d = l.delay { Text(d.text).foregroundStyle(d.tone == .plain ? .secondary : d.tone.color).fontWeight(.medium) }; if let f = l.flag, !f.isEmpty { Flag(text: f) } }.font(.footnote)
                            Text(l.where ?? "").font(.footnote).foregroundStyle(.secondary)
                        }
                    }.contentShape(.rect)
                }.buttonStyle(.plain)
            }
        }
        Button(say("Mutasd a térképen"), systemImage: "map") { app.showJourney(journey.key, named: name) }.fontWeight(.medium)
    }
    private func end(_ time: String?, _ stop: String?, _ platform: String?) -> some View {
        HStack { Text(time ?? "").fontWeight(.bold).monospacedDigit(); Text(stop ?? ""); Spacer(minLength: 0); if let platform, !platform.isEmpty { PlatformSign(text: platform) } }
    }
}

private struct PlacePicker: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    let title: String, here: Bool, pick: (Place) -> Void
    @State private var text = ""
    @State private var searching = true

    var body: some View {
        NavigationStack {
            Results(command: "places", text: text.trimmingCharacters(in: .whitespaces)) { f in
                ForEach(f.stops, id: \.id) { s in Button { pick(s.place); dismiss() } label: { StopRow(stop: s) }.buttonStyle(.plain) }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .searchable(text: $text, isPresented: $searching, prompt: say("Állomás vagy megálló")).autocorrectionDisabled()
            // While one is typing the buttons above it, one's own place among them, must stay.
            .searchPresentationToolbarBehavior(.avoidHidingContent)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(say("Bezárás"), systemImage: "xmark") { dismiss() } }
                if here {
                    ToolbarItem(placement: .primaryAction) {
                        Button(say("Jelenlegi helyem"), systemImage: "location.fill") { Task { if let l = await app.whereAmI() { pick(Place(name: say("Jelenlegi helyem"), lat: l.coordinate.latitude, lon: l.coordinate.longitude)); dismiss() } } }.disabled(app.locating)
                    }
                }
            }
        }
    }
}
