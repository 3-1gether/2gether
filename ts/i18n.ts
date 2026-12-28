// The calls app's languages: English (the strings in the code) and Persian. The device's
// language by default; Settings → Language overrides it (twogether-lang: 'en' or 'fa').
// Loaded in <head>, so the page has its language and direction before it is drawn.

'use strict';

const LANG_KEY = 'twogether-lang';

/** 'system', 'en' or 'fa': the choice in the settings. */
function langChoice(): 'system' | 'en' | 'fa' {
    try {
        let l = localStorage.getItem(LANG_KEY);
        return l === 'en' || l === 'fa' ? l : 'system';
    } catch(e) {
        return 'system';
    }
}

/** The UI's language: the choice, or for 'system' the device's first language if we have it. */
const LANG = (() => {
    let c = langChoice();
    if(c !== 'system')
        return c;
    let first = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    return first.toLowerCase().startsWith('fa') ? 'fa' : 'en';
})();

/** For toLocale*String: Persian digits and the Solar Hijri calendar in Persian. */
const LOCALE = LANG === 'fa' ? 'fa-IR' : [];

document.documentElement.lang = LANG;
document.documentElement.dir = LANG === 'fa' ? 'rtl' : 'ltr';

const FA = {
    // calls.html
    'Calls · 2gether': 'تماس‌ها · 2gether',
    'Sign in': 'ورود',
    'Username': 'نام کاربری',
    'Username:': 'نام کاربری:',
    'Password': 'رمز عبور',
    'Show password': 'نمایش رمز عبور',
    'At least 8 characters.': 'دست‌کم ۸ نویسه.',
    'Open in the 2gether app': 'باز کردن در برنامهٔ 2gether',
    'New here?': 'تازه‌وارد هستید؟',
    'Create an account': 'ساختن حساب',
    'Calls': 'تماس‌ها',
    'Reconnecting…': 'در حال اتصال دوباره…',
    'Settings': 'تنظیمات',
    'Contacts': 'مخاطبین',
    'Recent': 'اخیر',
    'Add a contact': 'افزودن مخاطب',
    'Their exact username.': 'نام کاربری دقیق او.',
    'Add': 'افزودن',
    'No contacts yet. Add someone by their exact username.': 'هنوز مخاطبی ندارید. کسی را با نام کاربری دقیقش اضافه کنید.',
    'Recent calls': 'تماس‌های اخیر',
    'No calls yet.': 'هنوز تماسی نداشته‌اید.',
    'Back': 'بازگشت',
    'Account': 'حساب',
    'Remove': 'حذف',
    'Change password': 'تغییر رمز عبور',
    'Appearance': 'ظاهر',
    'Theme': 'پوسته',
    'System': 'مانند دستگاه',
    'Light': 'روشن',
    'Dark': 'تیره',
    'Language': 'زبان',
    'Server': 'سرور',
    'Sign out': 'خروج از حساب',
    'Privacy policy': 'حریم خصوصی',
    'Website': 'وب‌سایت',
    'Decline': 'رد کردن',
    'Accept as a voice call': 'پاسخ به‌صورت تماس صوتی',
    'Voice': 'صوتی',
    'Accept with video': 'پاسخ با تصویر',
    'Video': 'تصویری',
    'Call': 'تماس',
    'Your camera': 'دوربین شما',
    'Call duration': 'مدت تماس',
    'Mute': 'بی‌صدا',
    'Unmute': 'باصدا',
    'Camera': 'دوربین',
    'Flip': 'چرخاندن',
    'End': 'پایان',
    'Mute microphone': 'بی‌صدا کردن میکروفون',
    'Unmute microphone': 'روشن کردن میکروفون',
    'Turn camera off': 'خاموش کردن دوربین',
    'Turn camera on': 'روشن کردن دوربین',
    'Switch between front and back camera': 'جابه‌جایی دوربین جلو و عقب',
    'End call': 'پایان تماس',
    'Cancel call': 'لغو تماس',
    'Current password': 'رمز عبور فعلی',
    'New password': 'رمز عبور جدید',
    'Cancel': 'انصراف',
    'Crop the photo': 'برش عکس',
    'Drag the square to move it, or a corner to resize it.': 'مربع را بکشید تا جابه‌جا شود، یا یکی از گوشه‌هایش را تا اندازه‌اش عوض شود.',
    'Part of the photo to keep: arrow keys move it, + and − resize it': 'بخشی از عکس که می‌ماند: با کلیدهای جهت جابه‌جا و با + و − بزرگ و کوچک می‌شود',
    'Use photo': 'استفاده از عکس',
    'Change': 'تغییر',
    'Your name': 'نام شما',
    'Your profile': 'پروفایل شما',
    'Change photo': 'تغییر عکس',
    'Remove photo': 'حذف عکس',
    'Your profile: {name}. Change your name or photo': 'پروفایل شما: {name}. تغییر نام یا عکس',
    'Name': 'نام',
    'Save': 'ذخیره',

    // calls.js
    'Today': 'امروز',
    'Yesterday': 'دیروز',
    '{time} there': 'آنجا ساعت {time}',
    'Called you at {time}': 'ساعت {time} با شما تماس گرفت',
    'Called you yesterday': 'دیروز با شما تماس گرفت',
    'Called you on {day}': '{day} با شما تماس گرفت',
    'You have been signed out. Please sign in again.': 'از حساب خارج شدید. لطفاً دوباره وارد شوید.',
    'Create account': 'ساختن حساب',
    'Already have an account?': 'حساب دارید؟',
    'Choose your password': 'رمز عبورتان را انتخاب کنید',
    'Set password and sign in': 'تعیین رمز و ورود',
    'This invite link has expired or was already used. Sign in, or ask for a new link.':
        'این پیوند دعوت منقضی شده یا پیش‌تر استفاده شده است. وارد شوید یا پیوند تازه‌ای بخواهید.',
    'This sign-in link has expired or was already used. Sign in with your password, or ask for a new link.':
        'این پیوند ورود منقضی شده یا پیش‌تر استفاده شده است. با رمز عبورتان وارد شوید یا پیوند تازه‌ای بخواهید.',
    'You are already signed in. To use this sign-in link, sign out first.':
        'شما وارد شده‌اید. برای استفاده از این پیوند ورود، اول از حساب خارج شوید.',
    'Wrong username or password. After five wrong tries, wait a few minutes.':
        'نام کاربری یا رمز عبور نادرست است. پس از پنج بار اشتباه، چند دقیقه صبر کنید.',
    'No account? Ask the person who runs this server for an invite link.':
        'حساب کاربری ندارید؟ از کسی که این سرور را اداره می‌کند یک پیوند دعوت بخواهید.',
    "Couldn't reach the server. Check your internet connection and try again.":
        'به سرور دسترسی پیدا نشد. اتصال اینترنت خود را بررسی کنید و دوباره امتحان کنید.',
    "The server isn't working right now. Try again later, or tell the person who runs it.":
        'سرور اکنون کار نمی‌کند. بعداً دوباره امتحان کنید، یا به کسی که آن را اداره می‌کند خبر دهید.',
    'Your password was changed.': 'رمز عبورتان تغییر کرد.',
    'Wrong password. After five wrong tries, wait a few minutes.': 'رمز عبور نادرست است. پس از پنج بار اشتباه، چند دقیقه صبر کنید.',
    'Your name: {name}. Change it': 'نام شما: {name}. تغییر دادن',
    'Your photo was changed.': 'عکستان تغییر کرد.',
    "Couldn't read that picture.": 'این تصویر خوانده نشد.',
    'Your photo was removed.': 'عکستان حذف شد.',
    'Sign out?': 'از حساب خارج می‌شوید؟',
    'To use 2gether here again, you need your password or a new sign-in link.':
        'برای استفادهٔ دوباره از 2gether در اینجا، به رمز عبورتان یا یک پیوند ورود تازه نیاز دارید.',
    'Remove your photo?': 'عکستان حذف شود؟',
    'People see your initial instead.': 'به جای آن، حرف اول نامتان دیده می‌شود.',
    'Your contacts see this name. They find you by your username, {username}.':
        'مخاطبانتان این نام را می‌بینند. شما را با نام کاربری‌تان، {username}، پیدا می‌کنند.',
    'Your name was changed.': 'نامتان تغییر کرد.',
    'Your contacts now see your username.': 'مخاطبانتان اکنون نام کاربری شما را می‌بینند.',
    'Call declined': 'تماس رد شد',
    'Call cancelled': 'تماس لغو شد',
    'No answer': 'پاسخی داده نشد',
    'Missed call': 'تماس بی‌پاسخ',
    'Call ended': 'تماس پایان یافت',
    'Connecting…': 'در حال اتصال…',
    'Missed call from {name}': 'تماس بی‌پاسخ از {name}',
    'Video call': 'تماس تصویری',
    'Voice call': 'تماس صوتی',
    'Online': 'آنلاین',
    'Never seen': 'تاکنون دیده نشده',
    'No account yet': 'هنوز حساب ندارد',
    'Camera off': 'دوربین خاموش',
    'Call details': 'جزئیات تماس',
    'You': 'شما',
    '{n}% lost': '{n}٪ از دست رفته',
    'Connection': 'اتصال',
    'direct': 'مستقیم',
    'through the relay': 'از طریق رله',
    'round trip {ms} ms': 'رفت‌وبرگشت {ms} میلی‌ثانیه',
    'Add someone to the call': 'افزودن کسی به تماس',
    'Later': 'بعداً',
    'Remove from contacts': 'حذف از مخاطبین',
    'Sound and camera check': 'بررسی صدا و دوربین',
    'Only you see and hear this.': 'فقط خودتان این را می‌بینید و می‌شنوید.',
    'Say something: the bar moves when your microphone hears you.': 'چیزی بگویید: وقتی میکروفون صدایتان را بشنود، نوار تکان می‌خورد.',
    'Your microphone works.': 'میکروفونتان کار می‌کند.',
    'Record and listen': 'ضبط کنید و بشنوید',
    'Recording: say something…': 'در حال ضبط: چیزی بگویید…',
    'Playing…': 'در حال پخش…',
    "Couldn't play your recording.": 'صدای ضبط‌شده پخش نشد.',
    'Play the ringtone': 'پخش زنگ',
    'Stop': 'توقف',
    'This is how a call sounds here.': 'تماس‌ها در اینجا این‌طور زنگ می‌زنند.',
    'This is how your phone rings. If you hear nothing, check silent mode, Focus and the ringer volume.': 'گوشی‌تان این‌طور زنگ می‌خورد. اگر صدایی نمی‌شنوید، حالت بی‌صدا، Focus و بلندی صدای زنگ را بررسی کنید.',
    'Your phone rings at volume {n}%.': 'گوشی‌تان با صدای {n}٪ زنگ می‌خورد.',
    'Your phone rings quietly (volume {n}%). Turn the ring volume up.': 'گوشی‌تان با صدای کم زنگ می‌خورد (صدا {n}٪). صدای زنگ را زیاد کنید.',
    'Your phone is on vibrate: calls make no sound.': 'گوشی‌تان روی لرزش است: تماس‌ها صدا ندارند.',
    'Your phone is on silent: calls make no sound.': 'گوشی‌تان بی‌صداست: تماس‌ها صدا ندارند.',
    'Do Not Disturb is on: calls may make no sound.': '«مزاحم نشوید» روشن است: شاید تماس‌ها صدا نداشته باشند.',
    'Call again': 'تماس دوباره',
    'Add to contacts': 'افزودن به مخاطبین',
    'Call {name} now?': 'اکنون با {name} تماس می‌گیرید؟',
    "It's {time} where they are. They may be asleep.": 'آنجا ساعت {time} است. شاید خواب باشد.',
    'Turn flashlight on': 'روشن کردن چراغ‌قوه',
    'Turn flashlight off': 'خاموش کردن چراغ‌قوه',
    "The flashlight didn't turn on.": 'چراغ‌قوه روشن نشد.',
    'Blink while it rings': 'چشمک زدن هنگام زنگ',
    'The camera light blinks when someone calls, on silent too': 'وقتی کسی تماس می‌گیرد، چراغ دوربین چشمک می‌زند، حتی در حالت بی‌صدا',
    'The camera light blinks when someone calls, on silent too, but not at night':
        'وقتی کسی تماس می‌گیرد، چراغ دوربین چشمک می‌زند، حتی در حالت بی‌صدا، ولی نه در شب',
    'Say who is calling': 'گفتن نام تماس‌گیرنده',
    'Your phone reads the name aloud every 3 seconds while it rings': 'گوشی هنگام زنگ خوردن، هر ۳ ثانیه نام را بلند می‌خواند',
    'Your night': 'شب شما',
    "Your contacts see a moon then, are asked before they call you, and can't make your phone ring louder. Choose the same time twice for no night.":
        'در این ساعت‌ها مخاطبان شما نماد ماه را می‌بینند، پیش از تماس با شما از آن‌ها پرسیده می‌شود و نمی‌توانند زنگ گوشی شما را بلندتر کنند. اگر شب نمی‌خواهید، هر دو ساعت را یکی بگذارید.',
    'From': 'از',
    'To': 'تا',
    'Off': 'خاموش',
    'No night': 'بدون شب',
    '{time}, until the next day': '{time}، تا روز بعد',
    'Show the time in': 'نمایش ساعت',
    '12 hours': '۱۲ ساعته',
    '24 hours': '۲۴ ساعته',
    'Simple mode': 'حالت ساده',
    'Big photos; one tap starts a call': 'عکس‌های بزرگ؛ با یک لمس، تماس',
    'Tapping a photo starts': 'لمس عکس شروع می‌کند',
    'Settings (touch and hold)': 'تنظیمات (لمس کنید و نگه دارید)',
    'Touch and hold to open the settings.': 'برای باز کردن تنظیمات، لمس کنید و نگه دارید.',
    'No contacts yet.': 'هنوز مخاطبی ندارید.',
    'Share your screen': 'اشتراک‌گذاری صفحه',
    'The phone is ringing loudly': 'گوشی با صدای بلند زنگ می‌خورد',
    '{name} has 2gether open': '2gether روی گوشی {name} باز است',
    'The phone is ringing': 'گوشی زنگ می‌خورد',
    '{name} may not hear it': 'شاید {name} صدای زنگ را نشنود',
    'It rings quietly (volume {n}%)': 'با صدای کم زنگ می‌خورد (صدا {n}٪)',
    'Volume {n}%': 'صدا {n}٪',
    'The phone is on vibrate': 'گوشی روی لرزش است',
    'The phone is on silent': 'گوشی بی‌صداست',
    'Do Not Disturb is on': '«مزاحم نشوید» روشن است',
    "The phone can't ring": 'گوشی زنگ نمی‌خورد',
    "2gether's notifications are off there": 'اعلان‌های 2gether در آن خاموش است',
    'Ring louder': 'بلندتر زنگ بخورد',
    'Asked the phone to ring louder': 'از گوشی خواسته شد بلندتر زنگ بخورد',
    "Only people in {name}'s contacts can do that": 'فقط مخاطبان {name} می‌توانند این کار را بکنند',
    "It's quiet time for {name} now, so their phone can't ring louder.": 'الان برای {name} وقت سکوت است و گوشی نمی‌تواند بلندتر زنگ بخورد.',
    'Ask to see their screen': 'درخواست دیدن صفحه‌اش',
    'Asking {name} to show their screen…': 'در حال درخواست از {name} برای نشان دادن صفحه‌اش…',
    'Waiting for {name} to answer…': 'در انتظار پاسخ {name}…',
    'No answer from {name} yet': '{name} هنوز پاسخ نداده است',
    "Your question didn't reach {name}. Try again.": 'درخواست شما به {name} نرسید. دوباره امتحان کنید.',
    '{name} wants to see your screen': '{name} می‌خواهد صفحه‌تان را ببیند',
    'They see everything on your screen until you stop sharing.': 'تا وقتی اشتراک را قطع نکنید، همه چیزِ صفحه‌تان را می‌بیند.',
    'Show my screen': 'نشان دادن صفحه‌ام',
    '{name} said not now': '{name} گفت الان نه',
    "{name} can't share their screen from this device": '{name} نمی‌تواند از این دستگاه صفحه‌اش را نشان دهد',
    "Draw on {name}'s screen to point at things": 'برای نشان دادن چیزی، روی صفحهٔ {name} بکشید',
    "{name} can't see your drawing yet: their phone must let 2gether display over other apps": '{name} هنوز کشیدهٔ شما را نمی‌بیند: گوشی‌اش باید به 2gether اجازهٔ نمایش روی برنامه‌های دیگر بدهد',
    '{name} needs the latest 2gether app to see your drawing': '{name} برای دیدن کشیدهٔ شما به تازه‌ترین نسخهٔ 2gether نیاز دارد',
    "{name} can't see your drawing on this device": '{name} روی این دستگاه کشیدهٔ شما را نمی‌بیند',
    'Let {name} point at things on your screen?': 'اجازه می‌دهید {name} روی صفحه‌تان چیزها را نشان دهد؟',
    'Android asks you to let 2gether display over other apps. If it says the setting is restricted, open App info for 2gether, tap ⋮ and Allow restricted settings, then try again.': 'اندروید می‌پرسد آیا 2gether روی برنامه‌های دیگر نمایش داده شود. اگر گفت این تنظیم محدود است، اطلاعات برنامهٔ 2gether را باز کنید، ⋮ را بزنید و «اجازه دادن به تنظیمات محدودشده» را انتخاب کنید و دوباره امتحان کنید.',
    'Allow': 'اجازه',
    'Stop sharing your screen': 'توقف اشتراک‌گذاری صفحه',
    "You're sharing your screen": 'صفحهٔ شما در حال اشتراک‌گذاری است',
    "Couldn't share your screen: {error}": 'اشتراک‌گذاری صفحه ممکن نشد: {error}',
    "{name}'s screen": 'صفحهٔ {name}',
    'Close': 'بستن',
    'End this call and answer': 'پایان این تماس و پاسخ',
    'Your connection is weak': 'اتصال شما ضعیف است',
    'Weak connection…': 'اتصال ضعیف است…',
    'Waiting for the picture…': 'در انتظار تصویر…',
    '{name} is listening in': '{name} مخفیانه به تماس گوش می‌دهد',
    "{name}'s connection is weak": 'اتصال {name} ضعیف است',
    'Your battery is low ({n}%)': 'باتری شما کم است ({n}٪)',
    "{name}'s battery is low ({n}%)": 'باتری {name} کم است ({n}٪)',
    'Speaker': 'بلندگو',
    'Phone': 'گوشی',
    'Headphones': 'هدفون',
    'Bluetooth': 'بلوتوث',
    'Audio output': 'خروجی صدا',
    'More options': 'گزینه‌های بیشتر',
    'Audio output: {name}': 'خروجی صدا: {name}',
    'None of your contacts can be added.': 'هیچ‌کدام از مخاطبین شما را نمی‌توان افزود.',
    'Ringing {name}…': 'در حال زنگ زدن به {name}…',
    'with {names}': 'با {names}',
    'Group video call': 'تماس تصویری گروهی',
    'Group voice call': 'تماس صوتی گروهی',
    'People in the call': 'افراد در تماس',
    'already in the call': 'از قبل در تماس است',
    'the call is full': 'تماس پر است',
    'you are not in the call': 'شما در این تماس نیستید',
    'Seen {time}': 'بازدید {time}',
    'Seen yesterday {time}': 'بازدید دیروز {time}',
    'Seen {date}': 'بازدید {date}',
    'Voice call {name}': 'تماس صوتی با {name}',
    'Video call {name}': 'تماس تصویری با {name}',
    '{name} added to your contacts.': '{name} به مخاطبینتان اضافه شد.',
    'There is no user called “{name}”.': 'کاربری به نام «{name}» وجود ندارد.',
    'Remove {name}?': '{name} حذف شود؟',
    '{name} will no longer be in your contacts. You can add them again later.':
        '{name} دیگر در مخاطبینتان نخواهد بود. بعداً می‌توانید دوباره اضافه‌اش کنید.',
    '{name} removed from your contacts': '{name} از مخاطبینتان حذف شد',
    '{call}, {duration}': '{call}، {duration}',
    'Incoming video call': 'تماس تصویری ورودی',
    'Incoming voice call': 'تماس صوتی ورودی',
    'Outgoing video call': 'تماس تصویری خروجی',
    'Outgoing voice call': 'تماس صوتی خروجی',
    'Missed video call': 'تماس تصویری بی‌پاسخ',
    'Missed voice call': 'تماس صوتی بی‌پاسخ',
    'Video call, no answer': 'تماس تصویری، بی‌پاسخ',
    'Voice call, no answer': 'تماس صوتی، بی‌پاسخ',
    'Video call, cancelled': 'تماس تصویری، لغو شد',
    'Voice call, cancelled': 'تماس صوتی، لغو شد',
    'Video call, declined': 'تماس تصویری، رد شد',
    'Voice call, declined': 'تماس صوتی، رد شد',
    'Video call, busy': 'تماس تصویری، مشغول',
    'Voice call, busy': 'تماس صوتی، مشغول',
    'Video call in progress': 'تماس تصویری در جریان',
    'Voice call in progress': 'تماس صوتی در جریان',
    'Video call, ringing': 'تماس تصویری، در حال زنگ',
    'Voice call, ringing': 'تماس صوتی، در حال زنگ',
    'Call {name} back (video)': 'تماس تصویری دوباره با {name}',
    'Call {name} back (voice)': 'تماس صوتی دوباره با {name}',
    'Add {name} to contacts': 'افزودن {name} به مخاطبین',
    '{name} no longer has an account.': '{name} دیگر حساب کاربری ندارد.',
    '{n} missed': '{n} بی‌پاسخ',
    'Accept': 'پاسخ',
    'Answer': 'پاسخ',
    'Not now': 'الان نه',
    'You talked for {time}': '{time} با هم حرف زدید',
    '{name} is calling…': '{name} در حال تماس است…',
    '{name} is calling': '{name} تماس می‌گیرد',
    'Incoming video call from {name}': 'تماس تصویری ورودی از {name}',
    'Incoming voice call from {name}': 'تماس صوتی ورودی از {name}',
    'This call has already ended.': 'این تماس پیش‌تر پایان یافته است.',
    'Calling…': 'در حال تماس…',
    'Ringing…': 'در حال زنگ خوردن…',
    'Calls need a secure (https) connection to use the microphone.':
        'برای استفاده از میکروفون، تماس به اتصال امن (https) نیاز دارد.',
    "Couldn't use the microphone: {error}": 'استفاده از میکروفون ممکن نشد: {error}',
    "Couldn't use the camera: {error}": 'استفاده از دوربین ممکن نشد: {error}',
    "Show {name}'s camera in a small window": 'نمایش دوربین {name} در پنجره‌ای کوچک',
    "Show the others' cameras in a small window": 'نمایش دوربین دیگران در پنجره‌ای کوچک',
    'If on, it shows in your shared screen too': 'اگر روشن باشد، در صفحهٔ اشتراک‌گذاشته‌تان هم دیده می‌شود',
    "Couldn't use the camera; this is a voice call.": 'استفاده از دوربین ممکن نشد؛ این یک تماس صوتی است.',
    '{name} is on another call': '{name} در تماس دیگری است',
    "Couldn't join the call: {error}": 'پیوستن به تماس ممکن نشد: {error}',
    'There is no other camera.': 'دوربین دیگری وجود ندارد.',

    // the server's messages (docs/calls-api.md) that people can meet
    'registration is closed': 'ثبت‌نام بسته است.',
    'invalid username': 'نام کاربری نامعتبر است.',
    'no such user': 'چنین کاربری وجود ندارد.',
    "that's you": 'این خود شما هستید.',
    'the name can have at most 64 characters, without control characters':
        'نام حداکثر ۶۴ نویسه می‌تواند داشته باشد، بدون نویسه‌های کنترلی.',
    'the password is too long': 'رمز عبور بیش از حد بلند است.',
    'the password must have at least 8 characters': 'رمز عبور باید دست‌کم ۸ نویسه داشته باشد.',
    'the picture is too large': 'تصویر بیش از حد بزرگ است.',
    'the picture must be a JPEG': 'تصویر باید JPEG باشد.',
    'this name is taken': 'این نام گرفته شده است.',
    'this username is taken': 'این نام کاربری گرفته شده است.',
    'wrong password': 'رمز عبور نادرست است.',
    "you can't call yourself": 'نمی‌توانید با خودتان تماس بگیرید.',
    'Too many calls. Try again in a minute.': 'تماس‌های زیادی گرفته‌اید. یک دقیقه دیگر دوباره امتحان کنید.',
    'no such call': 'این تماس وجود ندارد.',
    'wrong username or password': 'نام کاربری یا رمز عبور اشتباه است',
};

