import CallKit
import CryptoKit
import PushKit
import UIKit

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

    static func register(server: String, session: String) {
        defaults.set(server, forKey: keyServer)
        defaults.set(session, forKey: keySession)
        if let token = Ringer.shared.token { send(token: token) } // else once PushKit has one
    }

    /// Also when PushKit gives a new token.
    static func send(token: String) {
        guard let account else { return }
        Task {
            if (200..<300).contains(await account.addPushToken(token, platform: platform)) {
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
                  main?.ringsItself != true // the calls page on screen rings by itself
            else { return reportEnded(uuid, completion) }
            ring(uuid, call, server: account.server, completion)
        case .cancelled(let id)?:
            reportEnded(Self.uuid(id), completion)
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
