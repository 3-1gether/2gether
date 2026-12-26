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
        // Anyone can pick any name: the username stays beside it.
        XCTAssertEqual(Incoming(id: "id1", from: "alice", video: true, server: server, name: "Mom").shown, "Mom (alice)")
        XCTAssertEqual(Incoming(id: "id1", from: "alice", video: true, server: server).shown, "alice")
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

    func testReadsATypedOrPastedAddress() {
        for typed in ["family.example", " family.example/ ", "https://family.example", "HTTPS://family.example/calls/", "https://family.example/calls/?x=1"] {
            XCTAssertEqual(typedAddress(typed)?.server, "https://family.example/")
            XCTAssertEqual(typedAddress(typed)?.page, "https://family.example/calls/")
        }
        let invite = "https://family.example:8443/calls/#u=alice&code=a-B_1"
        for pasted in ["https://family.example:8443/invite/alice?code=a-B_1", "Join us:\nhttps://family.example:8443/invite/alice?code=a-B_1. See you!",
                       "family.example:8443/invite/alice?code=a-B_1", invite, "https://family.example:8443/calls/?u=alice&code=a-B_1",
                       "twogether://family.example:8443/calls/#u=alice&code=a-B_1"] {
            XCTAssertEqual(typedAddress(pasted)?.server, "https://family.example:8443/")
            XCTAssertEqual(typedAddress(pasted)?.page, invite)
        }
        XCTAssertEqual(typedAddress("https://family.example/invite/al+ice")?.page, "https://family.example/calls/#u=al%2Bice")
        XCTAssertEqual(typedAddress("https://family.example/calls/#call=eve&video=1")?.page, "https://family.example/calls/")
        for wrong in ["", "https://", "my server", "ftp://family.example", "https://family.example@evil.example/"] {
            XCTAssertNil(typedAddress(wrong), wrong)
        }
    }

    func testBuildsUrls() {
        XCTAssertEqual(acceptUrl("https://host:8443", "id1"), "https://host:8443/calls/#accept=id1")
        XCTAssertEqual(acceptUrl("https://host:8443/", "id1"), "https://host:8443/calls/#accept=id1")
        XCTAssertEqual(apiUrl("https://host/", "push"), "https://host/calls-api/v1/push")
    }

    func testOneCallKitIdPerCall() {
        XCTAssertEqual(Ringer.uuid("id1"), Ringer.uuid("id1"))
        XCTAssertNotEqual(Ringer.uuid("id1"), Ringer.uuid("id2"))
    }
}
