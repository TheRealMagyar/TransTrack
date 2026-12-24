import SwiftUI

struct MapScreen: View {
    @Environment(AppState.self) private var app
    @Environment(MapPage.self) private var page
    @State private var modes: [ModeSwitch] = []
    @Namespace private var glass

    var body: some View {
        GeometryReader { room in
            MapSurface(page: page).ignoresSafeArea()
                .onChange(of: room.safeAreaInsets.bottom, initial: true) { _, bottom in if !app.sheet { page.setInset(bottom: bottom) } }
                .onChange(of: room.safeAreaInsets.top, initial: true) { _, top in page.setInset(top: top + 56) }
                .onChange(of: app.sheet) { _, open in if !open { page.setInset(bottom: room.safeAreaInsets.bottom) } }
        }
        .overlay(alignment: .top) {
            VStack(spacing: 10) {
                if page.focus.mode.isEmpty { if app.journey == nil { chips } } else { focusBar }
                if !page.status.note.isEmpty {
                    Label(page.status.note, systemImage: page.status.offline ? "wifi.slash" : "wifi.exclamationmark").font(.footnote.weight(.medium))
                        .padding(.horizontal, 14).padding(.vertical, 9).glassEffect(.regular, in: .rect(cornerRadius: 18)).padding(.horizontal)
                }
            }.padding(.top, 6)
        }
        .overlay(alignment: .bottomTrailing) {
            if page.focus.mode.isEmpty, !app.sheet {
                Button { Task { if let l = await app.whereAmI() { page.tell("show", ["lat": l.coordinate.latitude, "lon": l.coordinate.longitude, "zoom": 14.5]) } } } label: {
                    Image(systemName: "location.fill").font(.title3).frame(width: 30, height: 34).symbolEffect(.pulse, isActive: app.locating)
                }.buttonStyle(.glass).buttonBorderShape(.circle).padding(16).accessibilityLabel(say("Saját helyem"))
            }
        }
        .task(id: Words.shared.language) { if let m: Modes = try? await page.ask("modes") { modes = m.modes } }
    }

    /// Which kinds of vehicle are on the map.
    private var chips: some View {
        ScrollView(.horizontal) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    ForEach(modes, id: \.badge.mode) { m in
                        Button { Task { if let r: Modes = try? await page.ask("setMode", ["mode": m.badge.mode, "on": !m.on]) { withAnimation { modes = r.modes } } } } label: {
                            HStack(spacing: 7) {
                                ModeIcon(badge: m.badge, size: 28).saturation(m.on ? 1 : 0).opacity(m.on ? 1 : 0.45)
                                Text(m.badge.text).font(.subheadline.weight(.semibold)).foregroundStyle(m.on ? .primary : .secondary)
                            }.padding(.leading, 6).padding(.trailing, 13).frame(height: 40).contentShape(.capsule)
                        }.buttonStyle(.plain).glassEffect(.regular.interactive(), in: .capsule).accessibilityAddTraits(m.on ? .isSelected : [])
                    }
                }.padding(.horizontal)
            }
        }.scrollIndicators(.hidden).scrollClipDisabled().sensoryFeedback(.selection, trigger: modes.map(\.on))
    }

    private var focusBar: some View {
        GlassEffectContainer(spacing: 12) {
            HStack(spacing: 12) {
                if page.focus.loading {
                    HStack(spacing: 8) { ProgressView(); Text(say("3D nézet betöltése…")) }.font(.subheadline.weight(.semibold)).padding(.horizontal, 16).frame(height: 44)
                        .glassEffect(.regular, in: .capsule).glassEffectID("middle", in: glass)
                } else if !page.focus.following {
                    Button { page.tell("refollow") } label: { Label(say("Vissza a járműhöz"), systemImage: "scope").font(.subheadline.weight(.semibold)).frame(height: 30) }
                        .buttonStyle(.glassProminent).glassEffectID("middle", in: glass)
                }
                Spacer(minLength: 0)
                Button { app.focus("") } label: { Image(systemName: "xmark").font(.headline).frame(width: 26, height: 30) }
                    .buttonStyle(.glass).buttonBorderShape(.circle).glassEffectID("close", in: glass).accessibilityLabel(say("Kilépés a fókuszból"))
            }
        }.padding(.horizontal)
    }
}
