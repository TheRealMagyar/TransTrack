import SwiftUI

/// The glass sheet over the map: the vehicles in view, one trip, or the departures of a stop.
struct SheetView: View {
    @Environment(AppState.self) private var app
    @Environment(MapPage.self) private var page

    var body: some View {
        Group {
            switch app.stack.last {
            case .list?: Live<VehicleList, _>(command: "list") { ListPage(list: $0) }
            case .trip(let id, let day, let vehicle)?: Live<Trip, _>(command: "trip", args: ["id": id, "day": day, "vehicle": vehicle], lead: true) { TripPage(trip: $0) }
            case .board(let id)?: Live<Board, _>(command: "board", args: ["id": id], lead: true, every: 15) { BoardPage(board: $0) }
            case nil: Color.clear
            }
        }
        .id(app.stack.last)
        .onGeometryChange(for: Double.self) { $0.size.height + $0.safeAreaInsets.bottom } action: { height in if app.sheet { page.setInset(bottom: height + 12) } }
    }
}

private struct Header<Title: View>: View {
    @Environment(AppState.self) private var app
    @ViewBuilder let title: Title
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            if app.stack.count > 1 {
                Button(say("Vissza"), systemImage: "chevron.left") { app.back() }.labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
            }
            title.frame(maxWidth: .infinity, alignment: .leading)
            Button(say("Bezárás"), systemImage: "xmark") { app.sheet = false }.labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
        }.padding(.horizontal, 18).padding(.top, 22)
    }
}

private struct ListPage: View {
    let list: VehicleList
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(list.rows, id: \.key) { r in RowView(row: r).padding(.vertical, 9).padding(.horizontal, 18); Divider().padding(.leading, 76) }
                if !list.note.isEmpty { Text(list.note).foregroundStyle(.soft).padding(18) }
            }
        }.safeAreaBar(edge: .top) { Header { VStack(alignment: .leading) { Text(say("A térképen")).font(.title2.bold()); Text(say("{} jármű, a legnagyobb késéssel elöl", list.total)).font(.subheadline).foregroundStyle(.soft) } }.padding(.bottom, 8) }
    }
}

private struct BoardPage: View {
    let board: Board
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(board.alerts, id: \.self) { NoticeView(notice: $0).padding(.horizontal, 18).padding(.bottom, 8) }
                ForEach(board.rows, id: \.key) { r in RowView(row: r).padding(.vertical, 9).padding(.horizontal, 18); Divider().padding(.leading, 76) }
                if board.rows.isEmpty { Text(say("A következő órákban nincs indulás.")).foregroundStyle(.soft).padding(18) }
            }
        }.safeAreaBar(edge: .top) { Header { VStack(alignment: .leading) { Text(board.name).font(.title2.bold()); Text(say("Következő indulások")).font(.subheadline).foregroundStyle(.soft) } }.padding(.bottom, 8) }
    }
}

