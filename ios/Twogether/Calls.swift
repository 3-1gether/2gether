import CryptoKit
import Foundation
import Security

// The calls protocol (docs/calls-api.md) without UIKit, so unit tests run it; Calls.kt on Android.

/// A VoIP push from the server: the same data as Android's FCM messages.
enum CallPush: Equatable {
    case incoming(Incoming)
    /// Stop ringing; `missed` is the call when the user missed it (not declined or answered elsewhere).
    case cancelled(id: String, missed: Incoming? = nil)
}

/// `from` is the caller's username; `name` the name they chose, empty if none; `avatar` their picture's version, 0 if none.
struct Incoming: Equatable {
    var id: String
    var from: String
    var video: Bool
    var server: String
    var name = ""
    var avatar: Int64 = 0

    /// What to call the caller.
    var shown: String { name.isEmpty ? from : name }
}

/// Nil for anything malformed: the id ends up in URLs and API paths.
func parsePush(_ data: [AnyHashable: Any]) -> CallPush? {
    let value = { (key: String) in data[key] as? String }
    guard let id = value("id"), id.range(of: #"\A[A-Za-z0-9_-]{1,64}\z"#, options: .regularExpression) != nil else { return nil }
    // The server sends "caller" (FCM rejects the key "from"); "from" is accepted too.
    let call: Incoming? = {
        guard let from = value("caller") ?? value("from"), !from.isEmpty, let server = value("server") else { return nil }
        return Incoming(
            id: id, from: from, video: value("video") == "1", server: server,
            name: value("name")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
            avatar: value("avatar").flatMap { Int64($0) } ?? 0)
    }()
    switch value("type") {
    case "incoming":
        return call.map { .incoming($0) }
    case "cancelled":
        return .cancelled(id: id, missed: value("missed") == "1" ? call : nil)
    default:
        return nil
    }
}

/// Same scheme, host and port (default ports filled in); false if either isn't a URL.
func sameOrigin(_ a: String?, _ b: String?) -> Bool {
    guard let origin = originOf(a) else { return false }
    return origin == originOf(b)
}

private func originOf(_ url: String?) -> String? {
    guard let url, let c = URLComponents(string: url.trimmingCharacters(in: .whitespaces)),
          let scheme = c.scheme?.lowercased(), let host = c.host?.lowercased(), !host.isEmpty else { return nil }
    return "\(scheme)://\(host):\(c.port ?? (scheme == "https" ? 443 : 80))"
}

/// The server's calls web app, which rings by itself.
func isCallsPage(_ url: String?, _ server: String) -> Bool {
    guard sameOrigin(url, server), let path = URLComponents(string: url!.trimmingCharacters(in: .whitespaces))?.path else { return false }
    return path == "/calls" || path.hasPrefix("/calls/")
}

private func trimSlashes(_ s: String) -> String {
    var s = s
    while s.hasSuffix("/") { s.removeLast() }
    return s
}

func acceptUrl(_ server: String, _ id: String) -> String { "\(trimSlashes(server))/calls/#accept=\(id)" }

/// Calls `user` back from the web app (a missed-call notification).
func callUrl(_ server: String, _ user: String, _ video: Bool) -> String {
    "\(trimSlashes(server))/calls/#call=\(user.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? user)&video=\(video ? 1 : 0)"
}

func apiUrl(_ server: String, _ path: String) -> String { "\(trimSlashes(server))/calls-api/v1/\(path)" }

/// Where the fingerprint of the certificate the user trusted for a server is kept.
func pinKey(host: String, port: Int) -> String { "pin:\(host.lowercased()):\(port)" }

func pinKey(server: String) -> String? {
    guard let c = URLComponents(string: server), let host = c.host else { return nil }
    return pinKey(host: host, port: c.port ?? (c.scheme?.lowercased() == "http" ? 80 : 443))
}

/// The calls API as the signed-in user; `pin` is the certificate fingerprint the user trusted for the server.
struct CallsAccount {
    let server: String
    let session: String
    let pin: String?

    /// `version` is this app's, as the back office shows it: "1.1 (2)".
    func addPushToken(_ token: String, platform: String, version: String) async -> Int {
        let body = try? JSONSerialization.data(withJSONObject: ["token": token, "platform": platform, "version": version])
        return await send("POST", apiUrl(server, "push"), body: body)
    }

    func removePushToken(_ token: String) async -> Int {
        await send("DELETE", apiUrl(server, "push/" + (token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? token)))
    }

    func decline(_ id: String) async -> Int {
        await send("POST", apiUrl(server, "calls/\(id)/decline"))
    }

    /// The HTTP status, or 0 if the server couldn't be reached.
    func send(_ method: String, _ url: String, body: Data? = nil) async -> Int {
        guard let url = URL(string: url) else { return 0 }
        // Short: a decline runs in the little background time iOS gives.
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = method
        request.setValue("Bearer \(session)", forHTTPHeaderField: "Authorization")
        if method == "POST" {
            if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
            request.httpBody = body ?? Data() // always a Content-Length: some proxies refuse a POST without one
        }
        let urlSession = URLSession(configuration: .ephemeral, delegate: PinnedTrust(pin: pin), delegateQueue: nil)
        defer { urlSession.finishTasksAndInvalidate() }
        guard let response = try? await urlSession.data(for: request).1 else { return 0 }
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }
}

/// The system's trust, plus the one certificate the user trusted for this server in the app.
final class PinnedTrust: NSObject, URLSessionDelegate {
    private let pin: String?

    init(pin: String?) { self.pin = pin }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        // A pinned self-signed certificate rarely names the host; the pin identifies the server instead.
        if let trust = challenge.protectionSpace.serverTrust, let pin, leafFingerprint(trust) == pin {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            completionHandler(.performDefaultHandling, nil)
        }
    }
}

/// The fingerprint the certificate prompt shows and pins, in the Android app's format.
func fingerprint(_ der: Data) -> String {
    SHA256.hash(data: der).map { String(format: "%02X", $0) }.joined(separator: ":")
}

/// The fingerprint of the server's own certificate.
func leafFingerprint(_ trust: SecTrust) -> String? {
    guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else { return nil }
    return fingerprint(SecCertificateCopyData(leaf) as Data)
}
