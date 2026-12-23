import CoreImage
import ImageIO
import ReplayKit
import UniformTypeIdentifiers

/// Captures the phone's screen for a call (docs/calls-api.md, startScreenShare), as ScreenShare.kt
/// does on Android: iOS runs it, in a process of its own, while the user shares the screen. The app
/// waits for the frames (Shared/ScreenSocket.swift) and hands them to the page.
/// shortcut: Apple deprecated these extensions in iOS 27 for ScreenCaptureKit, which works in the app
/// itself; move there once iOS drops them, or once it keeps capturing with the app in the background.
final class SampleHandler: RPBroadcastSampleHandler {
    /// In software: iOS limits what a process that isn't on screen may do on the GPU.
    private let context = CIContext(options: [.useSoftwareRenderer: true, .cacheIntermediates: false])
    /// Never closed here, as two threads use it: iOS ends the process after the broadcast.
    private var socket: Int32?
    private var finished = false
    /// At most ten frames a second, as on Android. Two at a time are held here (the one being sent and
    /// the newest): an extension gets little memory.
    private lazy var frames = Newest<CMSampleBuffer>(interval: 0.1) { [weak self] buffer in
        autoreleasepool {
            guard let self, let socket = self.socket, let jpeg = self.jpeg(buffer) else { return }
            _ = ScreenSocket.send(jpeg, to: socket) // closed: the reading below ends the broadcast
        }
    }

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard let path = AppGroup.screen, let socket = ScreenSocket.connect(to: path) else {
            // Started from iOS's own controls, not from a call: iOS shows this text.
            return finishBroadcastWithError(NSError(
                domain: RPRecordingErrorDomain, code: RPRecordingErrorCode.failedToStart.rawValue,
                userInfo: [NSLocalizedDescriptionKey: NSLocalizedString("share_from_call", comment: "")]))
        }
        self.socket = socket
        // The app sends nothing: reading ends when it closes the socket, as the call or the sharing is over.
        DispatchQueue.global().async { [weak self] in
            _ = ScreenSocket.receive(from: socket)
            guard let self, !self.finished else { return }
            // Without an error, so that iOS shows none (Swift has no way to say so; LiveKit's SDK does the same from Objective-C).
            self.perform(#selector(RPBroadcastSampleHandler.finishBroadcastWithError(_:)), with: nil)
        }
    }

    /// The user stopped it, with iOS's own controls.
    override func broadcastFinished() {
        finished = true
        if let socket { shutdown(socket, Int32(SHUT_RDWR)) }
    }

    override func processSampleBuffer(_ buffer: CMSampleBuffer, with type: RPSampleBufferType) {
        if type == .video { frames.put(buffer) } // no sound, as on Android
    }

    private func jpeg(_ buffer: CMSampleBuffer) -> Data? {
        guard let pixels = CMSampleBufferGetImageBuffer(buffer) else { return nil }
        var image = CIImage(cvPixelBuffer: pixels)
        // The screen always comes upright, with how the phone is held beside it.
        if let held = CMGetAttachment(buffer, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil) as? NSNumber,
           let orientation = CGImagePropertyOrientation(rawValue: held.uint32Value) {
            image = image.oriented(orientation)
        }
        let whole = image.extent
        let size = sharedSize(Int(whole.width), Int(whole.height))
        image = image.transformed(by: CGAffineTransform(scaleX: CGFloat(size.width) / whole.width, y: CGFloat(size.height) / whole.height))
        let area = CGRect(x: image.extent.minX, y: image.extent.minY, width: CGFloat(size.width), height: CGFloat(size.height))
        let data = NSMutableData()
        guard let picture = context.createCGImage(image, from: area),
              let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(file, picture, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }
}
