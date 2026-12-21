//! The calls state: sessions (`data/var/call-sessions.json`), invites for accounts without a
//! password and sign-in links for accounts with one (`data/var/call-invites.json`), per-user name, contacts,
//! history and push tokens (`data/var/calls/<username>.json`) and picture
//! (`data/var/calls/avatars/<username>.jpg`), the back office's log of finished calls
//! (`data/var/call-log.json`), the server's name (`data/var/call-server.json`), ringing and active calls, and open event sockets.  Everything sits behind one lock; files are small and rewritten whole, by one thread without the lock ([`write_changes`]).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant};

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
    pub direction: String,
    pub video: bool,
    #[serde(with = "time::serde::rfc3339")]
    pub started: OffsetDateTime,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub answered: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ended: Option<OffsetDateTime>,
    pub status: String,
    /// A group call: the others who were in it besides `peer`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub with: Vec<String>,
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
    pub platform: String,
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

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UserData {
    /// The name shown to others, set by the user; empty shows the username.
    pub name: String,
    /// The picture's version (its upload time in ms, so a URL never names two pictures); 0 if none.
    pub avatar: u64,
    pub contacts: Vec<String>,
    pub history: Vec<Entry>,
    pub push: Vec<PushToken>,
    /// When the user was last online (their last event socket closed), in ms since the epoch; 0 if never.
    pub seen: u64,
    /// Simple mode: the home screen is big photos of the contacts, one tap a video call.
    pub simple: bool,
    /// The app's language ("system", "en" or "fa"); empty until chosen in the app or the back
    /// office, and then each device keeps its own.
    pub lang: String,
    /// In simple mode, a tap on a photo starts a voice call instead of a video call.
    pub voice: bool,
}

impl UserData {
    /// What `GET me`, the `settings` event and the back office show of the settings.
    pub fn settings(&self) -> Value {
        json!({"simple": self.simple, "lang": self.lang, "voice": self.voice})
    }
}

pub struct Call {
    pub group: String,
    pub caller: String,
    pub callee: String,
    pub video: bool,
    pub started: OffsetDateTime,
    pub answered: Option<OffsetDateTime>,
    /// The passes to its group, with whose they are.
    pub tokens: Vec<(String, String)>,
    /// People added during the call (a group call once there is one).
    pub added: Vec<Added>,
    /// The caller or callee, once they left a group call.
    pub left: Vec<String>,
    /// How each person's connection went, by username, in the order they first showed up.
    pub quality: Vec<(String, Quality)>,
    /// How the callee's phone rings, as it said (`POST calls/<id>/ringer`): the one most likely heard.
    pub ringer: Option<Value>,
    /// The caller asked the callee's phones to ring louder (once a call: each ask rings them all again).
    pub louder: bool,
}

