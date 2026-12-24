import SwiftUI
import WebKit

struct Failure: LocalizedError { let errorDescription: String? }

/// The page that draws the map and works out the data; the native screens ask it by name.
@MainActor @Observable final class MapPage: NSObject {
    struct Status: Decodable {
        var text = "", note = ""
        /// What is on the screen comes from the phone's own storage.
        var offline = false
        /// Fresh vehicles have arrived; before that the text only says that it is loading.
        var live: Bool { !offline && (text.hasSuffix("élőben") || text.hasSuffix("live")) }
    }
    struct Focus: Decodable, Equatable { var mode = "", following = true, loading = false }

    private(set) var status = Status()
    private(set) var focus = Focus()
    @ObservationIgnored var onVehicle: (String, String, String) -> Void = { _, _, _ in }
    @ObservationIgnored var onStop: (String) -> Void = { _ in }
    @ObservationIgnored let web: WKWebView
    @ObservationIgnored private var waiting: [Int: CheckedContinuation<Data, Error>] = [:]
    @ObservationIgnored private var count = 0
    @ObservationIgnored private var ready = false
    @ObservationIgnored private var early: [CheckedContinuation<Void, Never>] = []
    @ObservationIgnored private var told: Words.Language?
    @ObservationIgnored private var inset = (top: 0.0, bottom: 0.0)

    override init() {
        let setup = WKWebViewConfiguration()
        setup.setURLSchemeHandler(CoreFiles(), forURLScheme: "transtrack")
        // The map keeps counting while another tab covers it; MapHolder does its part too.
        setup.preferences.inactiveSchedulingPolicy = .none
        web = WKWebView(frame: .zero, configuration: setup)
        super.init()
        setup.userContentController.add(Relay(self), name: "tt")
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        #if DEBUG
        web.isInspectable = true
        #endif
        status.text = say("Kapcsolódás…")
        Core.keep()
        load()
    }

    /// Any question carries the new language along; this one is for when no screen has one of its own.
    func languageChanged() { tell("modes") }
    /// The page must know the language before it answers anything, so a new one travels ahead of the next question.
    private func languageFirst() -> String {
        let lang = Words.shared.language
        guard lang != told else { return "" }
        told = lang
        return "TT.ask(0, 'language', { name: '\(lang.rawValue)' }); "
    }

    private func load() {
        let lang = Words.shared.language
        told = lang
        web.load(URLRequest(url: URL(string: "transtrack://app/index.html?lang=\(lang.rawValue)")!))
    }

    /// Runs one of the commands at the end of web/app.js.
    func ask<T: Decodable>(_ name: String, _ args: [String: Any] = [:]) async throws -> T {
        if !ready { await withCheckedContinuation { early.append($0) } }
        count += 1
        let n = count, json = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        let data: Data = try await withCheckedThrowingContinuation { reply in
            waiting[n] = reply
            web.evaluateJavaScript("\(languageFirst())TT.ask(\(n), '\(name)', \(json)); 0") { _, error in
                if let error { self.waiting.removeValue(forKey: n)?.resume(throwing: error) }
            }
        }
        return try JSONDecoder().decode(Reply<T>.self, from: data).get()
    }
    func tell(_ name: String, _ args: [String: Any] = [:]) {
        Task { do { let _: Nothing = try await ask(name, args) } catch { print("\(name): \(error)") } }
    }

    /// The height of the bars above and of the sheet or bars below: the map centres things in between.
    func setInset(top: Double? = nil, bottom: Double? = nil) {
        let new = (top: (top ?? inset.top).rounded(), bottom: (bottom ?? inset.bottom).rounded())
        guard new != inset else { return }
        inset = new
        if ready { tell("inset", ["top": inset.top, "bottom": inset.bottom]) }
    }

    /// In the background nothing is asked from the network.
    func sleep() {
        Task {
            let _: Nothing? = try? await ask("sleep")
            await Task.detached { tt_pause() }.value
        }
    }
    func wake() { tell("wake") }

    private struct Reply<T: Decodable>: Decodable {
        let data: T?, error: String?
        @MainActor func get() throws -> T {
            guard let data else { throw Failure(errorDescription: error ?? say("Belső hiba történt")) }
            return data
        }
    }
    private struct Message: Decodable { let type: String; let n: Int?; let id, day, vehicle: String? }

