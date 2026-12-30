# Changelog

2gether's versions are the Android app's. Each lists what changed for people using it, in the app
and on the server (the calls app and back office come from the server, so a server update reaches
every phone without a new app). The iOS app is source only, not built or released yet; it carries
the same version.

## 1.9.18 (2026-12-30)

- **The camera comes back after another app used it.** A phone gives its camera to whichever app opens it last,
  and 2gether went on without pictures: black for the person, still for the others, also after turning the camera
  off and on. It's opened again as soon as 2gether is back on the screen; if that isn't possible, it says so and
  shows as off. In the small window over another app, it's opened again once that app has let go of the camera,
  as after attaching a photo in a chat. (The small window needs app 1.9.18.)
- "Camera off" turns the camera really off. It went on filming and sending black pictures, which cost battery
  and data; now other apps can use it too.
- "Flip" keeps the size of the picture: the other camera sent 640×480 instead of 1280×720.
- The ringing screen turns with the phone without starting anew: a tap on Accept or Decline in that moment was
  lost. (Needs app 1.9.18.)
- The call's details (a tap on the time) stand under the time instead of beside it, and say "Camera off".

## 1.9.17 (2026-12-29)

- A setting changed in the back office, or on another phone, at the very moment a phone connects is no
  longer lost until it connects the next time.
- A slow phone put away right after signing in could stay silent for calls until the app was opened
  the next time: the app missed what the page told it while it was busy. (Needs app 1.9.17.)
- The digits of a call's timer have one width, so the time no longer shifts from second to second.
- The code of the server, the pages and both apps was cleaned up: about 600 lines less, nothing else
  changes. The pages' scripts are a fifth smaller, and the start page appears without waiting for the
  server's configuration.
- The Android app is much smaller: 0.9 MB instead of 6.6 MB. (Needs app 1.9.17.)
- For who runs a server: the pages can be sent compressed, about 85 to 95 KB instead of 300 KB. The Docker
  setup's `Caddyfile` does it now (one line, to add to an existing one); for nginx see
  [the setup guide](docs/server-setup.md#without-docker-linux-raspberry-pi).

## 1.9.16 (2026-12-28)

- **Connecting to a server stays on the screen with the address** until the server has answered. What's
  wrong shows under the address, which can be corrected right there: no more empty page for a port that
  can't exist, a server that never answers (after 20 seconds) or another website at that address.
  (Needs app 1.9.16.)
- One "Don't allow" to the camera and microphone is enough: the sound and camera check asked three
  times, a video call twice. (Needs app 1.9.16.)
- Cropping a photo: the square has four corners to drag, each keeping the opposite one where it is, and
  never gets too small to take hold of.
- For who builds the server: the pages' scripts are TypeScript now (`ts/`), so building needs Node.js
  too: `npm ci --ignore-scripts` once, then `cargo build` as before. Docker needs nothing new. Nothing
  changes for people using it.

## 1.9.15 (2026-12-28)

- **A sign-in link signs in by itself** and goes straight to the contacts, with no form and no button to
  tap. Only an Android phone's browser still waits, so the link isn't used up before the app is
  installed.
- The first link opened in a newly installed app no longer asks "Connect to …?". A link to another
  server than the one in use still does. (Needs app 1.9.15.)
- **The local time is beside every contact**, also those in your own time zone, with the moon at night.
- **Your night**: everyone chooses in the settings when their night is (the back office can too). It's
  22:00 to 7:00 until they do. Contacts see the moon then and are asked before they call, unless it's the
  same time and night for them too.
- **At night phones stay calmer**: in someone's night, "Ring louder" doesn't work, and tells the caller that
  it's quiet time there. "Blink while it rings" doesn't blink then. (The blinking needs app 1.9.15.)
- **One calm card while it rings** says when someone may not hear it and why, with "Ring louder" in it,
  instead of yellow notices. Notices during a call look the same. The theme has its own symbol; the moon
  only means night.
- **12 or 24 hours** for every time the app shows, chosen in the settings.
- Back office: **every setting of the app** can be changed there for each person, now also "Say who is
  calling", "Blink while it rings", the theme and how the time is written. These belong to the account now,
  so all of someone's devices follow them; what they had chosen on a phone moves there by itself.
  "Tapping a photo starts", "Night", "Theme", "Language" and "Show the time in" open a window with the
  choices, as in the app.
- Back office: a new account asks which link to send, an invite link or a sign-in link. "Sign-in link"
  is always there for every account; for someone without a password, it asks you to set one first.
- In the dark theme, "Connect" and "Try again" on the app's own screens have dark text on their light
  blue button, which is easier to read. (Needs app 1.9.15.)
- An address that never worked isn't remembered. Whoever mistyped it and closed the app was stuck with
  "Try again" only; now the app asks for the address again. (Needs app 1.9.15.)
- Leaving the app during a call opens the small window even on a slow or busy phone, where it could stay
  away, and the call's picture shrinks into it without the app's icon flashing up first. (Android 12 and
  newer; needs app 1.9.15.)

## 1.9.14 (2026-12-26)

- **Leaving the app or locking the phone while a call rings** no longer leaves it ringing with
  nothing on the screen to answer or decline: the call's notification takes over. (Needs this
  version.)
