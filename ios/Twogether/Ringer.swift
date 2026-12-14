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
        return CallsAccount(server: server, session: session, pin: pinKey(server: server).flatMap { defaults.string(forKey: $0) })
    }

    /// "1.1 (2)": the version and build, as the back office shows them.
    static var version: String {
        let info = Bundle.main.infoDictionary ?? [:]
        return "\(info["CFBundleShortVersionString"] as? String ?? "?") (\(info["CFBundleVersion"] as? String ?? "?"))"
    }

    static func register(server: String, session: String) {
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

    static func notify(_ call: Incoming, server: String) {
        let content = UNMutableNotificationContent()
        content.title = L(call.video ? "missed_video" : "missed_voice")
        // The username stays visible: anyone can pick any name.
        content.body = call.name.isEmpty ? call.from : "\(call.name) (\(call.from))"
        content.categoryIdentifier = category
        content.sound = .default
        content.userInfo = ["link": callUrl(server, call.from, call.video)]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "missed-" + call.id, content: content, trigger: nil))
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

/// Incoming calls: VoIP pushes (PushKit) shown with the system's call screen (CallKit), also over
/// the lock screen. iOS stops delivering VoIP pushes to an app that doesn't report each one to
/// CallKit at once, so even a push that shouldn't ring reports a call, and ends it.
final class Ringer: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
    static let shared = Ringer()
    private static let ringSeconds = 45.0

    /// This device's VoIP push token (hex), once PushKit has given it.
    private(set) var token: String?
    /// The app's screen, which runs calls in the web app.
    weak var main: MainViewController?

    private let registry = PKPushRegistry(queue: .main)
    private let provider: CXProvider
    /// Calls reported to CallKit: ringing, or the one answered.
    private var calls: [UUID: (call: Incoming, server: String)] = [:]
    private var answered: UUID?
    /// The accepted call's page, until the app is on screen: the call runs in the web app.
    private var pendingAccept: URL?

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

    /// The same CallKit id for a call's incoming and cancelled pushes.
    static func uuid(_ id: String) -> UUID {
        let b = Array(SHA256.hash(data: Data(id.utf8)))
        return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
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
                  main?.ringsItself != true, // the calls page on screen rings by itself
                  main?.inCall != true // in a call, the page shows it (call waiting)
            else { return reportEnded(uuid, completion) }
            ring(uuid, call, server: account.server, completion)
        case .cancelled(let id, let missed)?:
            reportEnded(Self.uuid(id), completion)
            if let missed, let account = Push.account, sameOrigin(missed.server, account.server), main?.ringsItself != true {
                Missed.notify(missed, server: account.server)
            }
        case nil:
            reportEnded(UUID(), completion)
        }
    }

    private func ring(_ uuid: UUID, _ call: Incoming, server: String, _ completion: @escaping () -> Void) {
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: call.from)
        // The username stays visible: anyone can pick any name.
        update.localizedCallerName = call.name.isEmpty ? call.from : "\(call.name) (\(call.from))"
        update.hasVideo = call.video
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        let known = calls[uuid] != nil // the same push delivered twice
        calls[uuid] = (call, server)
        provider.reportNewIncomingCall(with: uuid, update: update) { error in
            DispatchQueue.main.async { [self] in
                // Do Not Disturb or a blocked caller: it doesn't ring.
                if error != nil && !known { calls[uuid] = nil }
                completion()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.ringSeconds) { [self] in
            if calls[uuid] != nil && answered != uuid { end(uuid, reason: .unanswered) }
        }
    }

    /// Reports `uuid` as iOS requires, and ends it: a ringing call stops (reporting it again
    /// only fails); any other shows for a moment at most. A call in the web app goes on.
    private func reportEnded(_ uuid: UUID, _ completion: @escaping () -> Void) {
        provider.reportNewIncomingCall(with: uuid, update: CXCallUpdate()) { _ in
            DispatchQueue.main.async { [self] in
                if uuid != answered || main?.inCall != true { end(uuid, reason: .remoteEnded) }
                completion()
            }
        }
    }

    private func end(_ uuid: UUID, reason: CXCallEndedReason) {
        calls[uuid] = nil
        if answered == uuid {
            answered = nil
            pendingAccept = nil
        }
        provider.reportCall(with: uuid, endedAt: nil, reason: reason)
    }

    /// The calls page is on screen: it rings by itself (the server re-sends ringing calls when it connects).
    func stopRinging() {
        for uuid in calls.keys where uuid != answered { end(uuid, reason: .answeredElsewhere) }
    }

    /// The web app's call ended, so does CallKit's.
    func callEnded() {
        if let uuid = answered, pendingAccept == nil { end(uuid, reason: .remoteEnded) }
    }

    /// The accepted call's page, once: called when the app comes on screen.
    func takePendingAccept() -> URL? {
        defer { pendingAccept = nil }
        return pendingAccept
    }

    private func decline(_ id: String) {
        guard let account = Push.account else { return }
        let task = UIApplication.shared.beginBackgroundTask()
        Task { @MainActor in
            _ = await account.decline(id)
            UIApplication.shared.endBackgroundTask(task)
        }
    }

    // MARK: CallKit

    func providerDidReset(_ provider: CXProvider) {
        calls.removeAll()
        answered = nil
        pendingAccept = nil
    }

    /// The call runs in the web app, which needs the app on screen: on the lock screen it starts
    /// once the user unlocks and opens the app (Android asks to unlock first, too).
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard let ringing = calls[action.callUUID] else { return action.fail() }
        answered = action.callUUID
        pendingAccept = URL(string: acceptUrl(ringing.server, ringing.call.id))
        action.fulfill()
        if UIApplication.shared.applicationState == .active { main?.openPendingAccept() }
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        let uuid = action.callUUID
        if let ringing = calls.removeValue(forKey: uuid) {
            if uuid == answered && pendingAccept == nil {
                main?.hangUp() // the web app has the call
            } else {
                decline(ringing.call.id)
            }
        }
        if uuid == answered {
            answered = nil
            pendingAccept = nil
        }
        action.fulfill()
    }
}
