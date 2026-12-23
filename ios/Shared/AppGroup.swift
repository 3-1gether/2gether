import Foundation

/// What the app and its broadcast extension share: the group is named after the app's bundle id
/// (APP_ID in project.yml), and the extension's id is that and ".broadcast".
enum AppGroup {
    static let app = (Bundle.main.bundleIdentifier ?? "").replacingOccurrences(of: ".broadcast", with: "")
    static let broadcast = app + ".broadcast"

    /// Where the shared screen goes (ScreenSocket); nil for a build signed without the App Group.
    static var screen: String? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + app)?.appendingPathComponent("screen").path
    }
}
