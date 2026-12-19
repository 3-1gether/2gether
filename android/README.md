# 2gether for Android

A thin native shell around a 2gether server's calls app (`/calls/`, video and voice calls with up
to six people, see [../docs/calls-api.md](../docs/calls-api.md)); an address without one gets
"This address isn't a 2gether server." The web page does the call; the app adds what a browser
tab lacks on a phone:

- asks Android for camera and microphone when the page wants them;
- incoming calls ring while the app is closed (Firebase Cloud Messaging, through the server's
  own Firebase project, see below): a full-screen call screen over the lock screen, or a call
  notification with Accept and Decline; it tells the caller how the phone rings (sound,
  vibrate, silent, Do Not Disturb), and a contact may make it ring louder;
- shares the screen (view only); the others can point at things by drawing on it, shown over
  every app once the user allows "Display over other apps";
- updates itself from the server, which offers its APK (docs/calls-api.md, Android app updates);
- keeps the call alive in the background (foreground service with an "In a call"
  notification), keeps the screen on, and turns it off at your ear during voice calls;
- picture-in-picture when you leave the app during a call;
- downloads save to Downloads; file pickers work;
- self-signed certificates (a server's default without a certificate of its own): shows the SHA-256 fingerprint, and once you
  trust it, pins it for that host and warns if it ever changes;
- opens `twogether://host:port/…` links (as `https://host:port/…`), asking first when the link
  names a server other than the saved one; https links stay in the browser;
- shows the caller's name and picture on the incoming-call screen and notification;
- back from the server's front page returns to the server picker.

## Build

Needs JDK 17 or 21 and the Android SDK (platform 35, build-tools 37.0.0). On Arch Linux:

```sh
paru -S android-sdk-cmdline-tools-latest android-sdk-platform-tools android-sdk-build-tools android-platform-35
echo 'sdk.dir=/opt/android-sdk' > local.properties   # or set ANDROID_HOME
./gradlew assembleDebug
adb install app/build/outputs/apk/debug/app-debug.apk   # or copy the APK to the phone and open it
```

Android Studio (Ladybug or newer) also works: open this `android/` directory, then Run ▸ Run 'app'.

Requires Android 10 (API 29) or newer.

`./gradlew testDebugUnitTest` runs the unit tests.

### Ringing while closed (Firebase)

The app has no Firebase project built in, and the build needs no `google-services.json`. Each
server has its own project: when you sign in, the app asks the server for its project's public
IDs (`GET config`) and sets up Firebase with them, so one APK rings for any server. Setting up
the project is the server's side, done once: see the main [README](../README.md), Ringing
closed apps. With a server that has none, calls ring only while the calls page is open.

The app sets up Firebase once per start: after switching to a server with another Firebase
project, it rings from the app's next start on.

On Android 14 or newer the app asks once, after sign-in, to allow full-screen notifications,
which put incoming calls over the lock screen.

## Limits

- **Screen sharing** is always the whole screen: on Android 14 and newer the app doesn't offer
  sharing a single app.
- **Play Protect** may warn when the APK is installed from outside Google Play: the app can
  capture the screen, draw over other apps (once allowed) and install its own updates.
- **Plain http** servers load, but WebView only grants the camera and microphone to https
  pages, so use https (a self-signed certificate is fine).

## Publishing an APK

The APK holds no server address and no Firebase settings, so one build serves every server.
Sign release builds with a key of your own (`./gradlew assembleRelease`, then `apksigner sign
--ks <keystore> app/build/outputs/apk/release/app-release-unsigned.apk`) and keep using it:
Android only updates an app with an APK signed by the same key, so phones with an APK signed by
another key must uninstall it first. Keystores stay out of git (`.gitignore`).

A server offers its APK to the phones that use it: `data/app/android.apk` with
`data/app/android.json` (docs/calls-api.md, Android app updates). Raise `versionCode` and
`versionName` in `app/build.gradle.kts` for every APK put there.

## Google Play

`./gradlew bundlePlay` builds `app/build/outputs/bundle/play/app-play.aab` for Play Console:
the same app without its self-update (Play updates it instead; Play doesn't allow an app to
update itself; when opened, at most hourly, it suggests a newer version with Play's in-app update
dialog, then asks to restart once it's downloaded, never during a call), so without the `REQUEST_INSTALL_PACKAGES` permission and the update download's
file provider (`app/src/play/AndroidManifest.xml`), and with its own app ID, `you.me.twogether`
(`app.twogether` reads as the domain twogether.app, which isn't ours). For it to ring, add an
Android app with that package to the server's Firebase project and put the new
`google-services.json` (with both apps) on the server. It's signed with your upload key, set in
`keystore.properties` next to this README (git-ignored):

```properties
storeFile=/home/you/.android/2gether-upload.jks
storePassword=…
keyAlias=upload
keyPassword=…
```

Make the key once with `keytool -genkeypair -keystore ~/.android/2gether-upload.jks -storetype
PKCS12 -alias upload -keyalg RSA -keysize 4096 -validity 10000`, and back up the file and its
password. Play signs the app with its own key (Play App Signing) and accepts uploads signed with
this one; if it's lost, Play support can register a new one.

The Play app and a server's APK are two apps side by side on a phone, each signed in and ringing:
a phone moving to Play uninstalls the APK. Invite links open either. Play asks for a privacy
policy, also linked in the app's Settings: each server has one at `/privacy.html`.