- **A call missed on a locked phone** always leaves its "Missed call" notification. About every other
  time it didn't, if 2gether was open when the phone was locked. (Needs this version.)
- After "Ring louder", the alarm clock's volume always goes back to what it was. On some phones
  Android refused that while 2gether wasn't open, and it stayed at full volume. (Needs this version.)
- **Notifications and the spoken name use the language chosen in Settings**, as the app's screens
  do; they followed the phone's language. (Needs this version.)
- After switching to the dark theme, the screens for the server's address and for "no connection"
  are dark too, instead of light with a white clock and battery on them. (Needs this version.)
- **For people who use a screen reader (TalkBack)**: after a call that rang while 2gether was in the
  background, it found nothing on the page until the app was started again. (On the server.)
- **Short messages show in front of an open window**, such as "Your photo was changed." or "Couldn't
  read that picture." in the profile; they were dimmed behind it. (On the server.)
- **"Website" and "Privacy policy" at the bottom of Settings** are above the phone's navigation bar;
  a tap there didn't open them. (On the server.)
- On a server whose accounts are managed in its file, the back office says so when somebody is
  deleted, invited again or made an admin, instead of "internal server error". (On the server.)
- galene 0.5.2: whoever starts watching gets the last whole picture at once, instead of waiting for
  the next one. (On the server.)

## 1.9.13 (2026-12-26)

- **Recent merges all calls with the same person** that follow each other on one day: incoming,
  outgoing and missed together, "Alice (3)". A tap shows each, the missed ones in red. Group calls
  keep their own row. (On the server.)
- **The time where a contact lives** has its own colour, violet, instead of the grey of "last
  seen", and is a little smaller. (On the server.)
- **Night where they are**: a moon beside the local time from 22:00 to 7:00, and a call asks first
  ("It's 2:00 AM where they are"), unless they called or talked to you within the hour. (On the
  server.)
- **Simple mode has a real button**: "Video call" is wide and green, at the bottom of every card,
  instead of green words. (On the server.)
- **A larger circle when someone without a photo calls**; photos fill the screen as before. (On the
  server.)
- **The last calls on a contact's card**, which a tap on the photo in Recent opens too. (On the
  server.)
- **A swipe** changes between Contacts and Recent: both lists follow the finger side by side, and the
  line under the tabs glides along. (On the server.)
- When a call ends, both see the other's photo and how long it took: "You talked for 12 minutes".
  Messages about the call go with it, instead of covering that. (On the server.)
- **Simple mode, bigger**: one or two people fill a phone's screen, and a tablet's whole width is
  used. An incoming call has one wide "Answer" button, which answers a video call with video. A
  contact's card, where they can be removed, closes when simple mode is turned on from the back
  office; it can't be opened there. (On the server.)
- **Who is talking** in a group call has a green ring around their picture. (On the server.)
- **Mute, Camera and End are felt**: a short vibration when pressed, on Android. (On the server.)
- Questions such as "Call Alice now?" have a "Not now" button beside the ✕. (On the server.)
- "Camera off" is on its own line under the call's time. (On the server.)
- Quieter lists: a contact's username shows on their card, and in the lists only when two contacts
  go by one name, or for someone who isn't a contact. Calls took "12 min", not "12:00"; times are
  "8:06 AM", not "08:06 AM". (On the server.)
