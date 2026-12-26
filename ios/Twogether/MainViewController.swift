import AudioToolbox
import AVFoundation
import ReplayKit
import UIKit
import WebKit

/// A thin shell around the server's web UI, as on Android: it adds what a browser tab lacks on a
/// phone (ringing while closed, calls on the lock screen, file transfer) and leaves everything
/// else to the web page.
final class MainViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler,
    WKDownloadDelegate, UITextFieldDelegate {
    static let keyTheme = "theme"
    private static let keyServer = "server"
    /// The one server the user let use the camera and microphone.
    private static let keyMediaServer = "media-server"
    private static let calls = "calls/"

    /// Functions of window.TwogetherNative that are messages to the app, so they return at once. Without
    /// the App Group (a build signed without it) the page offers no sharing of the screen.
    private static let messages = [
        "registerPush", "unregisterPush", "signedOut", "callState", "setLanguage", "setTheme", "audioRoutes", "setAudioRoute", "watchBattery",
        "sayCaller", "stopRinging", "incomingOver",
    ] + (AppGroup.screen == nil ? [] : ["startScreenShare", "stopScreenShare", "setSharingPip"])

    /// window.TwogetherNative for the calls web app (docs/calls-api.md, app bridge). The script itself
    /// answers what the page wants to know at once. `ring` leaves the ringing to `sayCaller`, which always
    /// follows and has the caller's name for the call screen. WebKit has no navigator.vibrate.
    private static let bridge = """
        (() => {
            const post = (fn, ...args) => window.webkit.messageHandlers.twogether.postMessage({fn, args});
            window.TwogetherNative = Object.freeze(Object.assign(
                Object.fromEntries(\(messages).map(fn => [fn, (...args) => post(fn, ...args)])), {
                    appVersion: () => \(String(reflecting: Push.version)),
                    onScreen: () => document.visibilityState === 'visible',
                    ring: () => '{"ringer":"open"}',
                }));
            navigator.vibrate ??= time => { post('vibrate', time); return true; };
        })();
        """

    /// The largest video of the others (a shared screen, or a camera) into iOS's small window, or back.
    /// WebKit allows it only after a tap, and takes a script the app runs for one.
    private static let intoSmallWindow = """
        (() => {
            const size = v => v.offsetWidth * v.offsetHeight;
            const videos = [...document.querySelectorAll('#remote-video, #grid video')].filter(v => v.srcObject && v.videoWidth && size(v));
            videos.sort((a, b) => size(b) - size(a))[0]?.webkitSetPresentationMode('picture-in-picture');
        })()
        """
    private static let outOfSmallWindow = """
        for (const v of document.querySelectorAll('video'))
            if (v.webkitPresentationMode === 'picture-in-picture') v.webkitSetPresentationMode('inline');
        """
    /// The page's end of a shared screen, as Android's WebMessagePort.
    private static let openScreen = """
        (() => {
            const channel = new MessageChannel();
            window.twogetherScreen = channel.port1;
            window.postMessage('twogether-screen', location.origin, [channel.port2]);
        })()
        """

    private let defaults = UserDefaults.standard
    private var web: WKWebView!
    private let setup = UIStackView()
    private let offline = UIStackView()
    private let serverField = UITextField()
    private let errorLabel = UILabel()
    private let offlineLabel = UILabel()
    private let changeServer = UIButton(type: .system)
    private var urlObservation: NSKeyValueObservation?

    /// Connecting from the server picker: a failure shows it again.
    private var fromPicker = false
    private var failedUrl: URL?
    private var downloads: [ObjectIdentifier: URL] = [:]

    /// A call in the calls web app (TwogetherNative.callState).
    private(set) var inCall = false
    /// Where the call's sound goes; the page shows it (nativeAudio) and chooses.
    private let routes = AudioRoutes()
    /// The phone's screen, from the broadcast extension (Broadcast/).
    private let screen = ScreenReceiver()
    /// When the page last asked to share it: iOS's question is on screen, or answered.
    private var askedForScreen = Date.distantPast
    /// Whether the call goes to the small window while the screen is shared: the page asks before each
    /// share (off unless chosen, as the window would be in the shared screen too).
    private var pipWhileSharing = true

    private var server: String? { defaults.string(forKey: Self.keyServer) }

    private var onScreen: Bool { view.window?.windowScene?.activationState == .foregroundActive }

    /// The calls page is on screen: it shows the calls that come in, and the missed ones.
    var showsCalls: Bool {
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
        screen.started = { [weak self] in self?.web.evaluateJavaScript(Self.openScreen, completionHandler: nil) }
        screen.frame = { [weak self] jpeg, next in
            guard let self else { return next() }
            self.web.evaluateJavaScript("twogetherScreen.postMessage('\(jpeg.base64EncodedString())')") { _, _ in next() }
        }
        screen.ended = { [weak self] in self?.web.evaluateJavaScript("twogetherScreen.postMessage('end')", completionHandler: nil) }
    }

    /// The first page: a twogether:// link, a call accepted on the call screen, the server's calls
    /// page, or the server picker.
    func start(link: URL?) {
        loadViewIfNeeded()
        if let link, open(link: link) { return }
        if openAccepted() { return }
        if let server { load(server + Self.calls) } else { showSetup(nil) }
    }

    func becameActive() {
        web.evaluateJavaScript(Self.outOfSmallWindow, completionHandler: nil)
        if openAccepted() { return }
        // A call that rings already: the page tells the caller that 2gether is open here.
        if showsCalls { web.evaluateJavaScript("typeof appShown === 'function' && appShown()", completionHandler: nil) }
    }

    /// Another app comes to the front, or only the Control Centre or one of iOS's questions, which it
    /// can't tell: the call's video goes on in a small window, as on Android, until `becameActive`.
    func leaving() {
        let sharing = screen.connected || askedForScreen > Date() - 60 // not over iOS's question, nor the countdown after it
        if inCall && (!sharing || pipWhileSharing) { web.evaluateJavaScript(Self.intoSmallWindow, completionHandler: nil) }
    }

    /// A call accepted on the call screen: the web app accepts and joins it. False if there's none.
    @discardableResult
    func openAccepted() -> Bool {
        guard let url = Ringer.shared.takeAccepted() else { return false }
        load(url)
        return true
    }

    /// The call `id` was declined on the call screen: the page, if it shows it, stops.
    func declined(_ id: String) {
        web.evaluateJavaScript("typeof dismissIncoming === 'function' && dismissIncoming('\(id)')", completionHandler: nil)
    }

    /// A twogether:// link (twogether://host[:port]/path opens https://host[:port]/path); false if it
    /// wasn't one or was refused.
    @discardableResult
    func open(link: URL) -> Bool {
        guard var c = URLComponents(url: link, resolvingAgainstBaseURL: false) else { return false }
        switch c.scheme?.lowercased() {
        case "twogether":
            // Any web page can open these: never during a call (a new page ends it), and only an
            // invite's fragment (#u=…), never one that calls or answers (#call=, #accept=, #decline=).
            if inCall { return true }
            c.scheme = "https"
            if c.percentEncodedFragment?.hasPrefix("u=") != true { c.fragment = nil }
        case "http", "https": break
        default: return false
        }
        // "family.example:443@evil.example" is evil.example.
        guard c.user == nil, c.password == nil else { return false }
        guard let url = c.url, let host = c.host, let scheme = c.scheme else { return false }
        let name = host.contains(":") ? "[\(host)]" : host
        let authority = c.port.map { "\(name):\($0)" } ?? name
        let target = "\(scheme)://\(authority)/"
        if sameOrigin(target, server) {
            load(url)
            return true
        }
        let connect = { [self] in
            defaults.set(target, forKey: Self.keyServer)
            fromPicker = true // as from the form: a failure shows it
            load(url)
        }
        // A new app has no server to keep: the first link, someone's invitation, just works.
        guard let saved = server else {
            connect()
            return true
        }
        // Any web page can open a twogether:// link: only the user may point the app at another server.
        let alert = UIAlertController(title: L("switch_server_title", authority), message: L("switch_server"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("cancel"), style: .cancel) { [self] _ in
            if web.url == nil { load(saved + Self.calls) } // nothing open yet: what a plain start would show
        })
        alert.addAction(UIAlertAction(title: L("connect"), style: .default) { _ in connect() })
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

    /// The server couldn't be reached: not the server picker, which is only for signing out (and
    /// after an invalid certificate, which trying again can't fix).
    private func buildOffline() {
        offlineLabel.numberOfLines = 0
        offlineLabel.textAlignment = .center
        offline.addArrangedSubview(offlineLabel)
        offline.addArrangedSubview(button(L("try_again"), #selector(retry)))
        var plain = UIButton.Configuration.plain()
        plain.title = L("change_server")
        changeServer.configuration = plain
        changeServer.addAction(UIAction { [weak self] _ in self?.showSetup(nil) }, for: .touchUpInside)
        changeServer.isHidden = true
        offline.addArrangedSubview(changeServer)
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
        urlObservation = web.observe(\.url) { [weak self] _, _ in self?.pageChanged() }
        self.web = web
    }

    @objc private func connectFromForm() {
        let text = serverField.text ?? ""
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
        guard let (server, page) = typedAddress(text) else { return showSetup(L("bad_address")) }
        if !server.hasPrefix("https://") { return showSetup(L("https_only")) } // App Transport Security: no exceptions
        serverField.resignFirstResponder()
        defaults.set(server, forKey: Self.keyServer)
        fromPicker = true
        makeWebView() // a fresh history: back never returns to the previous server's pages
        load(page)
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

    /// The page couldn't be loaded: the picker while connecting from it, else a retry screen; after an
    /// invalid `certificate` that also offers the picker.
    private func loadFailed(_ url: URL?, _ message: String, certificate: Bool = false) {
        if fromPicker {
            fromPicker = false
            defaults.removeObject(forKey: Self.keyServer) // maybe mistyped: the next start asks again
            return showSetup(message)
        }
        failedUrl = url
        UIApplication.shared.isIdleTimerDisabled = false
        web.isHidden = true
        setup.isHidden = true
        offline.isHidden = false
        offlineLabel.text = message
        changeServer.isHidden = !certificate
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

    // MARK: Calls

    /// A call keeps the screen on; a swipe back would leave it.
    private func pageChanged() {
        UIApplication.shared.isIdleTimerDisabled = inCall
        web.allowsBackForwardNavigationGestures = !inCall
    }

    /// iOS asks the user (always for the whole screen), then starts the broadcast extension, which connects.
    private func startScreenShare() {
        guard inCall, !screen.connected, let path = AppGroup.screen, screen.listen(at: path) else { return }
        askedForScreen = Date()
        let picker = RPSystemBroadcastPickerView()
        picker.preferredExtension = AppGroup.broadcast
        picker.showsMicrophoneButton = false
        // iOS opens its question only from this view's own button (LiveKit's SDK taps it like this too).
        picker.subviews.compactMap { $0 as? UIButton }.first?.sendActions(for: .touchUpInside)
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
            screen.stop()
            askedForScreen = .distantPast
            web.evaluateJavaScript(Self.outOfSmallWindow, completionHandler: nil)
        }
        // Voice calls: the screen goes off at the ear.
        UIDevice.current.isProximityMonitoringEnabled = active && !video
        pageChanged()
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
            // Only the page of the server the phone rings for: signing out of another mustn't end that.
            if sameOrigin(Push.account?.server, server) { Push.unregister() }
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
        case "sayCaller":
            if let server, let id = text(0), isCallId(id), let name = text(1), let from = text(2) {
                Ringer.shared.ringHere(id, name: name.trimmingCharacters(in: .whitespacesAndNewlines), from: from, server: server)
            }
        case "stopRinging":
            Ringer.shared.stopHere()
        case "incomingOver":
            if let id = text(0) { Ringer.shared.finish(id) }
        case "vibrate":
            if let time = args.first as? Double, time > 0 { AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) } // always iOS's own length
        case "startScreenShare":
            startScreenShare()
        case "stopScreenShare":
            screen.stop()
        case "setSharingPip":
            pipWhileSharing = args.first as? Bool ?? true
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
        // Links to other sites open in the browser.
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
            decisionHandler(.cancel)
            return showSetup(L("not_twogether"))
        }
        let attachment = http?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true
        decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if inCall { setInCall(false, video: true) } // a new document: the call's page is gone
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if fromPicker { serverField.text = server } // of a pasted invite, only the server: its code works once
        fromPicker = false
        pageChanged()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        // Replaced by another page, or turned into a download.
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        let url = e.userInfo[NSURLErrorFailingURLErrorKey] as? URL ?? web.url
        // An invalid certificate gets no exception (one tap on a fake Wi-Fi would hand it the calls):
        // trying again can't help, another server may.
        if e.domain == NSURLErrorDomain,
           (NSURLErrorServerCertificateNotYetValid...NSURLErrorServerCertificateHasBadDate).contains(e.code) {
            return loadFailed(url, L("certificate_rejected"), certificate: true)
        }
        loadFailed(url, L("cannot_reach", e.localizedDescription))
    }

    /// The server's pages get the camera and microphone without WebKit asking each time; iOS asks once,
    /// and the app once for each server, as on Android: a link can point it at a stranger's.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let asking = Self.origin(origin)
        guard sameOrigin(asking, server) else { return decisionHandler(.prompt) }
        if sameOrigin(asking, defaults.string(forKey: Self.keyMediaServer)) { return decisionHandler(.grant) }
        // iOS's own question, still to come, is the one for this server too: no second one.
        let kinds: [AVMediaType] = type == .camera ? [.video] : type == .microphone ? [.audio] : [.audio, .video]
        if kinds.contains(where: { AVCaptureDevice.authorizationStatus(for: $0) == .notDetermined }) {
            defaults.set(asking, forKey: Self.keyMediaServer)
            return decisionHandler(.grant)
        }
        let alert = UIAlertController(title: nil, message: L("allow_media", origin.host), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("dont_allow"), style: .cancel) { _ in decisionHandler(.deny) })
        alert.addAction(UIAlertAction(title: L("allow"), style: .default) { [self] _ in
            defaults.set(asking, forKey: Self.keyMediaServer)
            decisionHandler(.grant)
        })
        show(alert)
    }

    // MARK: Downloads (none of the server's pages offers one now)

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
