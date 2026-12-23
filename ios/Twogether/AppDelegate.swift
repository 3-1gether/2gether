import UIKit
import UserNotifications

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// "Call back" tapped before the screen was ready: the page it opens.
    static var pendingLink: URL?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Now, not with the screen: a VoIP push may start the app in the background, without one.
        Ringer.shared.start()
        UNUserNotificationCenter.current().delegate = self
        Missed.setUp()
        return true
    }

    /// "Call back" on a missed call; a plain tap only opens the app.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        if response.actionIdentifier == Missed.callBack,
           let link = (response.notification.request.content.userInfo["link"] as? String).flatMap(URL.init(string:)) {
            if let main = Ringer.shared.main { main.open(link: link) } else { Self.pendingLink = link }
        }
        done()
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: nil, sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let main = MainViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = MainViewController.style(UserDefaults.standard.string(forKey: MainViewController.keyTheme))
        window.rootViewController = main
        window.makeKeyAndVisible()
        self.window = window
        main.start(link: options.urlContexts.first?.url ?? AppDelegate.pendingLink)
        AppDelegate.pendingLink = nil
    }

    /// twogether:// links.
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url { main.open(link: url) }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        main.becameActive()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        main.leaving()
    }
}
