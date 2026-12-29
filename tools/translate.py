#!/usr/bin/env python3
"""The German and Persian home pages, made from the English one (docs/index.html), and the
files the website has in common with the server's own pages, copied from web/.

Run from the repository root: python3 tools/translate.py
Every English text must be found, so a changed English page fails here until its text is
translated too. The Persian page uses the Persian screenshots in docs/img/fa/.
"""
import pathlib, re, sys

DOCS = pathlib.Path('docs')
SITE = 'https://3-1gether.github.io/2gether/'

# (English, Deutsch, فارسی). Whitespace in the English matches any whitespace in the page.
T = [
    # head
    ('2gether · Video calls that feel like home',
     '2gether · Videoanrufe, die sich wie zu Hause anfühlen',
     '2gether · تماس تصویری با حس خانه'),
    ("2gether is a simple, private video and voice calling app for family and friends. It rings like a phone, it's easy enough for grandparents, and your calls go through a server you trust.",
     '2gether ist eine einfache, private App für Video- und Sprachanrufe mit Familie und Freunden. Sie klingelt wie ein Telefon, ist leicht genug für Großeltern, und deine Anrufe laufen über einen Server, dem du vertraust.',
     '2gether برنامه‌ای ساده و خصوصی برای تماس تصویری و صوتی با خانواده و دوستان است. مثل تلفن زنگ می‌خورد، آن‌قدر ساده است که پدربزرگ‌ها و مادربزرگ‌ها هم با آن کار می‌کنند، و تماس‌هایتان از سروری می‌گذرد که به آن اعتماد دارید.'),
    ('Simple, private video calls for family and friends, on a server you trust.',
     'Einfache, private Videoanrufe für Familie und Freunde, über einen Server, dem du vertraust.',
     'تماس تصویری ساده و خصوصی برای خانواده و دوستان، روی سروری که به آن اعتماد دارید.'),
    # bar
    ('>Features<', '>Funktionen<', '>امکانات<'),
    ('>How it works<', '>So funktioniert’s<', '>چطور کار می‌کند<'),
    ('>Privacy<', '>Datenschutz<', '>حریم خصوصی<'),
    # hero
    ('Private calls for family and friends<', 'Private Anrufe für Familie und Freunde<', 'تماس‌های خصوصی برای خانواده و دوستان<'),
    ('<h1>Video calls that feel like <span class="grad">home</span>.</h1>',
     '<h1>Videoanrufe, die sich wie <span class="grad">zu&nbsp;Hause</span> anfühlen.</h1>',
     '<h1>تماس تصویری با حس <span class="grad">خانه</span>.</h1>'),
    ("2gether is a simple calling app for the people closest to you. It rings like a phone, it's easy enough for grandparents, and your calls go through a server you or someone you trust runs, not a company's.",
     '2gether ist eine einfache Anruf-App für die Menschen, die dir am nächsten stehen. Sie klingelt wie ein Telefon, ist leicht genug für Großeltern, und deine Anrufe laufen über einen Server, den du oder jemand deines Vertrauens betreibt, nicht über den eines Konzerns.',
     '2gether برنامهٔ تماسی ساده برای نزدیک‌ترین آدم‌های زندگی‌تان است. مثل تلفن زنگ می‌خورد، آن‌قدر ساده است که پدربزرگ‌ها و مادربزرگ‌ها هم با آن کار می‌کنند، و تماس‌هایتان از سروری می‌گذرد که خودتان یا کسی که به او اعتماد دارید راه انداخته است، نه یک شرکت.'),
    ('Android app <small><span class="sep">· </span>coming soon to Google Play</small>',
     'Android-App <small><span class="sep">· </span>bald bei Google Play</small>',
     'برنامهٔ اندروید <small><span class="sep">· </span>به‌زودی در Google Play</small>'),
    ('>See how it works<', '>So funktioniert’s<', '>ببینید چطور کار می‌کند<'),
    ('alt="Simple mode: big photos of Sam, Mina, Dad and Leila, each with a Video call button"',
     'alt="Einfacher Modus: große Fotos von Sam, Mina, Papa und Leila, jeweils mit einer Taste für einen Videoanruf"',
     'alt="حالت ساده: عکس‌های بزرگ سام، مینا، بابا و لیلا، هر کدام با دکمهٔ تماس تصویری"'),
    ('alt="A video call with Grandma, Sam\'s own camera small in the corner"',
     'alt="Ein Videoanruf mit Oma, Sams eigene Kamera klein in der Ecke"',
     'alt="تماس تصویری با مادربزرگ، و تصویر دوربین خود سام کوچک در گوشه"'),
    ('alt="An incoming video call from Sam, with Decline, Voice and Video buttons"',
     'alt="Ein eingehender Videoanruf von Sam, mit Tasten zum Ablehnen und zum Annehmen mit Sprache oder Video"',
     'alt="تماس تصویری ورودی از سام، با دکمه‌های رد کردن، صوتی و تصویری"'),
    ('>No ads<', '>Keine Werbung<', '>بدون تبلیغات<'),
    ('>No tracking<', '>Kein Tracking<', '>بدون ردیابی<'),
    ('>Your own server<', '>Dein eigener Server<', '>سرور خودتان<'),
    ('>Android and any browser<', '>Android und jeder Browser<', '>اندروید و هر مرورگری<'),
    # features
    ('>Made for the people you call most<', '>Für die Menschen, die du am häufigsten anrufst<', '>برای کسانی که بیشتر از همه با آن‌ها حرف می‌زنید<'),
    ("Everything a family call needs.<br>Nothing it doesn't.",
     'Alles, was ein Familienanruf braucht.<br>Nichts, was er nicht braucht.',
     'هر چه یک تماس خانوادگی لازم دارد.<br>و نه بیشتر.'),
    ('No feeds, no stories, no strangers. Just the people you love, one tap away.',
     'Keine Feeds, keine Storys, keine Fremden. Nur die Menschen, die du liebst, einen Tipp entfernt.',
     'نه فید، نه استوری، نه غریبه. فقط عزیزانتان، با یک لمس.'),

    ('alt="Calling Dad: Dad\'s phone is on silent, with a Ring louder button"',
     'alt="Anruf bei Papa: Papas Telefon ist stumm geschaltet, mit einer Taste, damit es lauter klingelt"',
     'alt="تماس با بابا: گوشی بابا بی‌صداست، با دکمهٔ «بلندتر زنگ بخورد»"'),
    ('Rings like a real phone. Even on silent, if you need it to.',
     'Klingelt wie ein echtes Telefon. Wenn nötig, sogar auf lautlos.',
     'مثل یک تلفن واقعی زنگ می‌خورد. اگر لازم باشد، حتی وقتی بی‌صداست.'),
    ('On Android, calls ring even when the app is closed or the phone is locked, with a full-screen call screen. And you see how it rings on their side.',
     'Unter Android klingeln Anrufe auch, wenn die App geschlossen oder das Telefon gesperrt ist, mit einem Anrufbildschirm über die ganze Fläche. Und du siehst, wie es bei der anderen Person klingelt.',
     'در اندروید، تماس حتی وقتی برنامه بسته است یا گوشی قفل است زنگ می‌خورد، با صفحهٔ تماس تمام‌صفحه. و می‌بینید گوشی طرف مقابل چطور زنگ می‌خورد.'),
    ('Know when their phone is on silent, on vibrate or on Do Not Disturb',
     'Du siehst, ob ihr Telefon lautlos ist, auf Vibration steht oder auf „Bitte nicht stören“',
     'می‌فهمید گوشی‌شان بی‌صداست، روی لرزش است یا روی «مزاحم نشوید»'),
    ("Tap <b>Ring louder</b> to ring through, for the people they've added",
     'Ein Tipp, und es klingelt trotzdem laut: für alle, die sie selbst als Kontakt haben',
     'با <b>بلندتر زنگ بخورد</b> گوشی‌شان با صدا زنگ می‌خورد، برای کسانی که خودشان به مخاطبینشان اضافه کرده‌اند'),
    ('Missed a call? The notification has <b>Call back</b>',
     'Anruf verpasst? Zurückrufen geht direkt aus der Benachrichtigung',
     'تماسی را از دست دادید؟ در اعلانش دکمهٔ <b>تماس مجدد</b> هست'),

    ('alt="Simple mode with four big photos"', 'alt="Einfacher Modus mit vier großen Fotos"', 'alt="حالت ساده با چهار عکس بزرگ"'),
    ('Simple enough for everyone in the family.', 'Einfach genug für die ganze Familie.', 'آن‌قدر ساده که همهٔ خانواده از پسش برمی‌آیند.'),
    ('Simple mode shows big photos of the people they call. One tap, and the call starts. No menus to get lost in.',
     'Der einfache Modus zeigt große Fotos der Menschen, die sie anrufen. Ein Tipp, und der Anruf beginnt. Keine Menüs, in denen man sich verirrt.',
     'حالت ساده عکس‌های بزرگی از کسانی که با آن‌ها تماس می‌گیرند نشان می‌دهد. یک لمس، و تماس شروع می‌شود. بدون منوهایی که آدم در آن‌ها گم شود.'),
    ("Set up someone's phone for them: contacts and photos",
     'Richte das Telefon für jemanden ein: Kontakte und Fotos',
     'گوشی کسی را برایش آماده کنید: مخاطبین و عکس‌ها'),
    ('Touch and hold that forgives a shaky finger',
     'Berühren und Halten, das auch zittrige Finger verzeiht',
     'لمس و نگه‌داشتنی که با دست لرزان هم درست کار می‌کند'),
    ('Answer with voice or with video, as they like',
     'Annehmen mit Sprache oder mit Video, ganz wie sie mögen',
     'جواب دادن با صدا یا با تصویر، هر طور که دوست دارند'),

    ('alt="On Grandma\'s phone: Sam wants to see your screen, with a Show my screen button"',
     'alt="Auf Omas Telefon: Sam möchte deinen Bildschirm sehen, mit einer Taste, um ihn zu zeigen"',
     'alt="روی گوشی مادربزرگ: «سام می‌خواهد صفحه‌تان را ببیند»، با دکمهٔ «نشان دادن صفحه‌ام»"'),
    ('Just ask: “Can I see your screen?”', 'Frag einfach: „Darf ich deinen Bildschirm sehen?“', 'فقط بپرسید: «می‌شود صفحه‌ات را ببینم؟»'),
    ("No more explaining where to tap over the phone. Ask to see their screen from the call's menu: they get one simple question, and as soon as they say yes, their screen is on yours.",
     'Nie wieder am Telefon erklären, wohin man tippen muss. Bitte im Menü des Anrufs darum, ihren Bildschirm zu sehen: Sie bekommen eine einfache Frage, und sobald sie Ja sagen, ist ihr Bildschirm auf deinem.',
     'دیگر لازم نیست پشت تلفن توضیح بدهید کجا را بزنند. از منوی تماس بخواهید صفحه‌شان را ببینید: یک سؤال ساده از آن‌ها پرسیده می‌شود و همین که قبول کنند، صفحه‌شان روی گوشی شماست.'),
    ('Nothing is shared until they tap <b>Show my screen</b>',
     'Nichts wird geteilt, bevor sie zustimmen',
     'تا <b>نشان دادن صفحه‌ام</b> را نزنند، چیزی نشان داده نمی‌شود'),
    ('They can also share on their own, from the same menu',
     'Sie können auch von sich aus teilen, im selben Menü',
     'خودشان هم می‌توانند از همان منو صفحه‌شان را نشان دهند'),
    ("Works from the Android app and from a computer's browser",
     'Funktioniert in der Android-App und im Browser am Computer',
     'در برنامهٔ اندروید و در مرورگر کامپیوتر کار می‌کند'),

    ('alt="Grandma\'s shared screen, with a red circle drawn around the Ring volume switch"',
     'alt="Omas geteilter Bildschirm, mit einem roten Kreis um den Schalter für die Klingellautstärke"',
     'alt="صفحهٔ مادربزرگ که نشان داده می‌شود، با دایره‌ای قرمز دور کلید صدای زنگ"'),
    ('Then point at it, without taking over.', 'Dann zeig darauf, ohne die Kontrolle zu übernehmen.', 'بعد نشانش بدهید، بی‌آن‌که کنترل را بگیرید.'),
    ("Can't find a setting? Draw on their screen to point at what to tap. You see their screen, but you can't touch it: they stay in charge.",
     'Sie finden eine Einstellung nicht? Zeichne auf ihren Bildschirm und zeig, wohin sie tippen sollen. Du siehst ihren Bildschirm, kannst ihn aber nicht bedienen: Sie behalten die Kontrolle.',
     'تنظیمی را پیدا نمی‌کنند؟ روی صفحه‌شان بکشید و نشان دهید کجا را بزنند. صفحه‌شان را می‌بینید، اما نمی‌توانید به آن دست بزنید: اختیار دست خودشان است.'),
    ('Circle the button, draw an arrow: whatever helps', 'Kreise die Taste ein, zeichne einen Pfeil: was eben hilft', 'دور دکمه دایره بکشید، یا فلش: هر چه کمک کند'),
    ('Your drawing shows on their phone, over any app', 'Deine Zeichnung erscheint auf ihrem Telefon, über jeder App', 'نقاشی‌تان روی گوشی آن‌ها، روی هر برنامه‌ای، دیده می‌شود'),
    ('They can stop sharing at any moment', 'Sie können das Teilen jederzeit beenden', 'هر لحظه می‌توانند نشان دادن صفحه را قطع کنند'),

    ('alt="A call with Grandma and Dad, each in their own tile"', 'alt="Ein Anruf mit Oma und Papa, jeder in einer eigenen Kachel"', 'alt="تماس با مادربزرگ و بابا، هر کدام در کادر خودش"'),
    ('The whole family, in one call.', 'Die ganze Familie in einem Anruf.', 'همهٔ خانواده، در یک تماس.'),
    ('Start with one person and add others as you talk, up to six people. Everyone sees everyone.',
     'Beginne mit einer Person und hol während des Gesprächs weitere dazu, bis zu sechs Personen. Alle sehen alle.',
     'با یک نفر شروع کنید و وسط صحبت بقیه را هم اضافه کنید، تا شش نفر. همه همدیگر را می‌بینند.'),
    ('Call waiting, so nobody gets a busy tone', 'Anklopfen, damit niemand ein Besetztzeichen hört', 'انتظار تماس، تا کسی بوق اشغال نشنود'),
    ('Turn your camera on or off any time, even in a voice call', 'Kamera jederzeit an- oder ausschalten, sogar in einem Sprachanruf', 'هر وقت خواستید دوربین را روشن یا خاموش کنید، حتی در تماس صوتی'),
    ('Speaker, earpiece or Bluetooth: your choice', 'Lautsprecher, Hörmuschel oder Bluetooth: du entscheidest', 'بلندگو، گوشی یا بلوتوث: انتخاب با شماست'),

    ('>Invite with a link<', '>Einladen per Link<', '>دعوت با لینک<'),
    ('Send a link: it opens the app, they choose a password, and their contacts are already there.',
     'Schick einen Link: Er öffnet die App, sie wählen ein Passwort, und ihre Kontakte sind schon da.',
     'یک لینک بفرستید: برنامه را باز می‌کند، رمزی انتخاب می‌کنند و مخاطبینشان از قبل آن‌جا هستند.'),
    ('>Recent calls<', '>Letzte Anrufe<', '>تماس‌های اخیر<'),
    ('Every call in one list, missed ones marked, with one tap to call back.',
     'Alle Anrufe in einer Liste, verpasste markiert, Rückruf mit einem Tipp.',
     'همهٔ تماس‌ها در یک فهرست، بی‌پاسخ‌ها مشخص، و تماس مجدد با یک لمس.'),
    ('>A back office<', '>Eine Verwaltung<', '>پنل مدیریت<'),
    ("Add people, set up their phones and see who's in a call, from any browser.",
     'Personen hinzufügen, ihre Telefone einrichten und sehen, wer gerade telefoniert, in jedem Browser.',
     'از هر مرورگری آدم‌ها را اضافه کنید، گوشی‌هایشان را آماده کنید و ببینید چه کسی در تماس است.'),
    # how it works
    ("Your family's own calling service.", 'Der eigene Telefondienst deiner Familie.', 'سرویس تماس خودِ خانواده‌تان.'),
    ('2gether has no central server. Calls go through one that you, or someone you trust, runs.',
     '2gether hat keinen zentralen Server. Anrufe laufen über einen, den du oder jemand deines Vertrauens betreibt.',
     '2gether سرور مرکزی ندارد. تماس‌ها از سروری می‌گذرند که خودتان یا کسی که به او اعتماد دارید راه انداخته است.'),
    ('>Someone runs a server<', '>Jemand betreibt einen Server<', '>کسی یک سرور راه می‌اندازد<'),
    ("At home on a Raspberry Pi or any computer, or on a rented one. It's a single program, or a Docker container.",
     'Zu Hause auf einem Raspberry Pi oder einem beliebigen Computer, oder auf einem gemieteten. Es ist ein einziges Programm oder ein Docker-Container.',
     'در خانه روی یک Raspberry Pi یا هر کامپیوتری، یا روی یک سرور اجاره‌ای. فقط یک برنامه است، یا یک کانتینر Docker.'),
    ('>They invite the family<', '>Die Familie wird eingeladen<', '>خانواده را دعوت می‌کند<'),
    ('An account for each person, with contacts and settings ready, and a link to send them.',
     'Ein Konto für jede Person, mit fertigen Kontakten und Einstellungen, und ein Link zum Verschicken.',
     'برای هر نفر یک حساب، با مخاطبین و تنظیمات آماده، و لینکی برای فرستادن.'),
    ('>Open the link and call<', '>Link öffnen und anrufen<', '>لینک را باز کنید و تماس بگیرید<'),
    ('The link opens 2gether. Choose a password, and the people you call are right there.',
     'Der Link öffnet 2gether. Passwort wählen, und die Menschen, die du anrufst, sind schon da.',
     'لینک، 2gether را باز می‌کند. رمزی انتخاب کنید، و کسانی که با آن‌ها تماس می‌گیرید همان‌جا هستند.'),
    # privacy
    ('Your calls stay in the family.', 'Deine Anrufe bleiben in der Familie.', 'تماس‌هایتان در خانواده می‌ماند.'),
    ('The app talks only to the server you sign in to: your contacts, your calls and your call history are kept there, and nowhere else. No ads, no analytics, no tracking, and nothing sent to us.',
     'Die App spricht nur mit dem Server, bei dem du dich anmeldest: Deine Kontakte, deine Anrufe und dein Anrufverlauf liegen dort und nirgendwo sonst. Keine Werbung, keine Analyse, kein Tracking, und nichts wird an uns geschickt.',
     'برنامه فقط با سروری که به آن وارد می‌شوید حرف می‌زند: مخاطبین، تماس‌ها و سابقهٔ تماس‌هایتان همان‌جا نگه داشته می‌شود و هیچ جای دیگر. بدون تبلیغات، بدون آمارگیری، بدون ردیابی، و هیچ چیز برای ما فرستاده نمی‌شود.'),
    ('>Read the privacy policy<', '>Datenschutzerklärung lesen (auf Englisch)<', '>خواندن سیاست حریم خصوصی (به انگلیسی)<'),
    # closing
    ('Bring your family 2gether.', 'Bring deine Familie 2gether.', 'خانواده را دور هم جمع کنید، با 2gether.'),
    ("The Android app is on its way to Google Play. The source code is on GitHub, under the MIT license.",
     'Die Android-App ist auf dem Weg zu Google Play. Der Quellcode steht unter der MIT-Lizenz auf GitHub.',
     'برنامهٔ اندروید به‌زودی به Google Play می‌آید. کد منبع با مجوز MIT در GitHub است.'),
    ('See it on GitHub<', 'Auf GitHub ansehen<', 'دیدن در GitHub<'),
    ('>Questions and ideas<', '>Fragen und Ideen<', '>پرسش‌ها و ایده‌ها<'),
    # footer
    ('>Privacy policy<', '>Datenschutzerklärung<', '>سیاست حریم خصوصی<'),
    ('>Contact<', '>Kontakt<', '>تماس با ما<'),
    ('The server is built on <a href="https://github.com/3-1gether/galene">a Rust port</a> of <a href="https://galene.org">Galène</a>. People in the pictures are illustrations.',
     'Der Server baut auf <a href="https://github.com/3-1gether/galene">einer Rust-Portierung</a> von <a href="https://galene.org">Galène</a> auf. Die Menschen auf den Bildern sind gezeichnet.',
     'سرور بر پایهٔ <a href="https://github.com/3-1gether/galene">نسخهٔ Rust</a> از <a href="https://galene.org">Galène</a> ساخته شده است. آدم‌های تصاویر طراحی شده‌اند.'),
]

