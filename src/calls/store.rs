//! The calls state: sessions (`data/var/call-sessions.json`), invites for accounts without a
//! password (`data/var/call-invites.json`), per-user name, contacts,
//! history and push tokens (`data/var/calls/<username>.json`) and picture
//! (`data/var/calls/avatars/<username>.jpg`), ringing and active calls, and open
//! event sockets.  Everything sits behind one lock; files are small and rewritten whole.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::OffsetDateTime;
use tokio::sync::mpsc::UnboundedSender;

const MAX_HISTORY: usize = 200;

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
    /// The base URL the device registered through: the `server` of its incoming pushes.
    #[serde(default)]
    pub server: String,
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
}

pub struct Call {
    pub group: String,
    pub caller: String,
    pub callee: String,
    pub video: bool,
    pub answered: Option<OffsetDateTime>,
    pub tokens: Vec<String>,
    /// People added during the call (a group call once there is one).
    pub added: Vec<Added>,
    /// The caller or callee, once they left a group call.
    pub left: Vec<String>,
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

    /// Ringing or in the call (busy for any other).
    pub fn involves(&self, user: &str) -> bool {
        let original = (self.caller == user || self.callee == user) && !self.left.iter().any(|u| u == user);
        original || self.added.iter().any(|a| a.user == user && (a.state == "ringing" || a.state == "joined"))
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
    pub conns: HashMap<String, Vec<Conn>>,
    pub ring_timeout: Duration,
    pub grace: Duration,
}

fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    match std::fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|e| {
            log::info!("{}: {e}", path.display());
            T::default()
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => T::default(),
        Err(e) => {
            log::info!("{}: {e}", path.display());
            T::default()
        }
    }
}

/// Write to a temporary file and rename, so a crash never leaves half a file.
pub fn write_file(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let r = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&tmp, data))
        .and_then(|()| std::fs::rename(&tmp, path));
    if let Err(e) = &r {
        log::info!("Write {}: {e}", path.display());
    }
    r
}

fn write_json(path: &Path, v: &impl Serialize) {
    let _ = write_file(path, &serde_json::to_vec(v).unwrap_or_default());
}

fn secs(var: &str, default: u64) -> Duration {
    Duration::from_secs(std::env::var(var).ok().and_then(|v| v.parse().ok()).unwrap_or(default))
}

impl State {
    pub fn new(dir: &Path) -> State {
        let mut sessions: HashMap<String, Session> = read_json(&dir.join("var").join("call-sessions.json"));
        let now = OffsetDateTime::now_utc();
        sessions.retain(|_, s| s.expires > now);
        let mut invites: HashMap<String, Invite> = read_json(&dir.join("var").join("call-invites.json"));
        invites.retain(|_, i| i.expires > now);
        State {
            dir: dir.to_owned(),
            sessions,
            invites,
            users: HashMap::new(),
            calls: HashMap::new(),
            conns: HashMap::new(),
            ring_timeout: secs("TWOGETHER_RING_TIMEOUT_SECS", 45),
            grace: secs("TWOGETHER_CALL_GRACE_SECS", 30),
        }
    }

    fn user_file(&self, name: &str) -> PathBuf {
        self.dir.join("var").join("calls").join(format!("{name}.json"))
    }

    pub fn avatar_file(&self, name: &str) -> PathBuf {
        self.dir.join("var").join("calls").join("avatars").join(format!("{name}.jpg"))
    }

    /// What others see of a user: their name and picture version.
    pub fn profile(&mut self, name: &str) -> (String, u64) {
        let d = self.user(name);
        (d.name.clone(), d.avatar)
    }

    pub fn save_invites(&self) {
        write_json(&self.dir.join("var").join("call-invites.json"), &self.invites);
    }

    pub fn save_sessions(&self) {
        write_json(&self.dir.join("var").join("call-sessions.json"), &self.sessions);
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

    /// Forgets a deleted account: its data and picture.
    pub fn forget(&mut self, name: &str) {
        self.users.remove(name);
        let _ = std::fs::remove_file(self.user_file(name));
        let _ = std::fs::remove_file(self.avatar_file(name));
    }

    pub fn save_user(&mut self, name: &str) {
        let file = self.user_file(name);
        write_json(&file, self.user(name));
    }

    /// Usernames with a data file (for push token moves).
    pub fn known_users(&self) -> Vec<String> {
        let dir = self.dir.join("var").join("calls");
        let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
        rd.filter_map(|e| e.ok()?.file_name().to_str()?.strip_suffix(".json").map(str::to_owned)).collect()
    }

    pub fn add_history(&mut self, name: &str, e: Entry) {
        let h = &mut self.user(name).history;
        h.insert(0, e);
        h.truncate(MAX_HISTORY);
        self.save_user(name);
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
        let gone: Vec<(String, String)> =
            self.sessions.iter().filter(|(h, s)| pred(h, s)).map(|(h, s)| (h.clone(), s.username.clone())).collect();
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
            for c in self.conns.get(user).into_iter().flatten().filter(|c| c.session == *h) {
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
}
