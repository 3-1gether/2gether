@testable import Twogether
import XCTest

/// Shared/ScreenSocket.swift: the shared screen's way from the broadcast extension to the app.
final class ScreenSocketTests: XCTestCase {
    /// Short: a socket's path has room for about a hundred characters.
    private let path = "/tmp/2g-\(UInt32.random(in: 0 ... .max))"
    private let receiver = ScreenReceiver()

    override func tearDown() {
        receiver.stop()
        unlink(path)
    }

    /// The extension's side runs off the main queue, as the app's needs it.
    private func inExtension(_ work: @escaping () -> Void) { DispatchQueue.global().async(execute: work) }

    func testFramesArriveWholeAndInOrder() {
        // Larger than a socket takes at once, and one byte.
        let frames = [Data((0..<700_000).map { UInt8(truncatingIfNeeded: $0 &* 31) }), Data([7]), Data(repeating: 1, count: 5000)]
        var got: [Data] = []
        let started = expectation(description: "started"), ended = expectation(description: "ended")
        receiver.started = { started.fulfill() }
        receiver.frame = { jpeg, next in
            got.append(jpeg)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.02, execute: next) // the page takes its time
        }
        receiver.ended = { ended.fulfill() }
        XCTAssertTrue(receiver.listen(at: path))
        inExtension { [path] in
            guard let socket = ScreenSocket.connect(to: path) else { return XCTFail("not connected") }
            for frame in frames { XCTAssertTrue(ScreenSocket.send(frame, to: socket)) }
            shutdown(socket, Int32(SHUT_RDWR)) // the user stopped sharing
        }
        wait(for: [started, ended], timeout: 10, enforceOrder: true)
        XCTAssertEqual(got, frames)
        XCTAssertFalse(receiver.connected)
    }

    func testTheAppStopsTheExtension() {
        let stopped = expectation(description: "the extension saw it"), ended = expectation(description: "ended")
        receiver.started = { [receiver] in receiver.stop() }
        receiver.ended = { ended.fulfill() }
        XCTAssertTrue(receiver.listen(at: path))
        inExtension { [path] in
            guard let socket = ScreenSocket.connect(to: path) else { return XCTFail("not connected") }
            XCTAssertNil(ScreenSocket.receive(from: socket)) // waits until the app closes it
            XCTAssertFalse(ScreenSocket.send(Data([1]), to: socket)) // and doesn't end the process (SIGPIPE)
            stopped.fulfill()
        }
        wait(for: [stopped, ended], timeout: 10)
        // The next share in the same call.
        receiver.started = nil
        XCTAssertTrue(receiver.listen(at: path))
    }

    func testNobodyWaits() {
        XCTAssertNil(ScreenSocket.connect(to: path)) // not in a call
        XCTAssertFalse(receiver.listen(at: "/tmp/" + String(repeating: "x", count: 200)))
        // Stopped before the user allowed it: the extension finds nobody.
        XCTAssertTrue(receiver.listen(at: path))
        receiver.stop()
        let gone = expectation(description: "closed")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [path] in
            XCTAssertNil(ScreenSocket.connect(to: path))
            gone.fulfill()
        }
        wait(for: [gone], timeout: 5)
    }

    func testRefusesALengthNoFrameHas() {
        let ended = expectation(description: "ended")
        receiver.frame = { _, _ in XCTFail("not a frame") }
        receiver.ended = { ended.fulfill() }
        XCTAssertTrue(receiver.listen(at: path))
        inExtension { [path] in
            guard let socket = ScreenSocket.connect(to: path) else { return XCTFail("not connected") }
            let bytes: [UInt8] = [0xFF, 0xFF, 0xFF, 0xFF, 1, 2, 3]
            XCTAssertEqual(write(socket, bytes, bytes.count), bytes.count)
        }
        wait(for: [ended], timeout: 10)
    }

    func testOnlyTheNewestFrameWaits() {
        var used: [Int] = [], times: [Date] = []
        let last = expectation(description: "the last one")
        let frames = Newest<Int>(interval: 0.1) { value in
            used.append(value)
            times.append(Date())
            Thread.sleep(forTimeInterval: 0.15) // slower than they come
            if value == 50 { last.fulfill() }
        }
        inExtension {
            for i in 1...50 {
                frames.put(i)
                Thread.sleep(forTimeInterval: 0.01)
            }
        }
        wait(for: [last], timeout: 10)
        XCTAssertEqual(used, used.sorted())
        XCTAssertLessThan(used.count, 8) // of 50, in half a second
        for (a, b) in zip(times, times.dropFirst()) { XCTAssertGreaterThan(b.timeIntervalSince(a), 0.09) }
    }

    func testSizes() {
        XCTAssertTrue(sharedSize(1179, 2556) == (590, 1280)) // an iPhone, upright
        XCTAssertTrue(sharedSize(2556, 1179) == (1280, 590))
        XCTAssertTrue(sharedSize(2064, 2752) == (960, 1280)) // an iPad
        XCTAssertTrue(sharedSize(751, 1001) == (750, 1000)) // even, never larger
        XCTAssertTrue(sharedSize(5000, 1) == (1280, 2))
    }
}
