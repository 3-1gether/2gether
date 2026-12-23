import AVFoundation
import CallKit
import CryptoKit
import PushKit
import UIKit
import UserNotifications

/// Push registration for calls (docs/calls-api.md, Push): the web app hands over its server and
/// session; this keeps them and tells the server this device's VoIP push token.
enum Push {
    private static let keyServer = "calls.server"
    private static let keySession = "calls.session"
    private static let keyToken = "calls.token"
    private static var defaults: UserDefaults { .standard }

    #if DEBUG
    /// Apps run from Xcode get development tokens, for Apple's sandbox server.
    static let platform = "ios-sandbox"
    #else
    static let platform = "ios"
    #endif

    /// The signed-in calls account, or nil.
    static var account: CallsAccount? {
        guard let server = defaults.string(forKey: keyServer), let session = defaults.string(forKey: keySession) else { return nil }
        return CallsAccount(server: server, session: session)
    }

    /// "1.1 (2)": the version and build, as the back office shows them.
    static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }

    static func register(server: String, session: String) {
        if let old = account, !sameOrigin(old.server, server), let token = defaults.string(forKey: keyToken) {
            // The server used before forgets this phone, which can only be signed in to one.
            Task { _ = await old.removePushToken(token) }
            defaults.removeObject(forKey: keyToken)
        }
        defaults.set(server, forKey: keyServer)
        defaults.set(session, forKey: keySession)
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } // missed calls
        if let token = Ringer.shared.token { send(token: token) } // else once PushKit has one
    }

    /// Also when PushKit gives a new token.
    static func send(token: String) {
        guard let account else { return }
        Task {
            if (200..<300).contains(await account.addPushToken(token, platform: platform, version: version)) {
                defaults.set(token, forKey: keyToken)
            }
        }
    }

    /// Signing out: the server forgets this device (it also drops the tokens of a revoked session).
    static func unregister() {
        if let token = defaults.string(forKey: keyToken), let account {
            Task { _ = await account.removePushToken(token) }
        }
        for key in [keyServer, keySession, keyToken] { defaults.removeObject(forKey: key) }
    }
}

/// "Missed voice call" from someone, with "Call back", as on Android (CallKit lists only calls
/// in the phone's own history, which 2gether's aren't: the web app has the history).
enum Missed {
    static let category = "missed"
    static let callBack = "call-back"

    /// At launch: the "Call back" button.
    static func setUp() {
        let action = UNNotificationAction(identifier: callBack, title: L("call_back"), options: [.foreground])
        UNUserNotificationCenter.current().setNotificationCategories(
            [UNNotificationCategory(identifier: category, actions: [action], intentIdentifiers: [])])
    }

    static func notify(_ call: Incoming, account: CallsAccount) {
        let content = UNMutableNotificationContent()
        content.title = L(call.video ? "missed_video" : "missed_voice")
        content.body = call.shown
        content.categoryIdentifier = category
        content.sound = .default
        content.userInfo = ["link": callUrl(account.server, call.from, call.video)]
        inBackground {
            if let picture = await picture(call, account) { content.attachments = [picture] }
            let show = { try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "missed-" + call.id, content: content, trigger: nil)) }
            do {
                try await show()
            } catch { // iOS shows nothing at all with a picture it doesn't like
                content.attachments = []
                try? await show()
            }
        }
    }

    private static func picture(_ call: Incoming, _ account: CallsAccount) async -> UNNotificationAttachment? {
        guard let jpeg = await account.picture(call.from, call.avatar) else { return nil }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("missed-\(call.id).jpg")
        try? jpeg.write(to: file)
        return try? UNNotificationAttachment(identifier: call.id, url: file) // iOS moves the file away
    }
}

/// Runs `work` in the little time iOS gives an app in the background.
private func inBackground(_ work: @escaping () async -> Void) {
    let task = UIApplication.shared.beginBackgroundTask()
    Task { @MainActor in
        await work()
        UIApplication.shared.endBackgroundTask(task)
    }
}

/// Where a call's sound goes, as on Android (docs/calls-api.md, App bridge): the earpiece, the
/// speaker, wired headphones or a Bluetooth headset. The page shows it and chooses.
final class AudioRoutes {
    private let session = AVAudioSession.sharedInstance()
    private var observer: NSObjectProtocol?
    private var video = false
    private var defaulted = false
    /// The state for the page: {"routes": [{"id", "type", "name"}], "current": id}.
    var changed: ((String) -> Void)?

