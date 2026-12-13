# 2gether for Android

A thin native shell around the server's web UI (2gether or any Galène server). It opens the
server's calls app (`/calls/`, one-to-one video and voice calls, see
[../docs/calls-api.md](../docs/calls-api.md)), or the front page of a Galène server, which has
none. The web page does the call or meeting; the app adds what a browser tab lacks on a phone:

- asks Android for camera and microphone when the page wants them;
- incoming calls ring while the app is closed (Firebase Cloud Messaging, see below): a
  full-screen call screen over the lock screen, or a call notification with Accept and
  Decline;
- keeps the call alive in the background (foreground service with an "In a meeting" or
  "In a call" notification), keeps the screen on, and turns it off at your ear during voice
  calls;
- picture-in-picture when you leave the app during a meeting or call;
- file transfer and recordings save to Downloads; file pickers work;
- self-signed certificates (Galène's default): shows the SHA-256 fingerprint, and once you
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

Without Firebase the app works, but calls ring only while the calls page is open. To ring a
closed app:

1. In the [Firebase console](https://console.firebase.google.com/), add an Android app with
   package `app.twogether` to a project and download its `google-services.json` into `app/`
   (it is git-ignored). The build picks it up automatically.
2. In the project's settings, Service accounts, generate a private key and save it on the
   server as `data/fcm-service-account.json` (the `fcm` setting in `data/calls.json`).

On Android 14 or newer the app asks once, after sign-in, to allow full-screen notifications,
which put incoming calls over the lock screen.

## Limits

- **Screen sharing** doesn't work: Android's WebView has no `getDisplayMedia`.
- **Plain http** servers load, but WebView only grants the camera and microphone to https
  pages, so use https (a self-signed certificate is fine).
