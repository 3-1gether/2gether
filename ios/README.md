# 2gether for iOS

The Android app's equivalent for iPhone and iPad: a WKWebView shell around the server's web app
(`/calls/`), over https with a certificate the phone trusts only (no exceptions), plus what a
browser tab lacks: incoming calls while the app is closed (PushKit VoIP pushes, rung with CallKit,
also on the lock screen), sharing the phone's screen in a call, the call in a small window over other
apps, the server picker, `twogether://` links, the screen kept on and the proximity sensor in calls,
and the language and theme chosen in the web app's settings.

Source only: it was written without Xcode and has never been compiled against Apple's SDK or run. What
needs no iPhone (`Calls.swift`, `Shared/ScreenSocket.swift` and their tests) runs with Swift on Linux.

- `Twogether/`: the app.
- `Broadcast/`: the extension iOS runs while the user shares the screen. It sends the frames to the app.
- `Shared/`: compiled into both.

## Build

On a Mac with Xcode 15 or later:

```sh
brew install xcodegen
cd ios && xcodegen          # writes Twogether.xcodeproj from project.yml
open Twogether.xcodeproj
```

In Signing & Capabilities pick your team for both targets, Twogether and Broadcast (or set
`DEVELOPMENT_TEAM` in `project.yml`). The bundle id is `app.twogether`; if it's taken, change `APP_ID`
in `project.yml` and set the server's `topic` to `<bundle id>.voip`. The extension's id
(`<bundle id>.broadcast`) and the App Group both share (`group.<bundle id>`) follow from it; if Xcode
doesn't register them with your team itself, add them in Apple Developer → Identifiers. Without the
App Group the app works, but offers no sharing of the screen.

Push needs the paid Apple Developer Program: a free account can run the app on your own iPhone for
7 days, but it only rings while open. Friends install it through TestFlight.

Unit tests (`TwogetherTests`): Product → Test. Sharing the screen needs a real iPhone or iPad.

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

What iOS doesn't allow, or does its own way:

- **Incoming calls** use iOS's own call screen (CallKit), also while 2gether is open: the caller's
  name, but no full-screen picture; apps can't draw their own lock-screen call screen.
- **Accepting on the lock screen**: the call starts once you unlock and open 2gether (Android
  also asks to unlock first).
- **Ring volume, silent mode, Ring louder**: iOS tells apps neither, and only the user can set the
  volume ([Apple](https://developer.apple.com/documentation/avfaudio/avaudiosession/outputvolume)). So
  the caller sees that the phone rings, not how loud, and gets no **Ring louder**; the sound check
  plays the ringtone and says what to look at if you hear nothing.
- **Saying who calls** and **the light blinking while it rings** are iOS's own settings, for the whole
  phone, so 2gether has no switches for them: Siri's **Announce Calls**, and **LED Flash for
  Alerts** under Accessibility, which blinks while the phone is locked
  ([Apple](https://support.apple.com/111774)). Not tried whether they cover 2gether's calls.
- **Sharing the screen** is always the whole screen (Android also offers a single app). iOS asks each
  time, and has its own controls to stop it. Apple deprecated these extensions in iOS 27 for
  ScreenCaptureKit
  ([Apple](https://developer.apple.com/documentation/replaykit/rpbroadcastsamplehandler)); they
  still work there, says [another app's developer](https://github.com/MyNamesEMurray/LensLink/pull/161),
  whose ScreenCaptureKit version froze in the background.
- **Drawing on the shared screen**: an app can't draw over others on iOS
  ([Apple's developer forum](https://developer.apple.com/forums/thread/78360)), so whoever draws is
  told that it can't be seen on that device.
- **Small window**: iOS has one for a video, not for a whole app
  ([Apple](https://developer.apple.com/documentation/avkit/adopting-picture-in-picture-for-video-calls)),
  so it shows the other person's video (or a shared screen) without 2gether's buttons, and a voice
  call has none. The app can't tell leaving from opening the Control Centre, so it may show there too.
- **Your camera** stops while another app is in front, also with the small window: WebKit mutes it
  while its page is hidden
  ([WebKit](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/dom/Document.cpp),
  `updateCaptureSourceToPageMutedState`). A shared screen isn't the camera and isn't muted.
- **The volume keys** are left to iOS.
- **Buzzing** when they answer: iOS's own single buzz, and nothing on a device that can't.
- **Language**: the app's own few screens switch at the next start; the web pages at once.
- **Updates**: only through the App Store or TestFlight; the app doesn't suggest a newer version
  itself, as the Android app does with Google Play's dialog. It reports its version to the
  server (shown in the back office).

To try first on a real iPhone, as none of it could be here:

- Whether the microphone, the call's sound and a shared screen keep going with another app in front
  (the `audio` background mode, and WebKit keeping a page with a call running).
- Whether the small window opens as you leave the app.
- Whether iOS's question for sharing the screen opens from the page's button (the app taps Apple's
  own button, as other apps' SDKs do), and whether the extension stays within the little memory iOS
  gives it.
- **Audio output** (speaker, earpiece, headphones, Bluetooth): the app sets its audio session, but
  WebKit runs a call's audio itself and asks for the speaker unless the earpiece was chosen there, so
  it may override the choice.