    func start(video: Bool) {
        self.video = video
        guard observer == nil else { return }
        defaulted = false
        observer = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) {
            [weak self] _ in self?.report()
        }
    }

    func stop() {
        guard let observer else { return }
        NotificationCenter.default.removeObserver(observer)
        self.observer = nil
        try? session.overrideOutputAudioPort(.none)
    }

    /// The page asks once its microphone is on. The first time in a call, as in WhatsApp: a
    /// video call on the speaker unless a headset is connected (iOS picks the headset itself).
    func request() {
        guard observer != nil else { return }
        if !defaulted {
            defaulted = true
            if video, !routes().contains(where: { $0.type == "wired" || $0.type == "bluetooth" }) { set("speaker") }
        }
        report()
    }

    func set(_ id: String) {
        guard observer != nil else { return }
        // shortcut: untested on a device; WebKit manages the audio session of a call and may undo this.
        if id == "speaker" {
            try? session.overrideOutputAudioPort(.speaker)
        } else {
            try? session.overrideOutputAudioPort(.none)
            let port = session.availableInputs?.first(where: { id == "earpiece" ? $0.portType == .builtInMic : $0.uid == id })
            try? session.setPreferredInput(port)
        }
        report()
    }

    private func routes() -> [(id: String, type: String, name: String)] {
        let outputs = session.currentRoute.outputs
        let wired = outputs.first { [.headphones, .usbAudio].contains($0.portType) }
        var list: [(id: String, type: String, name: String)] = []
        if let wired {
            list.append((wired.uid, "wired", wired.portName))
        } else if UIDevice.current.userInterfaceIdiom == .phone {
            list.append(("earpiece", "earpiece", ""))
        }
        list.append(("speaker", "speaker", ""))
        for port in session.availableInputs ?? [] where [.bluetoothHFP, .bluetoothLE].contains(port.portType) {
            list.append((port.uid, "bluetooth", port.portName))
        }
        return list
    }

    private func report() {
        guard observer != nil, let changed else { return }
        let routes = routes()
        let out = session.currentRoute.outputs.first
        let current: String? = switch out?.portType {
        case .builtInSpeaker?: "speaker"
        case .builtInReceiver?: "earpiece"
        case .headphones?, .usbAudio?: routes.first { $0.type == "wired" }?.id
        case .bluetoothHFP?, .bluetoothLE?, .bluetoothA2DP?:
            routes.first { $0.type == "bluetooth" && $0.name == out?.portName }?.id
        default: nil
        }
        let state: [String: Any] = [
            "routes": routes.map { ["id": $0.id, "type": $0.type, "name": $0.name] },
            "current": current ?? NSNull(),
        ]
        if let data = try? JSONSerialization.data(withJSONObject: state), let json = String(data: data, encoding: .utf8) {
            changed(json)
        }
    }
}

