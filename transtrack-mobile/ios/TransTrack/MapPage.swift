import SwiftUI
import WebKit

struct Failure: LocalizedError { let errorDescription: String? }

/// The page that draws the map and works out the data; the native screens ask it by name.
@MainActor @Observable final class MapPage: NSObject {
    struct Status: Decodable { var text = "Kapcsolódás…", note = "" }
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
    @ObservationIgnored private var inset = (top: 0.0, bottom: 0.0)

    override init() {
        let setup = WKWebViewConfiguration()
        setup.setURLSchemeHandler(CoreFiles(), forURLScheme: "transtrack")
        // The map keeps counting while another tab covers it.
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
        load()
    }

    private func load() { web.load(URLRequest(url: URL(string: "transtrack://app/index.html")!)) }

    /// Runs one of the commands at the end of web/app.js.
    func ask<T: Decodable>(_ name: String, _ args: [String: Any] = [:]) async throws -> T {
        if !ready { await withCheckedContinuation { early.append($0) } }
        count += 1
        let n = count, json = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        let data: Data = try await withCheckedThrowingContinuation { reply in
            waiting[n] = reply
            web.evaluateJavaScript("TT.ask(\(n), '\(name)', \(json)); 0") { _, error in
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
        func get() throws -> T {
            guard let data else { throw Failure(errorDescription: error ?? "Belső hiba történt") }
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
        waiting.values.forEach { $0.resume(throwing: Failure(errorDescription: "A térkép újraindult.")) }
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

/// Answers the page's requests from the Rust library: files and live data alike.
private final class CoreFiles: NSObject, WKURLSchemeHandler {
    private let queue = DispatchQueue(label: "core", qos: .userInitiated, attributes: .concurrent)
    private var running = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let id = ObjectIdentifier(task), path = url.path(percentEncoded: true) + (url.query(percentEncoded: true).map { "?" + $0 } ?? "")
        running.insert(id)
        queue.async {
            let r = tt_request(path)
            let body = Data(bytes: r.body, count: r.len), kind = String(cString: r.kind), status = Int(r.status)
            tt_free(r)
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
    func makeUIView(context: Context) -> WKWebView { page.web }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