- Group calls in Recent show two photos and all names. Lists that are still empty have a drawing
  and a button to add a contact. (On the server.)
- **A Speaker button in voice calls**: one tap, beside Camera, instead of three through the ⋮ menu.
  With headphones or Bluetooth connected it opens the choice. In a video call it's there while the
  camera is off, in Flip's place. (On the server.)
- **Two people calling each other at the same moment** are connected, instead of one hearing that
  the other "is on another call". (On the server.)
- Someone who leaves a group call and is added again soon always sees it ring for the full time: the
  first ring's time ended the second ring too early, and an older list of calls, arriving late, could
  take it away. (On the server.)
- **A picture that stands still says why**: after a few seconds it's blurred, with "Waiting for the
  picture…", or "Weak connection…" if the sound stopped too, also while the buttons are hidden. (On
  the server.)
- **Add to contacts** after a call with someone who isn't one yet, beside "You talked for 12
  minutes". Not in simple mode. (On the server.)
- **Colours for people without a photo**: eight clear ones, instead of any shade, some of them olive
  or brown. (On the server.)
- **An invite link can be pasted as the server's address**, also with the message it came in: the
  app takes the server from it and opens the invite. It took the whole link for the address, and
  the invite didn't work. (Needs this version.)
- Android: **the lock screen's incoming call looks like the app's**: a large circle in the caller's
  colour with their first letter (or their photo, as before), and round buttons at the bottom, no
  longer in the middle and never under Android's own bar. In simple mode, one wide "Answer" button
  beside Decline. (Needs this version.)
- In Persian, the text where the server's address is entered reads in the right order, and the link
  to the setup guide says that it's a guide. (Needs this version.)

## 1.9.12 (2026-12-24)

- **The ringing always stops**: with "Say who is calling" switched on, declining or answering just
  as the voice started could hang the app, and a louder ring went on whatever one did. Now nothing
  that stops the ringing waits for the voice, and the sound stops first. (Needs this version.)
- **Volume keys silence the louder ring anywhere**: also over other apps, not only in 2gether's own
  screens. The call can still be answered. (Needs this version.)
- **No text selection** when holding a finger on the app, as in other apps; still in fields, and
  for the version in Settings. (On the server.)

## 1.9.11 (2026-12-24)

- **Video stays sharp**: on a good connection, the picture could get coarse and stay that way,
  because the receiving side wrongly took its connection for a slow one. And when a connection
  really gets slow, the other side sends less sooner, so the sound comes back faster. (On the
  server.)
- **Lips and sound stay together** on shaky connections. When a connection suddenly got slow, the
  sound could come up to a second and a half after the picture, for a quarter of a minute. Now
  it is half a second or so, and gone after five to seven seconds. (On the server.)
- **Server updates reach open apps**: the app stays open in the background for days, and showed the
  old pages until it was closed. Now it notices an update when it reconnects, and starts its page
  again when that interrupts nothing. (On the server.)
- **Which commit runs** shows beside the version in the back office's title and the server's log,
  and at the bottom of the app's Settings for the pages it has open. On a phone, the back office's
  title has two lines: the name, and the version under it. (On the server.)
- Android: **Say who is calling** says the name every 3 seconds until the ringing ends. It paused
  for 5 seconds between two, so whoever answered soon heard it once. (Needs this version.)
- A camera sends at most 1 Mbit/s, enough for a face in 720p: less mobile data. (On the server.)
- **Ask to see their screen** shows that it waits for an answer, and says when the question didn't
  arrive or nobody answered for a minute. Someone who said no is asked again the next time; only
  after five times in a row are further questions in that call refused for them. (On the server: no
  new app needed.)
- During a call, the ⋮ menu opens from its button and questions slide up from the bottom, dark like
  the call, instead of white cards in the middle. A tap beside the menu closes it. (On the server.)
