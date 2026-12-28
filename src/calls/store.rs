//! The calls state: sessions (`data/var/call-sessions.json`), invites for accounts without a
//! password and sign-in links for accounts with one (`data/var/call-invites.json`), per-user name, contacts,
//! history and push tokens (`data/var/calls/<username>.json`) and picture
//! (`data/var/calls/avatars/<username>.jpg`), the back office's log of finished calls
//! (`data/var/call-log.json`), the server's name (`data/var/call-server.json`), ringing and active calls, and open event sockets.  Everything sits behind one lock; files are small and rewritten whole, by one thread without the lock ([`write_changes`]).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, DirBuilder, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{OnceLock, mpsc};
use std::time::{Duration, Instant};
use std::{env, io, mem, thread};

use parking_lot::{Condvar, Mutex};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::OffsetDateTime;
use tokio::sync::mpsc::UnboundedSender;

const MAX_HISTORY: usize = 200;
const MAX_LOG: usize = 1000;

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub username: String,
    #[serde(with = "time::serde::rfc3339")]
    pub expires: OffsetDateTime,
    /// Fingerprint of the password entry when the session was made: a changed password
    /// (here or by the admin) invalidates the session.
    pub password: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub peer: String,
    pub direction: Direction,
    pub video: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub started: OffsetDateTime,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub answered: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ended: Option<OffsetDateTime>,
    pub status: Status,
    /// A group call: the others who were in it besides `peer`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub with: Vec<String>,
}

// Data files are read whole or not at all (`read_json` sets aside one it can't read), so every
// value an older server wrote must still be read; one never written reads as the fallback.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    In,
    Out,
    #[serde(other)]
    Unknown,
}

/// A call's status in someone's history, and in the back office's log.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Ringing,
    Active,
    Missed,
    Completed,
    Busy,
    Declined,
    Cancelled,
    #[serde(other)]
    Unknown,
}

/// Where a device's pushes go: FCM, or APNs for iOS (`ios-sandbox`: apps run from Xcode).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Platform {
    Android,
    Ios,
    IosSandbox,
    /// The first server (1.0) kept whatever the app said.
    #[serde(other)]
    Unknown,
}

impl Platform {
    /// As an app registers it (`POST push`): none is Android, as the first apps sent.
    pub fn parse(s: &str) -> Option<Platform> {
        match s {
            "" | "android" => Some(Platform::Android),
            "ios" => Some(Platform::Ios),
            "ios-sandbox" => Some(Platform::IosSandbox),
            _ => None,
        }
    }

    pub fn is_ios(self) -> bool {
        matches!(self, Platform::Ios | Platform::IosSandbox)
    }
}

/// The app's language.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    System,
    En,
    Fa,
    /// Not chosen in the app or the back office: each device keeps its own.
    #[default]
    #[serde(rename = "", other)]
    Unset,
}

/// The app's colours.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    System,
    Light,
    Dark,
    /// Not chosen in the app or the back office.
    #[default]
    #[serde(rename = "", other)]
    Unset,
}

/// How the app writes the time.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Clock {
    /// As usual in the app's language.
    #[serde(rename = "system")]
    System,
    #[serde(rename = "12")]
    Hours12,
    #[serde(rename = "24")]
    Hours24,
    /// Not chosen in the app or the back office: as [`Clock::System`].
    #[default]
    #[serde(rename = "", other)]
    Unset,
}

/// Lets the holder of `code` choose the password of an account that has none, once.
#[derive(Clone, Serialize, Deserialize)]
pub struct Invite {
    pub code: String,
    #[serde(with = "time::serde::rfc3339")]
    pub expires: OffsetDateTime,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PushToken {
    pub token: String,
    pub platform: Platform,
    /// The (hashed) session that registered it; the token goes with the session.
    pub session: String,
    /// The base URL the device registered through: the `server` of its pushes.
    #[serde(default)]
    pub server: String,
    /// The app's version as it reports it, e.g. "1.3 (4)"; empty if it didn't.
    #[serde(default)]
    pub version: String,
    /// The device's ID, the same after a reinstall; empty from apps before 1.8.
    #[serde(default)]
    pub device: String,
    /// When the app last registered it (it does on every start), in ms since the epoch; 0 if unknown.
    #[serde(default)]
    pub registered: u64,
}

/// When someone's night begins and ends, in hours of the clock where they are. The same hour twice
/// is no night at all.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Night {
    pub from: u8,
    pub to: u8,
}