LANGS = {'de': ('de_DE', ''), 'fa': ('fa_IR', ' dir="rtl"')}


def page(lang):
    s = (DOCS / 'index.html').read_text()
    col = 1 if lang == 'de' else 2

    def sub(old, new, count=None):
        nonlocal s
        pat = re.compile(r'\s+'.join(map(re.escape, old.split())))
        s, n = pat.subn(lambda _: new, s)
        if not n or (count and n != count):
            sys.exit(f'{lang}: found {n} times: {old[:70]}')

    for row in T:
        sub(row[0], row[col])
    sub('<html lang="en">', f'<html lang="{lang}"{LANGS[lang][1]}>', 1)
    sub('<meta property="og:url" content="' + SITE + '">', f'<meta property="og:url" content="{SITE}{lang}/">', 1)
    sub('content="en_US"', f'content="{LANGS[lang][0]}"', 1)
    # One level down: the shared files, and the Persian screenshots.
    for f in ['theme.js', 'common.css', 'home.css', 'home.js', 'favicon.svg', 'privacy.html']:
        sub(f'="{f}"', f'="../{f}"')
    sub('src="img/', 'src="../img/fa/' if lang == 'fa' else 'src="../img/')
    # The language links, from here.
    sub('<a href="./" lang="en" hreflang="en" aria-current="page">', '<a href="../" lang="en" hreflang="en">', 1)
    for other in LANGS:
        sub(f'<a href="{other}/" lang="{other}" hreflang="{other}">',
            f'<a href="./" lang="{other}" hreflang="{other}" aria-current="page">' if other == lang
            else f'<a href="../{other}/" lang="{other}" hreflang="{other}">', 1)
    return s


for name in ('privacy.html', 'favicon.svg'):
    (DOCS / name).write_bytes((pathlib.Path('web') / name).read_bytes())
for lang in LANGS:
    (DOCS / lang).mkdir(exist_ok=True)
    (DOCS / lang / 'index.html').write_text(page(lang))
    print(lang, 'ok')
