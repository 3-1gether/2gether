import UIKit
import WebKit

/// A thin shell around the server's web UI, as on Android: it adds what a browser tab lacks on a
/// phone (ringing while closed, calls on the lock screen, file transfer, self-signed
/// certificates) and leaves everything else to the web page.
final class MainViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler,
    WKDownloadDelegate, UITextFieldDelegate {
    static let keyTheme = "theme"
    private static let keyServer = "server"
    private static let calls = "calls/"

    /// window.TwogetherNative for the calls web app (docs/calls-api.md, app bridge). Messages, so
    /// every function returns at once; appVersion answers from the script itself.
    private static let bridge = """
        window.TwogetherNative = Object.freeze(Object.assign(Object.fromEntries(
            ['registerPush', 'unregisterPush', 'signedOut', 'callState', 'setLanguage', 'setTheme', 'audioRoutes', 'setAudioRoute', 'watchBattery'].map(fn =>
                [fn, (...args) => window.webkit.messageHandlers.twogether.postMessage({fn, args})])),
            {appVersion: () => \(String(reflecting: Push.version))}));
        """

    private let defaults = UserDefaults.standard
    private var web: WKWebView!
    private let setup = UIStackView()
    private let offline = UIStackView()
    private let serverField = UITextField()
    private let errorLabel = UILabel()
    private let offlineLabel = UILabel()
    private var urlObservation: NSKeyValueObservation?

    /// Connecting from the server picker: a failure shows it again.
    private var fromPicker = false
    private var failedUrl: URL?
    /// Set when /calls/ is missing (a Galène server): its front page is shown instead.
    private var noCallsApp = false
    private var downloads: [ObjectIdentifier: URL] = [:]
    /// Certificate prompts waiting for the user, by pin and fingerprint: one prompt for all of a page's requests.
    private var trustWaiters: [String: [(Bool) -> Void]] = [:]

    /// A call in the calls web app (TwogetherNative.callState).
    private(set) var inCall = false
    /// Where the call's sound goes; the page shows it (nativeAudio) and chooses.
    private let routes = AudioRoutes()

    private var server: String? { defaults.string(forKey: Self.keyServer) }

    private var onScreen: Bool { view.window?.windowScene?.activationState == .foregroundActive }

    /// The calls page is on screen, so it rings by itself.
    var ringsItself: Bool {
        guard onScreen, !web.isHidden, let account = Push.account else { return false }
        return isCallsPage(web.url?.absoluteString, account.server)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .appBackground
        buildSetup()
        buildOffline()
        makeWebView()
        Ringer.shared.main = self
        routes.changed = { [weak self] state in
            self?.web.evaluateJavaScript("typeof nativeAudio === 'function' && nativeAudio(\(state))", completionHandler: nil)
        }
    }

    /// The first page: a twogether:// link, a call accepted on the call screen, the server's calls
    /// page, or the server picker.
    func start(link: URL?) {
        loadViewIfNeeded()
        if let link, open(link: link) { return }
        if let url = Ringer.shared.takePendingAccept() { return load(url) }
        if let server { load(server + Self.calls) } else { showSetup(nil) }
    }

    func becameActive() {
        openPendingAccept()
        showing(web.isHidden ? nil : web.url)
    }

    /// A call accepted on the call screen: the web app accepts and joins it.
    func openPendingAccept() {
        if let url = Ringer.shared.takePendingAccept() { load(url) }
    }

    /// Ended on the call screen.
    func hangUp() {
        web.evaluateJavaScript("hangup()", completionHandler: nil)
    }

    /// A twogether:// link (twogether://host[:port]/path opens https://host[:port]/path); true if it was one.
    @discardableResult
    func open(link: URL) -> Bool {
        guard var c = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return false }
        switch c.scheme?.lowercased() {
        case "twogether": c.scheme = "https"
        case "http", "https": break
        default: return false
        }
        guard let url = c.url, let host = c.host, let scheme = c.scheme else { return false }
        let name = host.contains(":") ? "[\(host)]" : host
        let authority = c.port.map { "\(name):\($0)" } ?? name
        let target = "\(scheme)://\(authority)/"
        if sameOrigin(target, server) {
            load(url)
            return true
        }
        // Any web page can open a twogether:// link: only the user may point the app at another server.
        let alert = UIAlertController(title: L("switch_server_title", authority), message: L("switch_server"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("cancel"), style: .cancel) { [self] _ in
            if web.url == nil { // nothing open yet: what a plain start would show
                if let server { load(server + Self.calls) } else { showSetup(nil) }
            }
        })
        alert.addAction(UIAlertAction(title: L("connect"), style: .default) { [self] _ in
            defaults.set(target, forKey: Self.keyServer)
            load(url)
        })
        show(alert)
        return true
    }

    // MARK: Screens

    private func buildSetup() {
        let logo = UIImageView(image: UIImage(named: "Logo"))
        logo.contentMode = .scaleAspectFit
        logo.heightAnchor.constraint(equalToConstant: 72).isActive = true
        let title = UILabel()
        title.text = "2gether"
        title.font = .boldSystemFont(ofSize: 28)
        title.textAlignment = .center
        let hint = label(L("setup_hint"))
        hint.textColor = .secondaryLabel
        serverField.placeholder = "meet.example.com:8443"
        serverField.text = server
        serverField.borderStyle = .roundedRect
        serverField.keyboardType = .URL
        serverField.textContentType = .URL
        serverField.autocapitalizationType = .none
        serverField.autocorrectionType = .no
        serverField.returnKeyType = .go
        serverField.delegate = self
        serverField.heightAnchor.constraint(equalToConstant: 50).isActive = true
        errorLabel.textColor = .systemRed
        errorLabel.numberOfLines = 0
        errorLabel.isHidden = true
        var guide = UIButton.Configuration.plain()
        guide.title = L("setup_guide")
        let guideButton = UIButton(configuration: guide, primaryAction: UIAction { _ in
            UIApplication.shared.open(URL(string: "https://github.com/3-1gether/2gether/blob/main/docs/server-setup.md")!) // for whoever has no server yet
        })
        for v in [logo, title, hint, serverField, errorLabel, button(L("connect"), #selector(connectFromForm)), guideButton] {
            setup.addArrangedSubview(v)
        }
        setup.setCustomSpacing(16, after: logo)
        setup.setCustomSpacing(24, after: hint)
        place(setup)
    }

    /// The server couldn't be reached: not the server picker, which is only for signing out.
    private func buildOffline() {
        offlineLabel.numberOfLines = 0
        offlineLabel.textAlignment = .center
        offline.addArrangedSubview(offlineLabel)
        offline.addArrangedSubview(button(L("try_again"), #selector(retry)))
        place(offline)
    }

    private func label(_ text: String) -> UILabel {
        let l = UILabel()
        l.text = text
        l.numberOfLines = 0
        l.textAlignment = .center
        return l
    }

    private func button(_ title: String, _ action: Selector) -> UIButton {
        var config = UIButton.Configuration.filled()
        config.title = title
        config.cornerStyle = .large
        config.baseBackgroundColor = .appAccent
        let b = UIButton(configuration: config)
        b.addTarget(self, action: action, for: .touchUpInside)
        b.heightAnchor.constraint(equalToConstant: 50).isActive = true
        return b
    }

    /// Centred above the keyboard, with readable margins.
    private func place(_ stack: UIStackView) {
        stack.axis = .vertical
        stack.spacing = 12
        stack.isHidden = true
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let area = UILayoutGuide()
        view.addLayoutGuide(area)
        NSLayoutConstraint.activate([
            area.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            area.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            stack.centerYAnchor.constraint(equalTo: area.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.readableContentGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.readableContentGuide.trailingAnchor, constant: -16),
        ])
    }

    private func makeWebView() {
        web?.removeFromSuperview()
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.addUserScript(WKUserScript(source: Self.bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(self, name: "twogether")
        let web = WKWebView(frame: view.bounds, configuration: config)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = .appBackground
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isHidden = true
        view.insertSubview(web, at: 0)
        // Also the page's own navigation (pushState, #hash): Android's doUpdateVisitedHistory.
        urlObservation = web.observe(\.url) { [weak self] web, _ in self?.pageChanged(web.url) }
        self.web = web
    }

    @objc private func connectFromForm() {
        var server = serverField.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if server.isEmpty { return }
        if !server.contains("://") { server = "https://" + server }
        if !server.hasSuffix("/") { server += "/" }
        guard let c = URLComponents(string: server), ["http", "https"].contains(c.scheme?.lowercased() ?? ""),
              c.host?.isEmpty == false else { return showSetup(L("bad_address")) }
        serverField.resignFirstResponder()
        defaults.set(server, forKey: Self.keyServer)
        fromPicker = true
        makeWebView() // a fresh history: back never returns to the previous server's pages
        load(server + Self.calls)
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        connectFromForm()
        return true
    }

    @objc private func retry() {
        if let url = failedUrl { load(url) } else if let server { load(server + Self.calls) }
    }

    private func load(_ url: String) {
        if let url = URL(string: url) { load(url) }
    }

    private func load(_ url: URL) {
        setup.isHidden = true
        offline.isHidden = true
        web.isHidden = false
        web.load(URLRequest(url: url))
    }

    /// The page couldn't be loaded: the picker while connecting from it, else a retry screen.
    private func loadFailed(_ url: URL?, _ message: String) {
        if fromPicker {
            fromPicker = false
            return showSetup(message)
        }
        failedUrl = url
        UIApplication.shared.isIdleTimerDisabled = false
        web.isHidden = true
        setup.isHidden = true
        offline.isHidden = false
        offlineLabel.text = message
    }

    private func showSetup(_ error: String?) {
        UIApplication.shared.isIdleTimerDisabled = false
        web.isHidden = true
        offline.isHidden = true
        setup.isHidden = false
        serverField.text = server
        errorLabel.text = error
        errorLabel.isHidden = error == nil
    }

    /// Presented once the screen is up: a link may arrive while the app starts.
    private func show(_ alert: UIAlertController) {
        DispatchQueue.main.async { [self] in (presentedViewController ?? self).present(alert, animated: true) }
    }

    // MARK: Calls and meetings

    /// Group pages and calls keep the screen on; a swipe back would leave them.
    private func pageChanged(_ url: URL?) {
        if onScreen { showing(url) }
        let busy = inCall || url?.path.hasPrefix("/group/") == true
        UIApplication.shared.isIdleTimerDisabled = busy
        web.allowsBackForwardNavigationGestures = !busy
    }

    /// The app is on screen with `url`. The calls page rings by itself, and the server doesn't
    /// tell this device's push token when the page answers.
    private func showing(_ url: URL?) {
        guard let account = Push.account, isCallsPage(url?.absoluteString, account.server) else { return }
        Ringer.shared.stopRinging()
    }

    private var batteryObservers: [NSObjectProtocol] = []

    /// The page shows a low battery, ours and the others' (WebKit has no navigator.getBattery):
    /// nativeBattery({level, charging}) now and on every change, during the call.
    private func watchBattery() {
        guard inCall, batteryObservers.isEmpty else { return }
        UIDevice.current.isBatteryMonitoringEnabled = true
        let report = { [weak self] in
            let d = UIDevice.current
            guard d.batteryLevel >= 0 else { return } // unknown (the simulator)
            let charging = d.batteryState == .charging || d.batteryState == .full
            self?.web.evaluateJavaScript("typeof nativeBattery === 'function' && nativeBattery({level: \(d.batteryLevel), charging: \(charging)})", completionHandler: nil)
        }
        batteryObservers = [UIDevice.batteryLevelDidChangeNotification, UIDevice.batteryStateDidChangeNotification].map {
            NotificationCenter.default.addObserver(forName: $0, object: nil, queue: .main) { _ in report() }
        }
        report()
    }

    private func setInCall(_ active: Bool, video: Bool) {
        inCall = active
        if active {
            routes.start(video: video)
        } else {
            routes.stop()
            batteryObservers.forEach(NotificationCenter.default.removeObserver)
            batteryObservers = []
            UIDevice.current.isBatteryMonitoringEnabled = false
        }
        // Voice calls: the screen goes off at the ear.
        UIDevice.current.isProximityMonitoringEnabled = active && !video
        if !active { Ringer.shared.callEnded() }
        pageChanged(web.url)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only pages of the configured server may use it.
        guard message.frameInfo.isMainFrame, sameOrigin(Self.origin(message.frameInfo.securityOrigin), server),
              let body = message.body as? [String: Any], let fn = body["fn"] as? String else { return }
        let args = body["args"] as? [Any] ?? []
        let text = { (i: Int) in i < args.count ? args[i] as? String : nil }
        switch fn {
        case "registerPush":
            if let page = text(0), let session = text(1), sameOrigin(page, server) { Push.register(server: page, session: session) }
        case "unregisterPush":
            Push.unregister()
        case "signedOut": // the server picker, to stay or connect elsewhere
            showSetup(nil)
        case "callState":
            setInCall(text(0) == "incall", video: args.count > 1 ? (args[1] as? Bool ?? true) : true)
        case "setLanguage":
            // shortcut: iOS reads the app's language at launch, so its own screens change at the next start; the web pages change at once.
            let lang = text(0)
            if lang == "en" || lang == "fa" { defaults.set([lang!], forKey: "AppleLanguages") } else { defaults.removeObject(forKey: "AppleLanguages") }
        case "audioRoutes":
            if inCall { routes.request() }
        case "setAudioRoute":
            if inCall, let id = text(0) { routes.set(id) }
        case "watchBattery":
            watchBattery()
        case "setTheme":
            defaults.set(text(0), forKey: Self.keyTheme)
            view.window?.overrideUserInterfaceStyle = Self.style(text(0))
        default:
            break
        }
    }

    /// The theme chosen in the calls settings ("light", "dark" or "system") for the app's own screens.
    static func style(_ theme: String?) -> UIUserInterfaceStyle {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return .unspecified
        }
    }

    private static func origin(_ o: WKSecurityOrigin) -> String {
        "\(o.protocol)://\(o.host)\(o.port == 0 ? "" : ":\(o.port)")"
    }

    // MARK: WebKit

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return decisionHandler(.cancel) }
        if ["about", "blob", "data"].contains(scheme) || (["http", "https"].contains(scheme) && sameOrigin(url.absoluteString, server)) {
            return decisionHandler(.allow)
        }
        // Links to other sites (an auth portal, a recording) open in the browser.
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
    }

    /// Links that open a new window load here, as on Android.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil { webView.load(action.request) }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let http = response.response as? HTTPURLResponse
        if response.isForMainFrame, http?.statusCode == 404, let url = http?.url,
           URLComponents(url: url, resolvingAgainstBaseURL: false)?.path == "/" + Self.calls {
            noCallsApp = true
        }
        let attachment = http?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true
        decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if inCall { setInCall(false, video: true) } // a new document: the call's page is gone
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        fromPicker = false
        if noCallsApp {
            noCallsApp = false
            // Replaces the 404 in the history, so back doesn't land on it again.
            webView.evaluateJavaScript("location.replace('/')", completionHandler: nil)
        }
        pageChanged(webView.url)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // Replaced by another page, turned into a download, or a refused certificate (already shown).
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        loadFailed(e.userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? web.url, L("cannot_reach", e.localizedDescription))
    }

    /// The server's pages get the camera and microphone without WebKit asking each time; iOS asks once.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(sameOrigin(Self.origin(origin), server) ? .grant : .prompt)
    }

    /// Galène servers often run with a self-signed certificate. The user may trust one after
    /// seeing its fingerprint; it is then pinned for that host, and a different certificate later
    /// is reported instead of silently accepted.
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust else {
            return completionHandler(.performDefaultHandling, nil)
        }
        SecTrustEvaluateAsyncWithError(trust, .main) { [self] _, trusted, _ in
            guard !trusted else { return completionHandler(.performDefaultHandling, nil) }
            guard let fp = leafFingerprint(trust) else { return completionHandler(.cancelAuthenticationChallenge, nil) }
            let key = pinKey(host: space.host, port: space.port)
            let decide = { (ok: Bool) in
                completionHandler(ok ? .useCredential : .cancelAuthenticationChallenge, ok ? URLCredential(trust: trust) : nil)
            }
            let pinned = defaults.string(forKey: key)
            if pinned == fp { return decide(true) }
            askTrust(key: key, host: space.host, fingerprint: fp, changed: pinned != nil, decide)
        }
    }

    private func askTrust(key: String, host: String, fingerprint fp: String, changed: Bool, _ decide: @escaping (Bool) -> Void) {
        let waiting = "\(key) \(fp)"
        if trustWaiters[waiting] != nil { return trustWaiters[waiting]!.append(decide) }
        trustWaiters[waiting] = [decide]
        let done = { [self] (ok: Bool) in
            if ok { defaults.set(fp, forKey: key) } else { loadFailed(web.url ?? failedUrl, L("certificate_rejected")) }
            trustWaiters.removeValue(forKey: waiting)?.forEach { $0(ok) }
        }
        let alert = UIAlertController(title: host, message: L(changed ? "changed_certificate" : "untrusted_certificate", fp), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("cancel"), style: .cancel) { _ in done(false) })
        alert.addAction(UIAlertAction(title: L("trust"), style: changed ? .destructive : .default) { _ in done(true) })
        show(alert)
    }

    // MARK: Downloads (file transfer hands over blob: links)

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent(suggestedFilename.isEmpty ? "download" : suggestedFilename)
        downloads[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    /// The user picks where to keep it (Files, iCloud Drive…): iOS has no shared Downloads folder.
    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        (presentedViewController ?? self).present(UIDocumentPickerViewController(forExporting: [file], asCopy: false), animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let name = downloads.removeValue(forKey: ObjectIdentifier(download))?.lastPathComponent ?? ""
        let alert = UIAlertController(title: nil, message: L("save_failed", name), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("ok"), style: .default))
        show(alert)
    }
}

/// The app's own text in its language (en.lproj, fa.lproj), `%@` filled from `args`.
func L(_ key: String, _ args: CVarArg...) -> String {
    String(format: NSLocalizedString(key, comment: ""), arguments: args)
}

extension UIColor {
    /// The web app's tokens (web/common.css), as on Android.
    static let appBackground = UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: 0x0F1117) : UIColor(rgb: 0xF4F6FB) }
    static let appAccent = UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: 0x7C93FF) : UIColor(rgb: 0x3F5AE0) }

    convenience init(rgb: Int) {
        self.init(red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