impl Default for Night {
    fn default() -> Self {
        Self { from: 22, to: 7 }
    }
}

impl Night {
    fn covers(self, hour: u8) -> bool {
        if self.from <= self.to {
            (self.from..self.to).contains(&hour)
        } else {
            hour >= self.from || hour < self.to
        }
    }
}

/// Nothing chosen: such a setting isn't written to the file.
fn is_unset<T: Default + PartialEq>(setting: &T) -> bool {
    *setting == T::default()
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UserData {
    /// The name shown to others, set by the user; empty shows the username.
    pub name: String,
    /// The picture's version (its upload time in ms, so a URL never names two pictures); 0 if none.
    pub avatar: u64,
    pub contacts: Vec<String>,
    /// Newest first.
    pub history: VecDeque<Entry>,
    pub push: Vec<PushToken>,
    /// When the user was last online (their last event socket closed), in ms since the epoch; 0 if never.
    pub seen: u64,
    /// Simple mode: the home screen is big photos of the contacts, one tap a video call.
    pub simple: bool,
    pub lang: Lang,
    /// In simple mode, a tap on a photo starts a voice call instead of a video call.
    pub voice: bool,
    /// The IANA name of the time zone their device was last in; empty if it never said.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub timezone: String,
    #[serde(skip_serializing_if = "is_unset")]
    pub night: Night,
    #[serde(skip_serializing_if = "is_unset")]
    pub theme: Theme,
    #[serde(skip_serializing_if = "is_unset")]
    pub clock: Clock,
    /// Their Android phone says who is calling while it rings; `None` until chosen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub say: Option<bool>,
    /// Its camera light blinks while it rings; `None` until chosen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flash: Option<bool>,
}

impl UserData {
    /// Whether it's their night now; never, if their device didn't say where it is.
    pub fn is_night(&self) -> bool {
        jiff::Timestamp::now()
            .in_tz(&self.timezone)
            .is_ok_and(|there| self.night.covers(there.hour().unsigned_abs()))
    }

    /// What `GET me`, the `settings` event and the back office show of the settings.
    pub fn settings(&self) -> Value {
        json!({"simple": self.simple, "lang": self.lang, "voice": self.voice, "night": self.night,
            "theme": self.theme, "clock": self.clock, "say": self.say, "flash": self.flash})
    }
}

pub struct Call {
    pub group: String,
    pub caller: String,
    pub callee: String,
    pub video: bool,
    pub started: OffsetDateTime,
    pub answered: Option<OffsetDateTime>,
    /// The passes to its group.
    pub tokens: Vec<Pass>,
    /// People added during the call (a group call once there is one).
    pub added: Vec<Added>,
    /// The caller or callee, once they left a group call.
    pub left: Vec<String>,
    /// How each person's connection went, in the order they first showed up.
    pub quality: Vec<Quality>,
    /// How the callee's phone rings, as it said (`POST calls/<id>/ringer`): the one most likely heard.
    pub ringer: Option<Ringer>,
    /// The caller asked the callee's phones to ring louder (once a call: each ask rings them all again).
    pub louder: bool,
}

/// A pass to a call's group, and whose it is.
pub struct Pass {
    pub user: String,
    pub token: String,
}

/// How a phone rings, from the least to the most likely to be heard (docs/calls-api.md, Ring
/// status).
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Ringer {
    Blocked,
    Silent,
    Vibrate,
    Sound,
    Open,
    Loud,
}

impl Ringer {
    pub fn parse(s: &str) -> Option<Ringer> {
        match s {
            "blocked" => Some(Ringer::Blocked),
            "silent" => Some(Ringer::Silent),
            "vibrate" => Some(Ringer::Vibrate),
            "sound" => Some(Ringer::Sound),
            "open" => Some(Ringer::Open),
            "loud" => Some(Ringer::Loud),
            _ => None,
        }
    }
}

/// One person's connection during an answered call, from samples of what the server receives
/// from them (`up`) and sends them (`down`), as summarised for the back office.
#[derive(Default)]
pub struct Quality {
    pub user: String,
    samples: f64,
    up: f64,
    down: f64,
    loss: f64,
    max_loss: f64,
    /// Sums and counts: not every sample has them.
    jitter: (f64, f64),
    rtt: (f64, f64),
    codecs: Vec<String>,
}

impl Quality {
    pub fn new(user: String) -> Quality {
        Quality {
            user,
            ..Quality::default()
        }
    }

    pub fn add(&mut self, up: &Value, down: &Value) {
        // Of the two directions, the worse.
        let worst = |k: &str| {
            [up, down]
                .iter()
                .filter_map(|s| s[k].as_f64())
                .fold(0.0, f64::max)
        };
        self.samples += 1.0;
        self.up += up["bitrate"].as_f64().unwrap_or(0.0);
        self.down += down["bitrate"].as_f64().unwrap_or(0.0);
        let loss = worst("loss");
        self.loss += loss;
        self.max_loss = self.max_loss.max(loss);
        for (k, (sum, n)) in [("jitter", &mut self.jitter), ("rtt", &mut self.rtt)] {
            let x = worst(k);
            if x > 0.0 {
                *sum += x;
                *n += 1.0;
            }
        }
        for c in [up, down]
            .into_iter()
            .filter_map(|s| s["codecs"].as_array())
            .flatten()
            .filter_map(Value::as_str)
        {
            if !self.codecs.iter().any(|x| x == c) {
                self.codecs.push(c.to_owned());
            }
        }
    }

    /// Averages (bit/s, loss 0–1, ms; null if never measured) and the worst loss.
    pub fn json(&self) -> Value {
        let round = |x: f64, k: f64| (x * k).round() / k;
        let avg = |(sum, n): (f64, f64)| (n > 0.0).then(|| round(sum / n, 10.0));
        json!({
            "username": self.user, "codecs": self.codecs,
            "loss": round(self.loss / self.samples, 1e4), "maxLoss": round(self.max_loss, 1e4),
            "rtt": avg(self.rtt), "jitter": avg(self.jitter),
            "up": round(self.up / self.samples, 1.0), "down": round(self.down / self.samples, 1.0),
        })
    }
}

#[derive(Clone)]
pub struct Added {
    pub user: String,
    /// Who added them.
    pub by: String,
    pub state: AddedState,
    /// When it began to ring for them: someone added again rings anew.
    pub since: Instant,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AddedState {
    Ringing,
    Joined,
    Declined,
    Missed,
    Left,
}

impl Call {
    /// Who is in the call: the caller and the callee once it was answered, and the added who
    /// joined; not those who left.
    pub fn joined(&self) -> Vec<String> {
        let mut v = vec![];
        if self.answered.is_some() {
            for u in [&self.caller, &self.callee] {
                if !self.left.contains(u) {
                    v.push(u.clone());
                }
            }
        }
        for a in self.added.iter().filter(|a| a.state == AddedState::Joined) {
            if !v.contains(&a.user) {
                v.push(a.user.clone());
            }
        }
        v
    }

    pub fn ringing_added(&self) -> impl Iterator<Item = &Added> {
        self.added.iter().filter(|a| a.state == AddedState::Ringing)
    }

    /// Ringing for `user` to answer: the callee of a call not yet answered, or someone added.
    pub fn ringing_for(&self, user: &str) -> bool {
        (self.callee == user && self.answered.is_none())
            || self.ringing_added().any(|a| a.user == user)
    }

    /// Ringing for `user` (unanswered, or an add), or `user` ringing someone with it: busy for
    /// any other call then. Someone in an answered call can still be rung (call waiting).
    pub fn rings(&self, user: &str) -> bool {
        (self.answered.is_none() && (self.caller == user || self.callee == user))
            || self.ringing_added().any(|a| a.user == user)
    }
}

/// An open event socket.
pub struct Conn {
    pub id: u64,
    pub session: String,
    pub tx: UnboundedSender<ToSocket>,
}

#[derive(Debug, PartialEq)]
pub enum ToSocket {
    Event(String),
    Close,
}

pub struct State {
    dir: PathBuf,
    pub sessions: HashMap<String, Session>,
    /// By username.
    pub invites: HashMap<String, Invite>,
    users: HashMap<String, UserData>,
    pub calls: HashMap<String, Call>,
    /// Finished calls for the back office, newest first.
    pub log: VecDeque<Value>,
    /// The server's name, set in the back office; empty until then.
    pub server_name: String,
    pub conns: HashMap<String, Vec<Conn>>,
    pub ring_timeout: Duration,
    pub grace: Duration,
    /// By username: the calls each account may start at once (see `new_call`).
    pub call_credit: HashMap<String, Credit>,
    changes: Changes,
}

pub struct Credit {
    pub calls: f64,
    /// When it was counted.
    pub at: Instant,
}

/// What others see of a user.
pub struct Profile {
    pub name: String,
    /// The picture's version.
    pub avatar: u64,
}

/// The files changed since the writer last took them; it writes each as it is then, so many
/// changes make one write.
#[derive(Default)]
struct Changes {
    sessions: bool,
    invites: bool,
    log: bool,
    server: bool,
    /// By username: write the file (true), or remove it (false: the account was deleted).
    users: HashMap<String, bool>,
}

/// `data/var/call-server.json`.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct ServerFile {
    name: String,
}

/// A file that is there but can't be read starts again empty, and is kept under another name
/// (`<name>.unreadable-<unix seconds>`) to recover by hand: the next save would overwrite it.
fn read_json<T: DeserializeOwned + Default>(path: &Path) -> T {
    let why = match fs::read(path) {
        Ok(data) => match serde_json::from_slice(&data) {
            Ok(v) => return v,
            // Not the error's text: it can quote the file, and so someone's name.
            Err(e) => format!("line {} column {}", e.line(), e.column()),
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => return T::default(),
        Err(e) => e.to_string(),
    };
    let suffix = format!(".unreadable-{}", OffsetDateTime::now_utc().unix_timestamp());
    let mut aside = path.as_os_str().to_owned();
    aside.push(&suffix);
    // The directory, not the file: its name can be a username.
    let dir = path.parent().unwrap_or(path).display();
    match fs::rename(path, &aside) {
        Ok(()) => log::warn!("{dir}: a file can't be read ({why}); kept as <name>{suffix}"),
        Err(e) => log::warn!("{dir}: a file can't be read ({why}), nor set aside: {e}"),
    }
    T::default()
}

/// Write to a temporary file and rename, so a crash never leaves half a file. Only the server's
/// user may read it (sessions, invite codes, push tokens), as galene-config's own files.
pub fn write_file(path: &Path, data: &[u8]) -> io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    // A name of its own: two uploads of one picture are written at the same time.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = fs::remove_file(&tmp); // the mode applies only to a new file (one a crash left)
    let r = path
        .parent()
        .map_or(Ok(()), |d| {
            DirBuilder::new().recursive(true).mode(0o700).create(d)
        })
        .and_then(|()| {
            let mut f = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)?;
            f.write_all(data)?;
            // On disk before it takes the name: a power cut must not leave the name on an empty file.
            f.sync_all()
        })
        .and_then(|()| fs::rename(&tmp, path));
    if let Err(e) = &r {
        let _ = fs::remove_file(&tmp);
        // The directory, not the file: its name can be a username.
        let dir = path.parent().unwrap_or(path).display();
        log::info!("Write a file in {dir}: {e}");
    }
    r
}