- While someone shows their screen, a tap on their small camera picture makes it big, then just
  their photo or initials, then small again, as with your own. (On the server.)
- Contacts in another time zone show **what time it is there**, if you have each other as contacts.
- **Simple mode shows missed calls**: "Called you at 14:20" on the photo, until you next talk.
- The buttons in a call have words under them: Mute, Camera, Flip, End.
- **Recent** has a heading for each day, and calls with the same person after one another share a
  row, "Alice (3)"; a tap shows each of them. The time no longer gets cut off.
- Tapping someone to call them, their photo grows into the call.
- Android: a short buzz when the person you call answers.
- "Call ended" no longer covers the buttons when another call comes in.
- A shared screen is labelled with the person's name, not their username, in a call between two.
- iOS (source only, not tried on an iPhone yet): sharing the screen, the call in a small window over
  other apps, the phone's own ringtone also while 2gether is open, the caller sees that it rings, and
  the caller's picture on missed calls, as on Android.

## 1.9.10 (2026-12-22)

- **The volume keys set the volume you hear.** Before, they could move the media volume while the
  call played at the call volume. The tone you hear while it rings could start before the
  microphone, and Android's WebView plays such sound as media; the call after it played as a call.
  Now all of it is a call, from the first ring to the end, and your own small picture no longer
  plays a silent sound of its own beside the call. (On the server: most of it needs no new app.)
- Android: the keys also set the right volume while another app plays music, and with a Bluetooth
  headset on Android 13 and older, which has a call volume of its own there. (Needs this version.)
- After you hang up, **Call again** stays for ten seconds, for a call ended by accident.
- A **flashlight** button during a call, while the back camera is on.
- The back office shows the server's version in its title.
- Android: **Blink while it rings**, a switch in Settings, off by default: the camera light blinks
  when someone calls, on silent and vibrate too, but not through Do Not Disturb. (Needs this
  version.)

## 1.9.9 (2026-12-22)

- Settings has a **Sound and camera check**: see yourself, watch a bar move when the microphone
  hears you, record a few seconds and listen to them, and play the ringtone. In the Android app
  it's the phone's own ringtone, and it says if the phone is on silent or turned down. Nothing of
  it leaves the phone. (On the server: no new app needed.)
- Android: **Say who is calling**, a switch in Settings, off by default. While the phone rings, its
  own voice says "Mom is calling" a few times, with the ringtone low meanwhile where Android allows
  it. It stays quiet on silent, vibrate and Do Not Disturb, except after "Ring louder". A name in
  Persian needs a Persian voice on the phone; without one it says the username. (Needs this version
  of the app.)
- In a call, a tap on the video now makes the buttons sink away softly, and spring back one after
  the other with a little wobble, as your own picture does.

## 1.9.8 (2026-12-21)

Security, after a third review. Most of it is on the server (galene 0.2.2), so it reaches every
phone without a new app.

- The server no longer stalls while it writes to disk. A slow disk used to hold up every sign-in,
  call and push for everyone.
- Wrong passwords: after five wrong tries an account waits a few minutes, and the app says so
  ("Wrong username or password. After five wrong tries, wait a few minutes."). A waiting account
  answers exactly like a wrong password, so nothing tells which usernames exist. The wait is the
  guesser's own, also for the back office's sign-in.
- One person's calls can't use up the server: each account has at most four connections to calls
  at once (a call that finds none free keeps trying while it lasts), and a call can't fill the
  server's memory with data, long messages or chat.
- Calls: one account can start 20 calls at once, then one every 6 seconds, so someone calling and
  cancelling in a loop no longer delays everyone's incoming-call alerts. "Ring louder" works once
  per call.
- The relay that carries calls through strict networks gives each person a login of their own,
  valid a day, and holds each person to 128 relays: no one can take it over or flood it.
- An account keeps at most 32 sign-ins; a new one signs out the oldest.
- Another account can no longer take over your phone's notifications.
- An invite link's "Open in the app" button opens only the 2gether app from Google Play, and is
  hidden on iPhone and iPad.
- An invite or sign-in link can't be used twice, even across a server crash.
- Android: a declined call stops ringing on the phone at once, and an old ring can't come back
  after the call ended. Updated phones get a fresh notification token at first start.
