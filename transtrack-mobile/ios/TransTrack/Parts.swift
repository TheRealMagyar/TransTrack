import SwiftUI

extension Color {
    /// "#rrggbb", as the page sends it.
    init(hex: String) {
        let n = Int(hex.dropFirst(), radix: 16) ?? 0x0a3fa8
        self.init(red: Double(n >> 16 & 255) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255)
    }
}

struct ModeIcon: View {
    let badge: Badge
    var size = 30.0
    private var symbol: String {
        switch badge.mode {
        case "train": "train.side.front.car"
        case "hev": "tram.fill"
        case "metro": "tram.fill.tunnel"
        case "tram": "lightrail.fill"
        case "trolley": "bolt.fill"
        case "coach": "bus.doubledecker.fill"
        case "ferry": "ferry.fill"
        default: "bus.fill"
        }
    }
    var body: some View {
        Image(systemName: symbol).font(.system(size: size * 0.48, weight: .semibold)).foregroundStyle(Color(hex: badge.ink)).frame(width: size, height: size).background(Color(hex: badge.color), in: .circle).accessibilityHidden(true)
    }
}

struct LineBadge: View {
    let badge: Badge
    var body: some View {
        Text(badge.text).font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.6).foregroundStyle(Color(hex: badge.ink))
            .padding(.horizontal, 7).frame(minWidth: 46, maxWidth: 84, minHeight: 30).fixedSize(horizontal: true, vertical: false).background(Color(hex: badge.color), in: .rect(cornerRadius: 9))
    }
}

struct PlatformSign: View {
    let text: String
    var body: some View {
        Text(text).font(.footnote.bold()).foregroundStyle(.white).padding(.horizontal, 7).frame(minWidth: 28, minHeight: 25).background(Color(hex: "#0a3fa8"), in: .rect(cornerRadius: 7)).accessibilityLabel(say("Vágány: {}", text))
    }
}

struct Flag: View {
    let text: String
    var body: some View { Text(text).font(.caption.bold()).foregroundStyle(.white).padding(.horizontal, 7).padding(.vertical, 2).background(.red, in: .rect(cornerRadius: 6)) }
}

/// A clock time with the timetable's own struck out next to it when they differ.
struct ClockTime: View {
    let time, was: String, late: Bool
    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(time).fontWeight(.semibold).foregroundStyle(late ? .red : .primary)
            if !was.isEmpty { Text(was).font(.caption).strikethrough().foregroundStyle(.soft).accessibilityLabel(say("menetrend szerint {}", was)) }
        }.monospacedDigit()
    }
}

struct RowView: View {
    @Environment(AppState.self) private var app
    let row: Row
    var body: some View {
        Button { app.show(row) } label: {
            HStack(spacing: 12) {
                LineBadge(badge: row.badge)
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).font(.body.weight(.semibold)).lineLimit(2).truncationMode(.middle)
                    if !row.flag.isEmpty { Flag(text: row.flag) }
                    if !row.sub.isEmpty { Text(row.sub).font(.footnote).foregroundStyle(.soft) }
                }.multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 2) {
                    if let time = row.time { ClockTime(time: time, was: row.was ?? "", late: row.late ?? false) }
                    if let d = row.delay { Text(d.text).font(.footnote.weight(.semibold)).foregroundStyle(d.tone.color) }
                    if let end = row.end, !end.isEmpty { Text(end).font(.footnote).foregroundStyle(.soft) }
                }.monospacedDigit()
                if let p = row.platform, !p.isEmpty { PlatformSign(text: p) }
            }.contentShape(.rect)
        }.buttonStyle(.plain)
    }
}

struct NoticeView: View {
    let notice: Notice
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if notice.text.isEmpty { Label(notice.title, systemImage: "exclamationmark.triangle.fill").fontWeight(.medium) } else {
                DisclosureGroup { MoreText(text: notice.text, url: notice.url) } label: { Label(notice.title, systemImage: "exclamationmark.triangle.fill").fontWeight(.medium).multilineTextAlignment(.leading) }
            }
            if notice.text.isEmpty, let url = URL(string: notice.url), url.scheme == "https" { Link(say("Részletek"), destination: url) }
        }
        .font(.subheadline).foregroundStyle(.primary).padding(12).frame(maxWidth: .infinity, alignment: .leading).background(.orange.opacity(0.16), in: .rect(cornerRadius: 14))
    }
}
struct MoreText: View {
    let text, url: String
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).textSelection(.enabled)
            if let url = URL(string: url), url.scheme == "https" { Link(say("Részletek"), destination: url) }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
    }
}

/// Asks the page for something now, and again every few seconds while it is on screen.
/// A failed refresh keeps what is already there.
struct Live<T: Decodable, Content: View>: View {
    @Environment(MapPage.self) private var page
    let command: String
    var args: [String: Any] = [:]
    /// Tells the page that the map should turn to this.
    var lead = false
    var every = 5.0
    @ViewBuilder let content: (T) -> Content
    @State private var value: T?
    @State private var problem: String?
    @State private var attempt = 0

    var body: some View {
        Group {
            if let value { content(value) } else if let problem {
                ContentUnavailableView { Label(say("Nem sikerült betölteni"), systemImage: "wifi.exclamationmark") } description: { Text(problem) } actions: { Button(say("Újra")) { self.problem = nil; attempt += 1 }.buttonStyle(.glass) }
            } else { ProgressView(say("Betöltés…")).frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task(id: "\(attempt) \(Words.shared.language)") {
            var fresh = lead && value == nil
            while !Task.isCancelled {
                do {
                    value = try await page.ask(command, args.merging(fresh ? ["fresh": true] : [:]) { $1 })
                    fresh = false
                } catch { if value == nil { problem = error.localizedDescription; return } }
                try? await Task.sleep(for: .seconds(every))
            }
        }
    }
}

extension ShapeStyle where Self == Color {
    /// Small secondary text on glass. The system's own secondary grey drops below 3:1 contrast over the map.
    static var soft: Color { .primary.opacity(0.68) }
}