fn to_json(v: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(v).unwrap_or_default()
}

/// Changes so far, each counted with the state's lock held; and how many of them are on disk.
static CHANGED: AtomicU64 = AtomicU64::new(0);
static WRITTEN: Mutex<u64> = Mutex::new(0);
static ON_DISK: Condvar = Condvar::new();

/// The writer thread's wake-up call, which starts it (`init` does, before any change).
fn writer() -> &'static mpsc::SyncSender<()> {
    static WAKE: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    WAKE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            for () in rx {
                write_changes();
            }
        });
        tx
    })
}

pub fn start_writer() {
    writer();
}

/// Counts a change and wakes the writer thread, unless it is already due to run. Called with the
/// state's lock held.
fn wake_writer() {
    CHANGED.fetch_add(1, Ordering::Relaxed);
    let _ = writer().try_send(());
}

/// Held while the changes are written: one run at a time (the writer thread's, or a flush), so a
/// file's last write is its latest state.
pub(super) static WRITING: Mutex<()> = Mutex::new(());

/// Writes the files changed since the last time, without the lock: on an SD card each takes tens
/// of ms, and every request needs the lock.
pub fn write_changes() {
    let _one = WRITING.lock();
    let (files, upto) = {
        let mut st = super::lock();
        (st.take_changes(), CHANGED.load(Ordering::Relaxed))
    };
    for (path, data) in files {
        match data {
            // It logs what fails.
            Some(data) => _ = write_file(&path, &data),
            None => remove_file(&path),
        }
    }
    let mut written = WRITTEN.lock();
    *written = (*written).max(upto);
    ON_DISK.notify_all();
}