/// One person's connection during an answered call, from samples of what the server receives
/// from them (`up`) and sends them (`down`), as summarised for the back office.
#[derive(Default)]
pub struct Quality {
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
    pub fn json(&self, user: &str) -> Value {
        let round = |x: f64, k: f64| (x * k).round() / k;
        let avg = |(sum, n): (f64, f64)| (n > 0.0).then(|| round(sum / n, 10.0));
        json!({
            "username": user, "codecs": self.codecs,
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
    /// "ringing", "joined", "declined", "missed" or "left".
    pub state: String,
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
        for a in self.added.iter().filter(|a| a.state == "joined") {
            if !v.contains(&a.user) {
                v.push(a.user.clone());
            }
        }
        v
    }

    pub fn ringing_added(&self) -> impl Iterator<Item = &Added> {
        self.added.iter().filter(|a| a.state == "ringing")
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

/// An open event socket; `None` asks it to close.
pub struct Conn {
    pub id: u64,
    pub session: String,
    pub tx: UnboundedSender<Option<String>>,
}

pub struct State {
    dir: PathBuf,
    pub sessions: HashMap<String, Session>,
    /// By username.
    pub invites: HashMap<String, Invite>,
    users: HashMap<String, UserData>,
    pub calls: HashMap<String, Call>,
    /// Finished calls for the back office, newest first.
    pub log: Vec<Value>,
    /// The server's name, set in the back office; empty until then.
    pub server_name: String,
    pub conns: HashMap<String, Vec<Conn>>,
    pub ring_timeout: Duration,
    pub grace: Duration,
    /// The calls each account may start at once (see `new_call`), and when that was counted.
    pub call_credit: HashMap<String, (f64, Instant)>,
    changes: Changes,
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
fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    let why = match std::fs::read(path) {
        Ok(data) => match serde_json::from_slice(&data) {
            Ok(v) => return v,
            // Not the error's text: it can quote the file, and so someone's name.
            Err(e) => format!("line {} column {}", e.line(), e.column()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return T::default(),
        Err(e) => e.to_string(),
    };
    let suffix = format!(".unreadable-{}", OffsetDateTime::now_utc().unix_timestamp());
    let mut aside = path.as_os_str().to_owned();
    aside.push(&suffix);
    // The directory, not the file: its name can be a username.
    let dir = path.parent().unwrap_or(path).display();
    match std::fs::rename(path, &aside) {
        Ok(()) => log::warn!("{dir}: a file can't be read ({why}); kept as <name>{suffix}"),
        Err(e) => log::warn!("{dir}: a file can't be read ({why}), nor set aside: {e}"),
    }
    T::default()
}

/// Write to a temporary file and rename, so a crash never leaves half a file. Only the server's
/// user may read it (sessions, invite codes, push tokens), as galene-config's own files.
pub fn write_file(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    // A name of its own: two uploads of one picture are written at the same time.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", NEXT.fetch_add(1, Ordering::Relaxed)));
    let _ = std::fs::remove_file(&tmp); // the mode applies only to a new file (one a crash left)
    let r = path
        .parent()
        .map_or(Ok(()), |d| {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(d)
        })
        .and_then(|()| {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)?;
            f.write_all(data)?;
            // On disk before it takes the name: a power cut must not leave the name on an empty file.
            f.sync_all()
        })
        .and_then(|()| std::fs::rename(&tmp, path));
    if let Err(e) = &r {
        let _ = std::fs::remove_file(&tmp);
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

/// Counts a change and wakes the writer thread (started the first time), unless it is already due
/// to run. Called with the state's lock held.
fn wake_writer() {
    CHANGED.fetch_add(1, Ordering::Relaxed);
    static WAKE: OnceLock<mpsc::SyncSender<()>> = OnceLock::new();
    let wake = WAKE.get_or_init(|| {
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            for () in rx {
                write_changes();
            }
        });
        tx
    });
    let _ = wake.try_send(());
}

/// Held while the changes are written: one run at a time (the writer thread's, or a flush), so a
/// file's last write is its latest state.
pub(super) static WRITING: Mutex<()> = Mutex::new(());

/// Writes the files changed since the last time, without the lock: on an SD card each takes tens
/// of ms, and every request needs the lock.
pub fn write_changes() {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let (files, upto) = {
        let mut st = super::lock();
        (st.take_changes(), CHANGED.load(Ordering::Relaxed))
    };
    for (path, data) in files {
        let _ = match data {
            Some(data) => write_file(&path, &data),
            None => std::fs::remove_file(&path),
        };
    }
    let mut written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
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
    let written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    drop(ON_DISK.wait_while(written, |w| *w < want));
}

fn secs(var: &str, default: u64) -> Duration {
    Duration::from_secs(
        std::env::var(var)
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
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if e.file_name().to_str().is_some_and(leftover)
                && e.file_type().is_ok_and(|t| t.is_file())
                && std::fs::remove_file(e.path()).is_ok()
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
        let c = std::mem::take(&mut self.changes);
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
            Some((self.user_file(&name), data))
        }));
        files
    }

    fn user_file(&self, name: &str) -> PathBuf {
        self.dir
            .join("var")
            .join("calls")
            .join(format!("{name}.json"))
    }

    pub fn avatar_file(&self, name: &str) -> PathBuf {
        self.dir
            .join("var")
            .join("calls")
            .join("avatars")
            .join(format!("{name}.jpg"))
    }

    /// What others see of a user: their name and picture version.
    pub fn profile(&mut self, name: &str) -> (String, u64) {
        let d = self.user(name);
        (d.name.clone(), d.avatar)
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
        if !self.users.contains_key(name) {
            let mut d: UserData = read_json(&self.user_file(name));
            for e in &mut d.history {
                match e.status.as_str() {
                    "ringing" => e.status = "missed".into(),
                    "active" => e.status = "completed".into(),
                    _ => {}
                }
            }
            self.users.insert(name.to_owned(), d);
        }
        self.users.get_mut(name).expect("inserted above")
    }

    /// Forgets a deleted account: its data and picture. Its data stays in memory, empty, so
    /// nothing reads back the file before the writer removes it.
    pub fn forget(&mut self, name: &str) {
        self.users.insert(name.to_owned(), UserData::default());
        self.changes.users.insert(name.to_owned(), false);
        wake_writer();
        let _ = std::fs::remove_file(self.avatar_file(name));
    }

    pub fn save_user(&mut self, name: &str) {
        self.user(name); // in memory, where the writer takes it from
        self.changes.users.insert(name.to_owned(), true);
        wake_writer();
    }

    /// Usernames with data, in a file or so far only in memory (for push token moves).
    pub fn known_users(&self) -> Vec<String> {
        let mut names: HashSet<String> = self.users.keys().cloned().collect();
        let dir = self.dir.join("var").join("calls");
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            if let Some(u) = e.file_name().to_str().and_then(|n| n.strip_suffix(".json")) {
                names.insert(u.to_owned());
            }
        }
        names.into_iter().collect()
    }

    pub fn add_history(&mut self, name: &str, e: Entry) {
        let h = &mut self.user(name).history;
        h.insert(0, e);
        h.truncate(MAX_HISTORY);
        self.save_user(name);
    }

    // shortcut: the writer rewrites up to 1000 calls (~0.7 MB, serialised under the lock) after calls end, fine at a few calls an hour; append to a file if that grows.
    pub fn log_call(&mut self, call: Value) {
        self.log.insert(0, call);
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
                let _ = c.tx.send(None);
            }
        }
        self.save_sessions();
    }

    pub fn emit(&self, user: &str, ev: &Value) {
        let text = ev.to_string();
        for c in self.conns.get(user).into_iter().flatten() {
            let _ = c.tx.send(Some(text.clone()));
        }
    }

    /// To every open event socket, whoever's.
    pub fn emit_all(&self, ev: &Value) {
        let text = ev.to_string();
        for c in self.conns.values().flatten() {
            let _ = c.tx.send(Some(text.clone()));
        }
    }
}
