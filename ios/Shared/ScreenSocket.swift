import Foundation

// How the shared screen gets from the broadcast extension to the app, without ReplayKit or UIKit,
// so unit tests run it. An iPhone captures the screen in a process of its own (Broadcast/), which
// may pass it on through what both share as an App Group: here a UNIX domain socket in its folder
// (developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.application-groups).

/// Each frame on the socket is its length (4 bytes, big endian), then a JPEG.
enum ScreenSocket {
    /// Far above a frame's size: anything longer isn't one.
    static let maxFrame = 4 << 20

    /// Waits for the extension at `path`; the listening socket, or nil.
    static func listen(at path: String) -> Int32? {
        unlink(path) // an earlier share's
        return open(path) { bind($0, $1, $2) == 0 && Foundation.listen($0, 1) == 0 }
    }

    static func connect(to path: String) -> Int32? {
        open(path) { Foundation.connect($0, $1, $2) == 0 }
    }

    private static func open(_ path: String, _ use: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Bool) -> Int32? {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8) + [0]
        guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        noSignal(fd)
        let ok = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { use(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        if !ok { close(fd) }
        return ok ? fd : nil
    }

    /// Writing to a socket the other side closed fails, instead of ending the process (SIGPIPE).
    static func noSignal(_ fd: Int32) {
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    }

    /// Blocks until the other side has taken most of it; false once it closed the socket.
    static func send(_ frame: Data, to fd: Int32) -> Bool {
        let length = UInt32(frame.count)
        let message = Data([24, 16, 8, 0].map { UInt8(truncatingIfNeeded: length >> $0) }) + frame
        return message.withUnsafeBytes { bytes in
            var sent = 0
            while sent < bytes.count {
                let n = write(fd, bytes.baseAddress! + sent, bytes.count - sent)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { return false }
                sent += n
            }
            return true
        }
    }

    /// Blocks until a whole frame is here; nil once the other side closed the socket.
    static func receive(from fd: Int32) -> Data? {
        guard let head = read(4, from: fd) else { return nil }
        let length = head.reduce(0) { $0 << 8 | Int($1) }
        return (1...maxFrame).contains(length) ? read(length, from: fd) : nil
    }

    private static func read(_ count: Int, from fd: Int32) -> Data? {
        var data = Data(count: count)
        let whole = data.withUnsafeMutableBytes { bytes in
            var got = 0
            while got < count {
                let n = Foundation.read(fd, bytes.baseAddress! + got, count - got)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { return false }
                got += n
            }
            return true
        }
        return whole ? data : nil
    }
}

/// The app's end: one share at a time. Everything but the reading is on the main queue.
final class ScreenReceiver {
    /// The user started sharing.
    var started: (() -> Void)?
    /// A frame; the next is read once `next` is called, so a slow page gets fewer frames, not late ones.
    var frame: ((_ jpeg: Data, _ next: @escaping () -> Void) -> Void)?
    /// A share that had started is over, from either side.
    var ended: (() -> Void)?

    private var listener: DispatchSourceRead?
    private var connection: Int32?
    private let reading = DispatchQueue(label: "screen", qos: .userInitiated)

    var connected: Bool { connection != nil }

    /// Waits for the extension at `path`; false if it can't.
    func listen(at path: String) -> Bool {
        if listener != nil || connected { return true }
        guard let fd = ScreenSocket.listen(at: path) else { return false }
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
        source.setEventHandler { [weak self] in
            let connection = accept(fd, nil, nil)
            guard connection >= 0 else { return }
            guard let self, self.connection == nil else { close(connection); return }
            self.stopListening()
            self.read(connection)
        }
        source.setCancelHandler { close(fd) }
        source.resume()
        listener = source
        return true
    }

    private func stopListening() {
        listener?.cancel()
        listener = nil
    }

    private func read(_ fd: Int32) {
        ScreenSocket.noSignal(fd)
        connection = fd
        started?()
        reading.async { [weak self] in
            let turn = DispatchSemaphore(value: 0)
            while let jpeg = ScreenSocket.receive(from: fd) {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.connection == fd, let frame = self.frame else { turn.signal(); return }
                    frame(jpeg) { turn.signal() }
                }
                turn.wait()
            }
            DispatchQueue.main.async { [weak self] in
                close(fd)
                guard let self, self.connection == fd else { return }
                self.connection = nil
                self.ended?()
            }
        }
    }

    /// Ends the share, or the waiting for one: the extension sees its socket close, and stops.
    func stop() {
        stopListening()
        if let connection { shutdown(connection, Int32(SHUT_RDWR)) }
    }
}

/// Passes on only the newest of the values it's given, one at a time and at most one per `interval`
/// (seconds): what came meanwhile is dropped, but never the last one.
final class Newest<Value> {
    private let interval: Double
    private let use: (Value) -> Void
    private let queue = DispatchQueue(label: "newest", qos: .userInitiated)
    private let lock = NSLock()
    private var value: Value?
    private var running = false
    private var next = DispatchTime.now()

    init(interval: Double, use: @escaping (Value) -> Void) {
        self.interval = interval
        self.use = use
    }

    func put(_ value: Value) {
        lock.lock()
        defer { lock.unlock() }
        self.value = value
        if !running {
            running = true
            queue.asyncAfter(deadline: next) { self.step() }
        }
    }

    private func step() {
        lock.lock()
        let newest = value
        value = nil
        next = .now() + interval
        lock.unlock()
        if let newest { use(newest) }
        lock.lock()
        defer { lock.unlock() }
        running = value != nil
        if running { queue.asyncAfter(deadline: next) { self.step() } }
    }
}

/// The size a `width` x `height` screen is sent at: 1280 px at most, as on Android, and even (video codecs want that).
func sharedSize(_ width: Int, _ height: Int) -> (width: Int, height: Int) {
    let scale = min(1, 1280 / Double(max(width, height, 1)))
    let even = { (side: Int) in max(2, Int(Double(side) * scale) & ~1) }
    return (even(width), even(height))
}