/// Waits until every change so far is on disk, as the writer thread writes them. Not by writing
/// them here: the writer, done, takes its turn again at once while changes keep coming, and this
/// could wait for ever.
pub fn written() {
    let want = {
        let _st = super::lock();
        CHANGED.load(Ordering::Relaxed)
    };
    let mut written = WRITTEN.lock();
    ON_DISK.wait_while(&mut written, |w| *w < want);
}

/// Removes a deleted account's data file or picture, or a picture deleted; one that isn't there is
/// gone already.
pub fn remove_file(path: &Path) {
    if let Err(e) = fs::remove_file(path)
        && e.kind() != io::ErrorKind::NotFound
    {
        // The directory, not the file: its name can be a username.
        let dir = path.parent().unwrap_or(path).display();
        log::warn!("Remove a file in {dir}: {e}");
    }
}

fn user_file(dir: &Path, name: &str) -> PathBuf {
    dir.join("var").join("calls").join(format!("{name}.json"))
}

/// The usernames with a data file in the data directory `dir`, read without the lock: a file the
/// writer makes meanwhile is of data in memory, which [`State::known_users`] adds.
pub fn user_files(dir: &Path) -> Vec<String> {
    let dir = dir.join("var").join("calls");
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".json")?.to_owned()))
        .collect()
}