/// Incoming calls: VoIP pushes (PushKit), and calls the open page shows, rung with the system's call
/// screen (CallKit), also over the lock screen: the phone's own ringtone, at its ring volume, quiet on
/// silent and in a Focus. iOS stops delivering VoIP pushes to an app that doesn't report each one to
/// CallKit at once, so even a push that shouldn't ring reports a call, and ends it.
///
/// CallKit only rings: the call itself runs in the web app, and CallKit's ends as the page takes it.
/// (An answered CallKit call takes the sound and camera from a web view: developer.apple.com/forums/thread/767949.)
final class Ringer: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = Ringer()
    private static let ringSeconds = 45.0
    /// The page's "Play the ringtone" (Sound and camera check): no real call.
    private static let check = "check"

    /// This device's VoIP push token (hex), once PushKit has given it.
    private(set) var token: String?
    /// The app's screen, which runs calls in the web app.
    weak var main: MainViewController?

    private let registry = PKPushRegistry(queue: .main)
    private let provider: CXProvider
    /// Calls reported to CallKit: ringing, or the one accepted.
    private var calls: [UUID: (call: Incoming, server: String, since: Date)] = [:]
    /// The call accepted on the call screen and its page, until the app is on screen.
    private var accepted: (uuid: UUID, link: URL)?
    /// The call the page rings for.
    private var here: UUID?
    /// Calls answered, declined or over in the page, by id: their push may come later than the page's own news.
    private var over: Set<String> = []

    override private init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false // the web app has the history
        config.iconTemplateImageData = UIImage(named: "CallIcon")?.pngData()
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil) // the main queue
    }

    /// At launch: a VoIP push may start the app in the background, before any screen.
    func start() {
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
    }

    /// The same CallKit id for a call's incoming and cancelled pushes, and for the page's.
    static func uuid(_ id: String) -> UUID {
        let b = Array(SHA256.hash(data: Data(id.utf8)))
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
    }

    // MARK: The page (TwogetherNative)

    /// The page shows the call `id`: rings for it, unless its push does already.
    func ringHere(_ id: String, name: String, from: String, server: String) {
        let uuid = Self.uuid(id)
        over.remove(id) // someone may be added to a call again
        here = uuid
        if calls[uuid] == nil { ring(uuid, Incoming(id: id, from: from, video: false, server: server, name: name), server: server) }
    }

    func stopHere() {
        if let here { stop(here) }
        here = nil
    }

    /// The page shows the call `id` no more: answered or declined there, or over.
    func finish(_ id: String) {
        over.insert(id)
        stop(Self.uuid(id))
    }

    private func stop(_ uuid: UUID) {
        if calls[uuid] != nil { end(uuid, reason: .answeredElsewhere) }
    }

    /// The accepted call's page, once: called when the app comes on screen.
    func takeAccepted() -> URL? {
        guard let (uuid, link) = accepted else { return nil }
        end(uuid, reason: .answeredElsewhere) // the page has it now
        return link
    }

    // MARK: PushKit

    func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
        let token = credentials.token.map { String(format: "%02x", $0) }.joined()
        self.token = token
        Push.send(token: token)
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        token = nil
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                      for type: PKPushType, completion: @escaping () -> Void) {
        switch parsePush(payload.dictionaryPayload) {
        case .incoming(let call)?:
            let uuid = Self.uuid(call.id)
            guard let account = Push.account, sameOrigin(call.server, account.server),
                  main?.inCall != true, // the page shows it (call waiting)
                  !(main?.showsCalls == true && over.contains(call.id)) // answered or declined there already
            else { return reportEnded(uuid, completion) }
            ring(uuid, call, server: account.server) { [self] rings in
                completion()
                guard rings else { return }
                inBackground { // the caller sees that it rings
                    if await account.rings(call.id) == 404 { self.stop(uuid) } // over: this push came late
                }
            }
        case .cancelled(let id, let missed)?:
            reportEnded(Self.uuid(id), completion)
            if let missed, let account = Push.account, sameOrigin(missed.server, account.server), main?.showsCalls != true {
                Missed.notify(missed, account: account)
            }
        case nil:
            reportEnded(UUID(), completion)
        }
    }

    /// Rings for `call`. The page and the push may both ask, in any order: iOS refuses to report a call
    /// twice, so it rings once. `done` gets whether this made it ring.
    private func ring(_ uuid: UUID, _ call: Incoming, server: String, done: @escaping (Bool) -> Void = { _ in }) {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: call.from)
        update.localizedCallerName = call.shown
        update.hasVideo = call.video
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        let known = calls[uuid]
        let since = known?.since ?? Date()
        calls[uuid] = (call, server, since)
        if known != nil { provider.reportCall(with: uuid, updated: update) } // the page doesn't say whether it's a video call
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            DispatchQueue.main.async { [self] in
                // A Focus (Do Not Disturb) or a blocked caller: it doesn't ring.
                if error != nil && known == nil { calls[uuid] = nil }
                done(error == nil)
            }
        }
        if known != nil { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.ringSeconds) { [self] in
            if calls[uuid]?.since == since && accepted?.uuid != uuid { end(uuid, reason: .unanswered) }
        }
    }

    /// Reports `uuid` as iOS requires, and ends it: a ringing call stops (reporting it again
    /// only fails); any other shows for a moment at most. A call in the web app goes on.
    private func reportEnded(_ uuid: UUID, _ completion: @escaping () -> Void) {
        provider.reportNewIncomingCall(with: uuid, update: CXCallUpdate()) { _ in
            DispatchQueue.main.async { [self] in
                end(uuid, reason: .remoteEnded)
                completion()
            }
        }
    }

    private func end(_ uuid: UUID, reason: CXCallEndedReason) {
        calls[uuid] = nil
        if accepted?.uuid == uuid { accepted = nil }
        provider.reportCall(with: uuid, endedAt: nil, reason: reason)
    }

    // MARK: CallKit

    func providerDidReset(_ provider: CXProvider) {
        calls.removeAll()
        accepted = nil
    }

    /// The call runs in the web app, which needs the app on screen: on the lock screen it starts
    /// once the user unlocks and opens the app (Android asks to unlock first, too).
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        let uuid = action.callUUID
        guard let ringing = calls[uuid] else { return action.fail() }
        action.fulfill()
        guard ringing.call.id != Self.check, let link = URL(string: acceptUrl(ringing.server, ringing.call.id)) else {
            return end(uuid, reason: .remoteEnded)
        }
        accepted = (uuid, link)
        if UIApplication.shared.applicationState == .active { main?.openAccepted() }
    }

    /// Declined, or hung up before the app was on screen.
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        action.fulfill()
        if accepted?.uuid == action.callUUID { accepted = nil }
        guard let id = calls.removeValue(forKey: action.callUUID)?.call.id, id != Self.check, let account = Push.account else { return }
        main?.declined(id)
        inBackground { _ = await account.decline(id) }
    }
}