    fileprivate func receive(_ data: Data) {
        let decoder = JSONDecoder()
        guard let m = try? decoder.decode(Message.self, from: data) else { return }
        switch m.type {
        case "reply": if let n = m.n { waiting.removeValue(forKey: n)?.resume(returning: data) }
        case "status": if let s = try? decoder.decode(Status.self, from: data) { status = s }
        case "focus": if let f = try? decoder.decode(Focus.self, from: data) { withAnimation { focus = f } }
        case "vehicle": onVehicle(m.id ?? "", m.day ?? "", m.vehicle ?? "")
        case "stop": onStop(m.id ?? "")
        case "ready":
            ready = true
            tell("inset", ["top": inset.top, "bottom": inset.bottom])
            early.forEach { $0.resume() }
            early = []
        default: break
        }
    }
}

extension MapPage: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, url.scheme != "transtrack", url.scheme != "about", url.scheme != "blob" else { return .allow }
        if action.navigationType == .linkActivated, url.scheme == "https" { await UIApplication.shared.open(url) }
        return .cancel
    }
    /// iOS may end the page's process to get memory back; it starts again and catches up.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        focus = Focus()
        waiting.values.forEach { $0.resume(throwing: Failure(errorDescription: say("A térkép újraindult."))) }
        waiting = [:]
        load()
    }
}

/// Keeps the web view from holding on to the page object.
private final class Relay: NSObject, WKScriptMessageHandler {
    weak var page: MapPage?
    init(_ page: MapPage) { self.page = page }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.frameInfo.isMainFrame, let text = message.body as? String { page?.receive(Data(text.utf8)) }
    }
}

/// The Rust library in core/.
enum Core {
    /// Waits for the network when the path needs it; files from web/ come at once.
    static func request(_ path: String) -> (status: Int, kind: String, body: Data) {
        let r = tt_request(path)
        defer { tt_free(r) }
        return (Int(r.status), String(cString: r.kind), Data(bytes: r.body, count: r.len))
    }
    /// Gives the library a folder for what is to be there without the internet too: the latest answers and the map seen so far.
    static func keep() {
        var folder = URL.applicationSupportDirectory.appending(path: "kept")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // All of it can be downloaded again, so it does not belong in the backup.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        _ = request("/api/keep?dir=" + (folder.path(percentEncoded: false).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""))
    }
}

/// Answers the page's requests from the Rust library: files and live data alike.
private final class CoreFiles: NSObject, WKURLSchemeHandler {
    private let queue = DispatchQueue(label: "core", qos: .userInitiated, attributes: .concurrent)
    private var running = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let id = ObjectIdentifier(task), path = url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
        running.insert(id)
        queue.async {
            let (status, kind, body) = Core.request(path)
            DispatchQueue.main.async {
                guard self.running.remove(id) != nil else { return }
                let head = ["Content-Type": kind, "Content-Length": "\(body.count)", "Cache-Control": "no-store"]
                task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: head)!)
                task.didReceive(body)
                task.didFinish()
            }
        }
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) { running.remove(ObjectIdentifier(task)) }
}

struct MapSurface: UIViewRepresentable {
    let page: MapPage
    func makeUIView(context: Context) -> MapHolder { MapHolder(page.web) }
    func updateUIView(_ view: MapHolder, context: Context) {}
}

/// Holds the map while its tab is open. On the other tabs the map waits at the very back of the window, unseen:
/// iOS suspends the process of a web view that is in no window at all, whatever its scheduling policy says,
/// and then no other screen would ever get its answer.
final class MapHolder: UIView {
    private let web: WKWebView
    private weak var last: UIWindow?

    init(_ web: WKWebView) {
        self.web = web
        super.init(frame: .zero)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if let window {
            last = window
            web.frame = bounds
            addSubview(web)
        } else if let last, web.superview === self {
            web.frame = last.bounds
            last.insertSubview(web, at: 0)
        }
        web.isUserInteractionEnabled = window != nil
        web.accessibilityElementsHidden = window == nil
    }
}
