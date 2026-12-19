# 2gether for iOS

The Android app's equivalent for iPhone and iPad: a WKWebView shell around the server's web app
(`/calls/`), over https with a certificate the phone trusts only (no exceptions), plus what a
browser tab lacks: incoming calls while the app is closed (PushKit VoIP
pushes, rung with CallKit, also on the lock screen), the server picker, `twogether://` links,
file transfer downloads, the screen kept on and
the proximity sensor in calls, and the language and theme chosen in the web app's settings.

Source only: it was written without Xcode and has never been compiled or run.

## Build

On a Mac with Xcode 15 or later:

```sh
brew install xcodegen
cd ios && xcodegen          # writes Twogether.xcodeproj from project.yml
open Twogether.xcodeproj
```

In Signing & Capabilities pick your team (or set `DEVELOPMENT_TEAM` in `project.yml`). The
bundle id is `app.twogether`; if it's taken, change it there and set the server's `topic` to
`<bundle id>.voip`. Push needs the paid Apple Developer Program: a free account can run the app
on your own iPhone for 7 days, but it only rings while open. Friends install it through TestFlight.

Unit tests (`TwogetherTests`, the protocol code in `Calls.swift`): Product → Test.

## Server

In Apple Developer → Keys, create a key with Apple Push Notifications service, download
`AuthKey_<key id>.p8` (only once) and put it in the server's data directory (it's a secret:
readable by the server's user only). Then in `data/calls.json`:

```json
"apns": {"key": "AuthKey_ABC123DEFG.p8", "keyId": "ABC123DEFG", "teamId": "TEAM123456"}
```

Apps run from Xcode register as `ios-sandbox` and get Apple's sandbox server; TestFlight and App
Store builds as `ios`.

Unlike Android, where each server brings its own Firebase project, Apple ties pushes to whoever
publishes the app: a published iOS app rings only for servers that have its publisher's key. See docs/calls-api.md (Push, App bridge).

## Differences from Android

iOS doesn't allow some of what the Android app does:

- **Incoming calls** use iOS's own call screen (CallKit): the caller's name, but no full-screen
  picture; apps can't draw their own lock-screen call screen.
- **Accepting on the lock screen**: the call starts once you unlock and open 2gether (Android
  also asks to unlock first).
- **Picture-in-picture**: iOS has none for a whole app, only for a playing video; not done.
- **Language**: the app's own few screens switch at the next start; the web pages at once.
- **Downloads**: you choose where to save (Files); iOS has no shared Downloads folder.
- **Background**: iOS stops the camera of a web view in the background; whether the microphone
  keeps going (with the `audio` background mode) is untested.
- **Sharing the screen**: not done. A web view can't capture the screen on iOS; it would take a
  ReplayKit broadcast extension (a second target) passing frames to the app.
- **Updates**: iOS apps update only through the App Store or TestFlight, so the app doesn't
  download updates from the server as the Android app does. It reports its version to the
  server (shown in the back office).
- **Audio output** (speaker, earpiece, headphones, Bluetooth) sets the app's audio session;
  WebKit runs a call's audio itself and may override it. Untested on a device.