- In a call, a tap on your own picture makes it big, then just your photo or initials, then small
  again, with a little wobble. With the buttons hidden it moves to the very top, as it already
  moved to the very bottom, and the ⋮ button stays readable over a bright picture.
- Under the hood (galene 0.5): the server's code follows Google's Rust style guide, checked by
  the tools, with no unsafe code and simpler locking, and a wrong password always counts only
  against whoever typed it.

## 1.9.7 (2026-12-20)

Security and reliability, after a second review of everything.

- A shared screen keeps up with what you do. It used to reach the other side at about two
  pictures a second, two seconds late, on any connection: the server held the sharer to a
  trickle whenever the screen had been still for a moment. (On the server: no new app needed.)
- Android: sharing your screen on your own offers Android's every choice, a single app too.
  When someone asks to see your screen, it is still the whole screen, so they can follow you
  from app to app.
- Calls through strict networks keep working. The server's relay stopped taking TCP connections
  after the first call that used it, until the next restart.
- Nobody can freeze the server by opening a thousand idle connections. A connection that joins
  no call is closed after 20 seconds, the server raises its own limit on open files, and a
  person can publish at most eight streams at once.
- A participant can no longer replace someone else's video with a second connection: the 1.9.6
  fix could be got round.
- Android: another app on the phone can no longer make 2gether call someone or answer a call.
- Android: the phone keeps ringing for later calls after the app was swiped away during a call.
- The apps ask before another server's pages get the camera and microphone ("Allow
  family.example to use the camera and microphone?"): a link can point the app at a stranger's
  server. A server the phone used before can no longer ring it as the current one.
- Someone in your call can't keep a "wants to see your screen" question over the Hang up
  button: after you say not now, they can't ask again in that call, and the question closes
  with the call.
- Nobody can take a name or username that someone else already has, and "… is calling" during
  a call shows the username too. Persian names with a half-space are accepted again.
- A wait after wrong passwords is the guesser's own: someone guessing at your account no longer
  locks you out, and the wait no longer tells which usernames exist.
- An incoming call can be answered while a dialog is open.
- A reset or invite link works on the first tap, also on a phone that held an old sign-in.
- "… is listening in" can't be dodged by reconnecting, also pops up as a message (the line
  under the name is hidden after a tap on the video), and no longer appears for a real
  participant added while your phone was offline.
- An account rings on at most eight phones; older registrations make way for newer ones.
- The calls page and the back office have one address each and stricter content rules: no
  other site can frame them through another spelling of the address.
- Data files are on disk before they replace the old ones (a power cut could wipe one), and a
  file the server can't read is kept aside, not overwritten.
- The server's log holds no addresses and no names: it says what happened, not who or from where.
- A sign-in link waits for a tap on Sign in, in the app too: a link someone sends you can no
  longer sign your app into their account by itself.
- Android: an error screen (no connection, a certificate that isn't valid) or the server
  picker now ends the page under it, and a call in it: the call used to go on unseen, with
  the microphone and camera on.
- Android: the alarm volume goes back to what it was when the app starts, if the app was
  closed while it rang louder: it could stay at its highest.
- Android: a link with an unusual character ("|", a space) no longer leaves the app without
  its call service and ringing until the next start.
- Android: someone's drawing over your shared screen no longer risks blocking your taps in
  other apps (Android 12 and later), and is on the screen only while there is a line to show.
- A photo that claims more than 2048 pixels a side is refused: a few bytes could claim a
  picture too large for a phone to show.
- A call partner can't make your screen show a made-up battery level, and the page ignores
  Galène's file-transfer messages, which it never used.
- An account keeps at most 16 pages connected for events (the oldest makes way), and one that
  stops reading is closed after 20 seconds. The session is no longer accepted in that
  connection's address, where very old pages put it: addresses end up in logs.
- A question asked right after another was closed (Remove? Delete?) could be answered "no" by
  itself and then do nothing; each question now gets its own answer.
- The server reads its settings file only when it changed, not on every request.
- Removed: the old meeting page kept for tests, and a file-saving bridge in the Android app
  that nothing used.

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
