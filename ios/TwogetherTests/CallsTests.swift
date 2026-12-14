@testable import Twogether
import XCTest

/// Calls.swift, as android/app/src/test/…/CallsTest.kt tests Calls.kt.
final class CallsTests: XCTestCase {
    func testParsesIncomingAndCancelled() {
        let server = "https://host:8443"
        XCTAssertEqual(
            parsePush(["type": "incoming", "id": "AbC-_09xyzAbC-_09xyzAb", "caller": "alice", "video": "1", "server": server,
                       "name": " Alice ", "avatar": "1765615200123"]),
            .incoming(Incoming(id: "AbC-_09xyzAbC-_09xyzAb", from: "alice", video: true, server: server, name: "Alice", avatar: 1765615200123)))
        XCTAssertEqual(
            parsePush(["type": "incoming", "id": "id1", "from": "bob", "video": "0", "server": server]),
            .incoming(Incoming(id: "id1", from: "bob", video: false, server: server)))
        XCTAssertEqual(parsePush(["type": "cancelled", "id": "id1"]), .cancelled(id: "id1"))
        // Missed: who called, for the notification and "Call back".
        XCTAssertEqual(
            parsePush(["type": "cancelled", "id": "id1", "missed": "1", "caller": "alice", "name": "Alice", "avatar": "7",
                       "video": "1", "server": server]),
            .cancelled(id: "id1", missed: Incoming(id: "id1", from: "alice", video: true, server: server, name: "Alice", avatar: 7)))
        // Missed without the caller (an older server): just stop ringing.
        XCTAssertEqual(parsePush(["type": "cancelled", "id": "id1", "missed": "1"]), .cancelled(id: "id1"))
        XCTAssertEqual(callUrl("https://h:8443/", "a b&c", false), "https://h:8443/calls/#call=a%20b%26c&video=0")
    }

    func testRejectsMalformedPushes() {
        let ok: [String: String] = ["type": "incoming", "id": "id1", "caller": "bob", "video": "1", "server": "https://h"]
        XCTAssertNotNil(parsePush(ok))
        func with(_ key: String, _ value: String?) -> CallPush? {
            var d = ok
            d[key] = value
            return parsePush(d)
        }
        XCTAssertNil(with("server", nil))
        XCTAssertNil(with("caller", nil))
        XCTAssertNil(with("caller", ""))
        XCTAssertNil(with("id", nil))
        XCTAssertNil(with("type", "ringing"))
        // The id goes into URLs and API paths.
        XCTAssertNil(with("id", "../x"))
        XCTAssertNil(with("id", "a#decline=b"))
        XCTAssertNil(with("id", ""))
        XCTAssertNil(with("id", "abc\n"))
        XCTAssertNil(parsePush(["type": "cancelled", "id": "a/b"]))
    }

    func testMatchesOrigins() {
        XCTAssertTrue(sameOrigin("https://host:8443", "https://host:8443/"))
        XCTAssertTrue(sameOrigin("https://Host:8443/calls/#accept=x", "https://host:8443"))
        XCTAssertTrue(sameOrigin("https://host", "https://host:443/"))
        XCTAssertTrue(sameOrigin("http://host/", "http://host:80"))
        XCTAssertFalse(sameOrigin("https://host:8443", "https://host"))
        XCTAssertFalse(sameOrigin("http://host:8443", "https://host:8443"))
        XCTAssertFalse(sameOrigin("https://host.evil", "https://host"))
        XCTAssertFalse(sameOrigin("https://host@evil/", "https://host"))
        XCTAssertFalse(sameOrigin(nil, "https://host"))
        XCTAssertFalse(sameOrigin(nil, nil))
        XCTAssertFalse(sameOrigin("not a url", "not a url"))
        XCTAssertFalse(sameOrigin("about:blank", "about:blank"))
    }

    func testRecognisesTheCallsPage() {
        let server = "https://host:8443"
        XCTAssertTrue(isCallsPage("https://host:8443/calls/", server))
        XCTAssertTrue(isCallsPage("https://host:8443/calls/#accept=x", server))
        XCTAssertTrue(isCallsPage("https://host:8443/calls", server + "/"))
        XCTAssertFalse(isCallsPage("https://host:8443/group/calls/", server))
        XCTAssertFalse(isCallsPage("https://host:8443/callsx", server))
        XCTAssertFalse(isCallsPage("https://other:8443/calls/", server))
        XCTAssertFalse(isCallsPage(nil, server))
    }

    func testBuildsUrlsAndKeys() {
        XCTAssertEqual(acceptUrl("https://host:8443", "id1"), "https://host:8443/calls/#accept=id1")
        XCTAssertEqual(acceptUrl("https://host:8443/", "id1"), "https://host:8443/calls/#accept=id1")
        XCTAssertEqual(apiUrl("https://host/", "push"), "https://host/calls-api/v1/push")
        // The WebView's certificate prompt and the API calls find the same pin.
        XCTAssertEqual(pinKey(server: "https://Host:8443/"), pinKey(host: "host", port: 8443))
        XCTAssertEqual(pinKey(server: "https://host"), pinKey(host: "host", port: 443))
        XCTAssertEqual(fingerprint(Data([1, 2])), "A1:28:71:FE:E2:10:FB:86:19:29:1E:AE:A1:94:58:1C:BD:25:31:E4:B2:37:59:D2:25:F6:80:69:23:F6:32:22")
    }

    func testOneCallKitIdPerCall() {
        XCTAssertEqual(Ringer.uuid("id1"), Ringer.uuid("id1"))
        XCTAssertNotEqual(Ringer.uuid("id1"), Ringer.uuid("id2"))
    }
}