/** The texts in the code: each has a Persian one above, or this doesn't compile. */
type Phrase = keyof typeof FA;
type Values = Record<string, string | number>;

const PERSIAN: Record<string, string | undefined> = FA;

/**
 * [s] in the UI's language, its {placeholders} filled from [vars]. In Persian the values are
 * isolated (FSI…PDI), so a Latin username keeps its place in a right-to-left sentence.
 */
function t(s: Phrase, vars?: Values): string {
    return translate(s, vars);
}

/** t() for text that isn't in the code: the server's messages. */
function translate(s: string, vars?: Values): string {
    let fa = LANG === 'fa';
    let r = (fa && PERSIAN[s]) || s;
    if(!vars)
        return r;
    return r.replace(/\{(\w+)\}/g, (m, k: string) =>
        k in vars ? (fa ? '⁨' + String(vars[k]) + '⁩' : String(vars[k])) : m);
}

/** Digits in the UI's language. */
function digits(s: string | number): string {
    s = String(s);
    return LANG === 'fa' ? s.replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'.charAt(Number(d))) : s;
}

/** Translates the page's own text: text nodes, labels, placeholders and the title. */
function translatePage(root: Element = document.body) {
    if(LANG === 'en')
        return;
    let walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for(let n = walker.nextNode(); n; n = walker.nextNode()) {
        let whole = n.nodeValue ?? '', s = whole.trim(), fa = PERSIAN[s];
        if(fa)
            n.nodeValue = whole.replace(s, fa);
    }
    for(let e of root.querySelectorAll('[aria-label], [title], [placeholder]')) {
        for(let a of ['aria-label', 'title', 'placeholder']) {
            let fa = PERSIAN[e.getAttribute(a) ?? ''];
            if(fa)
                e.setAttribute(a, fa);
        }
    }
    document.title = PERSIAN[document.title] ?? document.title;
}
