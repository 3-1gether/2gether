# Changelog

2gether's versions are the Android app's. Each lists what changed for people using it, in the app
and on the server (the calls app and back office come from the server, so a server update reaches
every phone without a new app). The iOS app is source only, not built or released yet; it carries
the same version.

## 1.9.6 (2026-12-19)

Security, after a review of the server, the calls page and the apps.

- Nobody can listen in on a call they aren't in. A call used to take the accounts group's users
  with it, so any account that learned a call's id (someone who had been rung for it, or had
  left it) could join it with their own password, unseen. Calls now have a group of their own
  that no account can enter: only a call's own pass lets anyone in.
- Leaving a call takes away your pass, so nobody can come back unseen; deleting an account or
  resetting its password takes the person out of their calls; a restart ends every call's pass.
- If anyone were ever in a call without being shown, the call says so: "… is listening in".
- The apps connect only to servers with a valid certificate: no more "trust this certificate"
  (on a fake Wi-Fi, one tap there would have handed over the calls), and release builds use
  https only. A server with a self-signed certificate needs a real one (Let's Encrypt is free).
- Links can no longer make the app call someone or answer a call (only its own notifications
  can), nor switch servers to a look-alike address; links don't end a call in progress.
- Camera and microphone only for your server's pages; the ringing notification names the caller
  with their username too ("Mom (mom)"), as anyone can choose any name.
- The server's relay (for calls through strict networks) no longer gives its password to
  anyone who asks, and relays only to the server itself, not to your home network.
- A participant can no longer replace or cut off someone else's video or sound.
- Password guessing is limited: after five wrong passwords, a wait (doubling up to 15 minutes).
- The server can't be run out of memory with made-up call names or huge messages; it serves
  none of Galène's own pages, WHIP, admin API or recording, which 2gether doesn't use.
- Smaller: messages without a sender are ignored; a sign-in link waits for a tap in a browser
  (link checkers would use it up); on a computer an incoming call focuses Decline, not Accept;
  calling someone busy again and again is logged once a minute; the back office suggests
  four-word passwords; other sites can't embed or steer the pages, or use an admin's cached
  password; new usernames can't hide invisible characters; files are readable by the server only.

## 1.9.5 (2026-12-19)

- The server has a name, set in the back office and required there (it asks until it has
  one), with a note on what to keep in mind. Everyone's app shows it in Settings, under the
  account; a new name shows at once in open apps, and in the others when they next open.
- The app from the server (app.twogether) is retired: 2gether comes from Google Play now
  (you.me.twogether). The server no longer offers the APK, so that app gets no more updates;
  remove it once the Play app is signed in, or both ring. The app updates through Google Play
  only: it has no updater of its own any more, and the server, the calls page and the back
  office no longer offer an APK (the back office's "app on offer" line and amber "outdated"
  light are gone with it).
- The small window (picture-in-picture) takes your phone's shape, as you hold it: upright on a
  phone held upright, no longer wide, whatever the others send.

## 1.9.4 (2026-12-19)

- The Google Play app suggests a new version when you open it, with Play's own dialog (at most
  once an hour; "No thanks" waits a day). The update downloads while you use the app, then it
  asks to restart to install it. Never during a call. The app from the server is unchanged: it
  already offers the server's updates.
- Settings: the privacy policy moves to a small link at the bottom, next to the version, with a
  link to the new website (https://3-1gether.github.io/2gether/).
- Back office: Invite link is always there. For an account whose password you set, it opens
  2gether with their username filled in, and changes nothing; Reset password is its own row.
  Each link's window says what the person will see when they open it.
- Contacts who haven't made their account yet are always last, in grey, with "No account yet"
  and no call buttons (also in simple mode, and not offered when adding someone to a call).

## 1.9.3 (2026-12-19)

- Android's back button closes open dialogs one at a time, the top one first, as their ✕ does.
- The back button never ends a call: only the red button hangs up.
- The apps are for calls only: they no longer open a Galène server's meetings. An address that
  isn't a 2gether server says so on the first screen. Calls of up to six people are unchanged.
- Server: Galène now comes from its own library on crates.io
  ([3-1gether/galene](https://github.com/3-1gether/galene)); nothing changes for people using it.

## 1.9.2 (2026-12-18)

- Answering a call stops the vibration (it went on when the phone was on vibrate).
- Settings shows the app's version, faintly at the bottom.
- The first screen explains that 2gether needs a server, with a link to the setup guide.
- Sharing the screen, or being asked to, starts with a dialog: what the others will see, and a
  switch to keep them in a small window meanwhile, off unless chosen (the window would be in the
  shared screen too).
- Voice calls show the camera button, off; turning it on sends video and switches to the speaker.
- Every dialog closes the same way, with ✕ in the top corner; main actions are blue. Signing out
  and removing your photo ask first, in red.
- Clearer sign-in errors: no connection, server not working, wrong password.
- Back office: suggests an easy-to-read password; removing a photo or a contact and changing
  someone's admin role ask first; help texts.
- Server: invite links last 90 days instead of 7; a new server sets itself up and prints the link
  for its first administrator; a setup guide for Docker, Kubernetes and systemd.

## 1.9.1 (2026-12-18)

- The small call window closes when the call ends; no grey play button in it.
- Password fields have an eye to show the password.
- Back office: set or change an account's password; a new password is hidden until shown.
- Privacy policy: no promises a server's operator could break; the developer is reached through
  GitHub Issues.

## 1.9 (2026-12-16)

- The Google Play version (no self-update, signed for Play).
- Call notifications are easier to read.

## 1.8 (2026-12-15)

- One entry per phone for call notifications (the app sends its device ID).
- The volume keys and ringing work in every state of the phone.
- Back office: one-time sign-in links that sign a person in without their password.

## 1.7 (2026-12-15)

- The app looks for an update whenever it comes to the front, and every hour while on screen.
- Ring louder: the app plays the alarm itself and shows the volume.
- Photos: choose the square to keep.
- Server: daily backups by the server itself.

## 1.6 (2026-12-15)

- While the app is in the background, the phone rings, not the page (at the ring volume,
  silent on silent).
- The profile dialog has your photo.
- A Google Play build and a privacy policy page.

## 1.5 (2026-12-15)

- Each server brings its own Firebase project; the app sets it up from the server.
- A shared screen takes the stage, with the sharer's camera small instead of the self view.
- In a call, one ⋮ button at the top instead of separate icons.
- Back office: the app version on offer links to its APK.

## 1.4 (2026-12-14)

- Ring status: the caller sees how the phone rings (sound, vibrate, silent, Do Not Disturb), and
  can make it ring louder.
- "Can I see your screen?", and drawing on a shared screen to point at things.
- Simple mode, with touch and hold, and a voice or video tap.
- Back office: set up someone's phone.

## 1.3 (2026-12-14)

- App updates go through Android's own installer screen, which ends with Open.

## 1.2 (2026-12-14)

- Remote control removed; screen sharing stays, view only.

## 1.1 (2026-12-14)

- Call waiting, past calls (Recent), and app updates from the server.
- Ask for help: the other person could control your phone (removed in 1.2).
- Calls with several people: add someone to a call.
- Video as AV1, then VP9, then VP8; call details; picture-in-picture; the caller's picture.
- The volume keys set the call volume.
- iOS app (source only) and Apple's VoIP pushes on the server.

## 1.0 (2026-12-13)

- First version: one-to-one video and voice calls, contacts and a back office for accounts, on a
  Galène server; the Android app rings for calls while closed.
