import SwiftUI

/// The language of the app, chosen in the app itself. Hungarian until someone changes it.
@MainActor @Observable final class Words {
    enum Language: String, CaseIterable { case hu, en
        var name: String { self == .hu ? "Magyar" : "English" }
    }
    static let shared = Words()
    var language = Language(rawValue: UserDefaults.standard.string(forKey: "language") ?? "") ?? .hu {
        didSet { UserDefaults.standard.set(language.rawValue, forKey: "language") }
    }
    var locale: Locale { Locale(identifier: language == .hu ? "hu_HU" : "en_GB") }
    /// The list that the page and the Android app use too: web/en.json.
    @ObservationIgnored fileprivate lazy var english = (try? JSONDecoder().decode([String: String].self, from: Core.request("/en.json").body)) ?? [:]
}

/// Texts are written in Hungarian; `{}` stands for the values, in order. What has no English stays Hungarian.
/// A view that calls this is drawn again when the language changes.
@MainActor func say(_ text: String, _ values: Any...) -> String {
    let words = Words.shared.language == .en ? Words.shared.english[text] ?? text : text
    let parts = words.components(separatedBy: "{}")
    return parts.enumerated().map { i, part in i == 0 ? part : (i <= values.count ? "\(values[i - 1])" : "") + part }.joined()
}

/// The globe in the corner of the screens.
struct LanguageMenu: View {
    var body: some View {
        @Bindable var words = Words.shared
        Menu {
            Picker(say("Nyelv"), selection: $words.language) { ForEach(Words.Language.allCases, id: \.self) { Text($0.name) } }
        } label: { Label(say("Nyelv"), systemImage: "globe") }
    }
}
extension View {
    func languageMenu() -> some View { toolbar { ToolbarItem(placement: .topBarTrailing) { LanguageMenu() } } }
}