fn secs(var: &str, default: u64) -> Duration {
    Duration::from_secs(
        env::var(var)
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(default),
    )
}

/// Removes what writes cut short by a crash left in `var` ([`write_file`]'s `<file>.<n>.tmp`, and
/// `<file>.tmp` from servers before): nothing else would, and they can hold a deleted account's
/// data, which backups would keep. Only those: data files and pictures.
fn remove_leftovers(var: &Path) {
    let leftover = |name: &str| {
        let Some(file) = name.strip_suffix(".tmp") else {
            return false;
        };
        let file = match file.rsplit_once('.') {
            Some((f, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => f,
            _ => file,
        };
        file.ends_with(".json") || file.ends_with(".jpg")
    };
    let mut n = 0;
    for dir in [var.to_owned(), var.join("calls"), var.join("calls/avatars")] {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            if e.file_name().to_str().is_some_and(leftover)
                && e.file_type().is_ok_and(|t| t.is_file())
                && fs::remove_file(e.path()).is_ok()
            {
                n += 1;
            }
        }
    }
    if n > 0 {
        log::info!("Calls: removed {n} temporary files that a crash left");
    }
}

impl State {
    pub fn new(dir: &Path) -> State {
        remove_leftovers(&dir.join("var"));
        let mut sessions: HashMap<String, Session> =
            read_json(&dir.join("var").join("call-sessions.json"));
        let now = OffsetDateTime::now_utc();
        sessions.retain(|_, s| s.expires > now);
        let mut invites: HashMap<String, Invite> =
            read_json(&dir.join("var").join("call-invites.json"));
        invites.retain(|_, i| i.expires > now);
        State {
            dir: dir.to_owned(),
            sessions,
            invites,
            users: HashMap::new(),
            calls: HashMap::new(),
            log: read_json(&dir.join("var").join("call-log.json")),
            server_name: read_json::<ServerFile>(&dir.join("var").join("call-server.json")).name,
            conns: HashMap::new(),
            ring_timeout: secs("TWOGETHER_RING_TIMEOUT_SECS", 45),
            grace: secs("TWOGETHER_CALL_GRACE_SECS", 30),
            call_credit: HashMap::new(),
            changes: Changes::default(),
        }
    }

    /// What changed, for the writer: each file with its content now, or None to remove it.
    /// Only serialising happens under the lock: small files, and the log (up to ~0.7 MB, ~1 ms on
    /// a laptop).
    pub(super) fn take_changes(&mut self) -> Vec<(PathBuf, Option<Vec<u8>>)> {
        let c = mem::take(&mut self.changes);
        let var = |name: &str| self.dir.join("var").join(name);
        let mut files = vec![];
        if c.sessions {
            files.push((var("call-sessions.json"), Some(to_json(&self.sessions))));
        }
        if c.invites {
            files.push((var("call-invites.json"), Some(to_json(&self.invites))));
        }
        if c.log {
            files.push((var("call-log.json"), Some(to_json(&self.log))));
        }
        if c.server {
            let name = self.server_name.clone();
            files.push((var("call-server.json"), Some(to_json(&ServerFile { name }))));
        }
        files.extend(c.users.into_iter().filter_map(|(name, write)| {
            // One to write is in memory: save_user loads it, forget leaves it empty.
            let data = if write {
                Some(to_json(self.users.get(&name)?))
            } else {
                None
            };
            Some((user_file(&self.dir, &name), data))
        }));
        files
    }

    pub fn avatar_file(&self, name: &str) -> PathBuf {
        self.dir
            .join("var")
            .join("calls")
            .join("avatars")
            .join(format!("{name}.jpg"))
    }

    pub fn profile(&mut self, name: &str) -> Profile {
        let d = self.user(name);
        Profile {
            name: d.name.clone(),
            avatar: d.avatar,
        }
    }

    pub fn save_invites(&mut self) {
        self.changes.invites = true;
        wake_writer();
    }

    pub fn save_server(&mut self) {
        self.changes.server = true;
        wake_writer();
    }

    pub fn save_sessions(&mut self) {
        self.changes.sessions = true;
        wake_writer();
    }

    /// A user's data, read from disk the first time.  Calls that were ringing or active
    /// when the server stopped are closed.
    pub fn user(&mut self, name: &str) -> &mut UserData {
        let dir = &self.dir;
        self.users.entry(name.to_owned()).or_insert_with(|| {
            let mut d: UserData = read_json(&user_file(dir, name));
            for e in &mut d.history {
                match e.status {
                    Status::Ringing => e.status = Status::Missed,
                    Status::Active => e.status = Status::Completed,
                    _ => {}
                }
            }
            d
        })
    }

    /// Forgets a deleted account: its data and picture. Its data stays in memory, empty, so
    /// nothing reads back the file before the writer removes it.
    pub fn forget(&mut self, name: &str) {
        self.users.insert(name.to_owned(), UserData::default());
        self.changes.users.insert(name.to_owned(), false);
        wake_writer();
        // Under the lock, unlike the data file: an upload that comes after it checks, under the
        // lock, that its picture is still there.
        remove_file(&self.avatar_file(name));
    }

    pub fn save_user(&mut self, name: &str) {
        self.user(name); // in memory, where the writer takes it from
        self.changes.users.insert(name.to_owned(), true);
        wake_writer();
    }

    /// Usernames with data, in a file (`on_disk`, from [`user_files`]) or so far only in memory
    /// (for push token moves).
    pub fn known_users(&self, on_disk: Vec<String>) -> Vec<String> {
        let mut names: HashSet<String> = self.users.keys().cloned().collect();
        names.extend(on_disk);
        names.into_iter().collect()
    }

    pub fn add_history(&mut self, name: &str, e: Entry) {
        let h = &mut self.user(name).history;
        h.push_front(e);
        h.truncate(MAX_HISTORY);
        self.save_user(name);
    }

    // shortcut: the writer rewrites up to 1000 calls (~0.7 MB, serialised under the lock) after calls end, fine at a few calls an hour; append to a file if that grows.
    pub fn log_call(&mut self, call: Value) {
        self.log.push_front(call);
        self.log.truncate(MAX_LOG);
        self.changes.log = true;
        wake_writer();
    }

    pub fn update_history(&mut self, name: &str, id: &str, f: impl FnOnce(&mut Entry)) {
        if let Some(e) = self.user(name).history.iter_mut().find(|e| e.id == id) {
            f(e);
            self.save_user(name);
        }
    }

    /// Removes the sessions matching `pred`, with their push tokens, and closes their
    /// event sockets.
    pub fn revoke(&mut self, pred: impl Fn(&str, &Session) -> bool) {
        let gone: Vec<(String, String)> = self
            .sessions
            .iter()
            .filter(|(h, s)| pred(h, s))
            .map(|(h, s)| (h.clone(), s.username.clone()))
            .collect();
        if gone.is_empty() {
            return;
        }
        for (h, user) in &gone {
            self.sessions.remove(h);
            let push = &mut self.user(user).push;
            let n = push.len();
            push.retain(|p| p.session != *h);
            if push.len() != n {
                self.save_user(user);
            }
            for c in self
                .conns
                .get(user)
                .into_iter()
                .flatten()
                .filter(|c| c.session == *h)
            {
                let _ = c.tx.send(ToSocket::Close);
            }
        }
        self.save_sessions();
    }

    pub fn emit(&self, user: &str, ev: &Value) {
        let text = ev.to_string();
        for c in self.conns.get(user).into_iter().flatten() {
            let _ = c.tx.send(ToSocket::Event(text.clone()));
        }
    }

    /// To every open event socket, whoever's.
    pub fn emit_all(&self, ev: &Value) {
        let text = ev.to_string();
        for c in self.conns.values().flatten() {
            let _ = c.tx.send(ToSocket::Event(text.clone()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A data file as 1.9.8 wrote it (when these values were strings), with every status, direction
    /// and platform.
    const WRITTEN_BY_1_9_8: &str = r#"{"name":"Alice A.","avatar":1766307600123,"contacts":["bob","carol"],"history":[{"id":"call-0","peer":"bob","direction":"out","video":true,"started":"2026-12-21T09:00:00Z","answered":null,"ended":null,"status":"ringing"},{"id":"call-1","peer":"bob","direction":"in","video":false,"started":"2026-12-21T09:00:00Z","answered":"2026-12-21T09:00:05.25Z","ended":"2026-12-21T09:10:00.123456789Z","status":"active"},{"id":"call-2","peer":"bob","direction":"out","video":false,"started":"2026-12-21T09:00:00Z","answered":null,"ended":"2026-12-21T09:10:00.123456789Z","status":"missed"},{"id":"call-3","peer":"bob","direction":"in","video":true,"started":"2026-12-21T09:00:00Z","answered":"2026-12-21T09:00:05.25Z","ended":"2026-12-21T09:10:00.123456789Z","status":"completed","with":["carol","dave"]},{"id":"call-4","peer":"bob","direction":"out","video":false,"started":"2026-12-21T09:00:00Z","answered":null,"ended":"2026-12-21T09:10:00.123456789Z","status":"busy"},{"id":"call-5","peer":"bob","direction":"in","video":false,"started":"2026-12-21T09:00:00Z","answered":"2026-12-21T09:00:05.25Z","ended":"2026-12-21T09:10:00.123456789Z","status":"declined"},{"id":"call-6","peer":"bob","direction":"out","video":true,"started":"2026-12-21T09:00:00Z","answered":null,"ended":"2026-12-21T09:10:00.123456789Z","status":"cancelled"}],"push":[{"token":"token-0","platform":"android","session":"session-0","server":"","version":"","device":"","registered":1766307600000},{"token":"token-1","platform":"ios","session":"session-1","server":"https://calls.example","version":"1.9 (20)","device":"device-1","registered":1766307600001},{"token":"token-2","platform":"ios-sandbox","session":"session-2","server":"https://calls.example","version":"1.9 (20)","device":"device-2","registered":1766307600002}],"seen":1766307600999,"simple":false,"lang":"fa","voice":false}"#;

    fn read_and_write(file: &str) -> String {
        let d: UserData = serde_json::from_str(file).unwrap();
        String::from_utf8(to_json(&d)).unwrap()
    }

    #[test]
    fn nights_end_the_next_day_or_the_same_one() {
        let hours = |from, to| {
            (0..24)
                .filter(|h| Night { from, to }.covers(*h))
                .collect::<Vec<u8>>()
        };
        assert_eq!(hours(22, 7), [0, 1, 2, 3, 4, 5, 6, 22, 23]);
        assert_eq!(hours(9, 11), [9, 10]);
        assert_eq!(hours(0, 1), [0]);
        assert_eq!(hours(23, 0), [23]);
        assert!(hours(22, 22).is_empty());
    }

    /// Every value of each field reads, and writes back the same bytes.
    #[test]
    fn data_files_read_and_write_back_the_same() {
        assert_eq!(read_and_write(WRITTEN_BY_1_9_8), WRITTEN_BY_1_9_8);
        for chosen in [
            r#""night":{"from":20,"to":9}"#,
            r#""theme":"system","clock":"system","say":false,"flash":false"#,
            r#""theme":"light","clock":"12","say":true,"flash":true"#,
            r#""theme":"dark","clock":"24""#,
        ] {
            let file = WRITTEN_BY_1_9_8
                .replace(r#""voice":false}"#, &format!(r#""voice":false,{chosen}}}"#));
            assert_eq!(read_and_write(&file), file);
        }
        let statuses = [
            "ringing",
            "active",
            "missed",
            "completed",
            "busy",
            "declined",
            "cancelled",
        ];
        let history: Vec<String> = statuses
            .iter()
            .flat_map(|s| ["in", "out"].map(|d| (s, d)))
            .map(|(status, direction)| {
                format!(
                    r#"{{"id":"c","peer":"bob","direction":"{direction}","video":false,"started":"2026-12-21T09:00:00Z","answered":null,"ended":null,"status":"{status}"}}"#
                )
            })
            .collect();
        let push: Vec<String> = ["android", "ios", "ios-sandbox"]
            .iter()
            .map(|platform| {
                format!(
                    r#"{{"token":"t","platform":"{platform}","session":"s","server":"","version":"","device":"","registered":0}}"#
                )
            })
            .collect();
        for lang in ["", "system", "en", "fa"] {
            let file = format!(
                r#"{{"name":"","avatar":0,"contacts":[],"history":[{}],"push":[{}],"seen":0,"simple":false,"lang":"{lang}","voice":false}}"#,
                history.join(","),
                push.join(",")
            );
            assert_eq!(read_and_write(&file), file);
        }
    }

    /// A file with values no server wrote (by hand, say) is read all the same, not set aside: each
    /// such value as its fallback. So is one from the first server, without the later fields.
    #[test]
    fn unknown_values_dont_lose_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let calls = dir.path().join("var/calls");
        fs::create_dir_all(&calls).unwrap();
        let entry = |status: &str, direction: &str| json!({"id": status, "peer": "bob", "direction": direction, "video": true, "started": "2026-12-21T09:00:00Z", "status": status});
        let file = json!({
            "name": "Alice",
            "history": [entry("lost", "sideways"), entry("ringing", "in"), entry("active", "out")],
            "push": [{"token": "t1", "platform": "windows", "session": "s"}, {"token": "t2", "platform": "android", "session": "s"}],
            "lang": "de",
        });
        fs::write(calls.join("alice.json"), file.to_string()).unwrap();
        let mut st = State::new(dir.path());
        let d = st.user("alice");
        assert_eq!(d.name, "Alice");
        let h: Vec<(Status, Direction)> =
            d.history.iter().map(|e| (e.status, e.direction)).collect();
        assert_eq!(
            h,
            [
                (Status::Unknown, Direction::Unknown),
                (Status::Missed, Direction::In),
                (Status::Completed, Direction::Out)
            ],
            "a call ringing or going on when the server stopped is over"
        );
        let platforms: Vec<Platform> = d.push.iter().map(|p| p.platform).collect();
        assert_eq!(platforms, [Platform::Unknown, Platform::Android]);
        assert_eq!(d.lang, Lang::Unset);
        let left: Vec<_> = fs::read_dir(&calls).unwrap().collect();
        assert_eq!(left.len(), 1, "not set aside");
        let written: Value = serde_json::from_slice(&to_json(d)).unwrap();
        assert_eq!(
            (
                &written["history"][0]["status"],
                &written["history"][0]["direction"]
            ),
            (&json!("unknown"), &json!("unknown"))
        );
        assert_eq!(written["push"][0]["platform"], "unknown");
        assert_eq!(written["lang"], "");
    }
}
