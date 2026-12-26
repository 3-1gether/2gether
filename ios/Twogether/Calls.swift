import Foundation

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

    /// What to call the caller: "Mom (mom)"; the username stays visible, as anyone can pick any name.
    var shown: String { name.isEmpty ? from : "\(name) (\(from))" }
}

/// Nil for anything malformed: the id ends up in URLs and API paths.
func parsePush(_ data: [AnyHashable: Any]) -> CallPush? {
    let value = { (key: String) in data[key] as? String }
    guard let id = value("id"), isCallId(id) else { return nil }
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

func isCallId(_ id: String) -> Bool { id.range(of: #"\A[A-Za-z0-9_-]{1,64}\z"#, options: .regularExpression) != nil }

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

/// What was typed or pasted as the server's address, maybe a message pasted whole: the server, and
/// the page to open there, its calls page or what an invite or sign-in link opens
/// (docs/calls-api.md, Invite links). Nil if it's no address.
func typedAddress(_ text: String) -> (server: String, page: String)? {
    var link = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let range = text.range(of: #"(https?|twogether)://[^\s<>"]+"#, options: [.regularExpression, .caseInsensitive]) {
        link = String(text[range])
        while let last = link.last, ".,)".contains(last) { link.removeLast() }
    }
    if !link.contains("://") { link = "https://" + link }
    guard !link.contains(where: \.isWhitespace), let c = URLComponents(string: link), let scheme = c.scheme?.lowercased(),
          ["http", "https", "twogether"].contains(scheme), let host = c.host, !host.isEmpty, c.user == nil, c.password == nil else { return nil }
    let name = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    let server = "\(scheme == "http" ? "http" : "https")://\(name)\(c.port.map { ":\($0)" } ?? "")/"
    let path = c.percentEncodedPath, query = c.percentEncodedQuery ?? "", fragment = c.percentEncodedFragment ?? ""
    var invite = ""
    if path.hasPrefix("/invite/") {
        invite = "u=" + path.dropFirst("/invite/".count).replacingOccurrences(of: "+", with: "%2B") + (query.isEmpty ? "" : "&" + query)
    } else if query.hasPrefix("u=") {
        invite = query
    } else if fragment.hasPrefix("u=") { // never #call=, #accept= or #decline=, which act at once
        invite = fragment
    }
    return (server, server + "calls/" + (invite.isEmpty ? "" : "#" + invite))
}

/// Calls `user` back from the web app (a missed-call notification).
func callUrl(_ server: String, _ user: String, _ video: Bool) -> String {
    "\(trimSlashes(server))/calls/#call=\(user.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? user)&video=\(video ? 1 : 0)"
}

func apiUrl(_ server: String, _ path: String) -> String { "\(trimSlashes(server))/calls-api/v1/\(path)" }

/// The calls API as the signed-in user, over a connection the system trusts (no exceptions).
struct CallsAccount {
    let server: String
    let session: String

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

    /// Tells the caller that this phone rings (docs/calls-api.md, Ring status), without how loud: iOS
    /// tells apps neither the ring volume nor whether the phone is on silent.
    func rings(_ id: String) async -> Int {
        await send("POST", apiUrl(server, "calls/\(id)/ringer"), body: Data(#"{"ringer":"sound"}"#.utf8))
    }

    /// A user's picture (a small JPEG), or nil; `version` 0 if they have none.
    func picture(_ user: String, _ version: Int64) async -> Data? {
        let name = user.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? user
        guard version > 0, let url = URL(string: apiUrl(server, "avatars/\(name)?v=\(version)")) else { return nil }
        let (status, data) = await fetch(URLRequest(url: url, timeoutInterval: 2)) // what shows it waits for it
        return status == 200 && (1...256 * 1024).contains(data.count) ? data : nil // the server's limit
    }

    /// The HTTP status, or 0 if the server couldn't be reached.
    func send(_ method: String, _ url: String, body: Data? = nil) async -> Int {
        guard let url = URL(string: url) else { return 0 }
        // Short: a decline runs in the little background time iOS gives.
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = method
        if method == "POST" {
            if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
            request.httpBody = body ?? Data() // always a Content-Length: some proxies refuse a POST without one
        }
        return await fetch(request).status
    }

    private func fetch(_ request: URLRequest) async -> (status: Int, data: Data) {
        var request = request
        request.setValue("Bearer \(session)", forHTTPHeaderField: "Authorization")
        let urlSession = URLSession(configuration: .ephemeral)
        defer { urlSession.finishTasksAndInvalidate() }
        guard let (data, response) = try? await urlSession.data(for: request) else { return (0, Data()) }
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }
}