private struct TripPage: View {
    @Environment(AppState.self) private var app
    @Environment(MapPage.self) private var page
    let trip: Trip
    private var color: Color { Color(hex: trip.badge.color) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if !trip.big.isEmpty {
                    HStack(alignment: .top) {
                        ForEach(trip.big, id: \.name) { b in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(b.value).font(.system(.title, design: .rounded, weight: .heavy)).foregroundStyle(b.tone.color).contentTransition(.numericText())
                                Text(b.name).font(.caption).foregroundStyle(.soft)
                            }.frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
                        }
                    }.monospacedDigit()
                }
                if trip.live { focusButtons }
                if !trip.cancelled { ProgressView(value: trip.done).tint(color).accessibilityLabel(say("Megtett út")) }
                VStack(alignment: .leading, spacing: 4) {
                    if !trip.age.isEmpty { Age(text: trip.age, ts: trip.ts) }
                    if !trip.atStop.isEmpty { Text(say("Megállóban: {}", trip.atStop)) }
                }.font(.subheadline)
                ForEach(trip.alerts, id: \.self) { NoticeView(notice: $0) }
                stops
                Grid(alignment: .topLeading, horizontalSpacing: 16, verticalSpacing: 8) {
                    ForEach(trip.facts, id: \.name) { f in GridRow { Text(f.name).foregroundStyle(.soft); Text(f.value).fontWeight(.medium).textSelection(.enabled) } }
                }.font(.subheadline)
            }.padding(.horizontal, 18).padding(.vertical, 6).animation(.default, value: trip.ts)
        }
        .safeAreaBar(edge: .top) {
            Header {
                VStack(alignment: .leading, spacing: 5) {
                    HStack { LineBadge(badge: trip.badge); Text(trip.kind).font(.subheadline).foregroundStyle(.soft).lineLimit(1) }
                    Text(trip.to).font(.title2.bold()).lineLimit(2)
                    if !trip.from.isEmpty { Text(say("Innen: {}", trip.from)).font(.subheadline).foregroundStyle(.soft).lineLimit(1) }
                    if trip.replacement { Flag(text: say("Pótlóbusz")) }
                    if trip.cancelled { Flag(text: say("Nem közlekedik")) }
                }
            }.padding(.bottom, 10)
        }
    }

    private var focusButtons: some View {
        HStack(spacing: 10) {
            focusButton("flat", say("Fókusz"), "scope")
            if trip.deep { focusButton("deep", "3D", "cube.fill") }
        }.controlSize(.large)
    }
    @ViewBuilder private func focusButton(_ mode: String, _ name: String, _ symbol: String) -> some View {
        let on = page.focus.mode == mode, button = Button { app.focus(on ? "" : mode) } label: { Label(name, systemImage: symbol).fontWeight(.semibold).frame(maxWidth: .infinity) }
        // The one in use is filled; tinted glass is kept for what is active.
        if on { button.buttonStyle(.glassProminent).accessibilityAddTraits(.isSelected) } else { button.buttonStyle(.glass) }
    }

    private var stops: some View {
        VStack(spacing: 0) {
            ForEach(Array(trip.stops.enumerated()), id: \.element.key) { i, s in
                Button { if !s.id.isEmpty { app.show(.board(id: s.id)) } } label: {
                    HStack(spacing: 12) {
                        ClockTime(time: s.time, was: s.was, late: s.late && !s.past).opacity(s.past ? 0.5 : 1).frame(width: 50, alignment: .trailing)
                        ZStack {
                            VStack(spacing: 0) {
                                Rectangle().fill(i == 0 ? .clear : s.past || s.next ? Color.secondary.opacity(0.35) : color)
                                Rectangle().fill(i == trip.stops.count - 1 ? .clear : s.past ? Color.secondary.opacity(0.35) : color)
                            }.frame(width: 4)
                            Circle().fill(s.next ? AnyShapeStyle(color) : AnyShapeStyle(.background)).stroke(s.past ? Color.secondary.opacity(0.6) : color, lineWidth: 3).frame(width: 13, height: 13)
                        }.frame(width: 14)
                        Text(s.name).fontWeight(s.next ? .bold : .regular).strikethrough(s.gone).multilineTextAlignment(.leading).padding(.vertical, 6)
                        Spacer(minLength: 0)
                        if s.gone, !trip.cancelled { Flag(text: say("kimarad")) }
                        if !s.platform.isEmpty { Text(s.platform).font(.footnote.weight(.semibold)).foregroundStyle(.soft).opacity(s.past ? 0.6 : 1) }
                    }.foregroundStyle(s.past ? .secondary : .primary).frame(minHeight: 46).contentShape(.rect)
                }.buttonStyle(.plain)
            }
        }
    }
}

/// How old the position is, counted on every second.
private struct Age: View {
    let text: String, ts: Double
    var body: some View {
        if ts == 0 { Text(text).foregroundStyle(.soft) } else {
            TimelineView(.periodic(from: .now, by: 1)) { c in
                let s = max(0, Int(c.date.timeIntervalSince1970 - ts))
                HStack(spacing: 4) {
                    Text("\(text):").foregroundStyle(.soft)
                    Text(s < 120 ? say("{} másodperces", s) : s < 7200 ? say("{} perces", s / 60) : say("{} órás", s / 3600)).fontWeight(.semibold).foregroundStyle(s > 60 ? .orange : .green)
                }.monospacedDigit()
            }
        }
    }
}
