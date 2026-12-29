# 2gether for Android

A thin native shell around a 2gether server's calls app (`/calls/`, video and voice calls with up
to six people, see [../docs/calls-api.md](../docs/calls-api.md)); an address without one gets
"This address isn't a 2gether server." The web page does the call; the app adds what a browser
tab lacks on a phone:

- asks Android for camera and microphone when the page wants them, and asks once more before
  another server's pages get them;
- incoming calls ring while the app is closed (Firebase Cloud Messaging, through the server's
  own Firebase project, see below): a full-screen call screen over the lock screen, or a call
  notification with Accept and Decline; it tells the caller how the phone rings (sound,
  vibrate, silent, Do Not Disturb), and a contact may make it ring louder;
- says who is calling while the phone rings, if switched on in Settings (the phone's own
  text-to-speech, with a voice that works offline);
- blinks the camera light while the phone rings, if switched on in Settings;
- the volume keys set the volume the call is heard at, the call's or the media's;
- shares the screen (view only); the others can point at things by drawing on it, shown over
  every app once the user allows "Display over other apps";
- updates through Google Play only: when opened, at most hourly, it suggests a newer version
  with Play's in-app update dialog, then asks to restart once it's downloaded, never during a call;
- keeps the call alive in the background (foreground service with an "In a call"
  notification), keeps the screen on, and turns it off at your ear during voice calls;
- picture-in-picture when you leave the app during a call;
- file pickers work;
- only https, with a certificate the phone trusts: an invalid one (self-signed, expired, for
  another name) is refused, with no way to trust it anyway, since on a fake Wi-Fi that one tap
  would hand over the calls ("Change server" then offers the picker); the page ends under this
  or any other error screen, and a call in it too; debug builds also allow plain http, for a
  local test server;
- opens `twogether://host:port/…` links (as `https://host:port/…`), asking first when the link
  names a server other than the saved one, if there is one; https links stay in the browser;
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

`./gradlew testDebugUnitTest` runs the unit tests. `make e2e-android` (in the repository's root) uses the app as
a person does, on a running emulator: signing in, calls that ring on a locked phone, talking, sharing the
screen, settings. The other person is a real browser, and a stand-in for Google delivers the calls.

The Google Play build is made smaller by R8, Android's own tool: it leaves out code nothing uses and
shortens names (6.6 MB → 0.9 MB). To try that code before a release, add `-Pshrunk`, with an
emulator running:

```sh
SERIAL=emulator-5554 node tests/android-e2e.mjs android/gradlew -p android -q -Pshrunk connectedDebugAndroidTest
```

### Ringing while closed (Firebase)

The app has no Firebase project built in, and the build needs no `google-services.json`. Each
server has its own project: when you sign in, the app asks the server for its project's public
IDs (`GET config`) and sets up Firebase with them, so one app rings for any server. Setting up
the project is the server's side, done once: see the main [README](../README.md), Ringing
closed apps. With a server that has none, calls ring only while the calls page is open.

The app sets up Firebase once per start: after switching to a server with another Firebase
project, it rings from the app's next start on.

Each server gets its own device ID (a hash of Android's ID and the server's address) and an FCM
token no other server has had: before registering with another server, the app replaces its
token (and once at its first start after an update from build 19 or older, which didn't note
the server), and a sign-out tells only the server that has it. So a server can't use what it got to
take the phone off its owner's account on another.
A Ring louder push that comes late, for a call that's over on the phone (declined, answered,
cancelled or missed), doesn't ring; any ringing stops once the server says the call is gone.

On Android 14 or newer the app asks once, after sign-in, to allow full-screen notifications,
which put incoming calls over the lock screen.

## Limits

- **Screen sharing** when someone asks to see the screen is the whole screen: on Android 14 and
  newer the app doesn't offer sharing a single app then, so they can follow along from app to
  app (some phone makers offer it anyway). Sharing on one's own offers Android's every choice.
  Android asks each time; no app can skip that. A single app in split screen reaches the others
  with black bars: the capture keeps the whole screen's shape.
- **Play Protect** may warn when a build is installed from outside Google Play (as from Android
  Studio): the app can capture the screen and draw over other apps (once allowed).
- **Plain http** servers load only in debug builds (Android Studio), and WebView grants the
  camera and microphone only to https pages anyway; release and Play builds are https only.

## Google Play

The app is to be published on Google Play only, which also updates it. The build holds no server
address and no Firebase settings, so one app serves every server. Raise `versionCode` and
`versionName` in `app/build.gradle.kts` for every release.

`./gradlew bundlePlay` builds `app/build/outputs/bundle/play/app-play.aab` for Play Console,
with its own app ID, `you.me.twogether` (`app.twogether` reads as the domain twogether.app,
which isn't ours). For it to ring, add an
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

Builds from Android Studio keep `app.twogether`, so they sit beside the Play app on a phone, each
signed in and ringing, and get no updates. Servers used to hand out an `app.twogether` APK;
a phone moving to Play uninstalls it. Invite links name the Play app (the server's redirect
and the calls page's "Open in the 2gether app"), as any app can claim `twogether://` and their
code signs in: builds from Android Studio don't open them. Play asks for a privacy
policy, also linked in the app's Settings: each server has one at `/privacy.html`.

