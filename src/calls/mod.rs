//! One-to-one calls (a twogether extension, see docs/calls-api.md).  Accounts are the users
//! of the calls group; a call is the auto-subgroup `<group>/<id>`, which the two
//! participants join with per-call stateful tokens through Galène's protocol.

mod admin;
mod apns;
mod backup;
mod push;
mod store;
#[cfg(test)]
mod tests;

pub use admin::first_run;

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::net::IpAddr;
use std::num::NonZero;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc as std_mpsc;
use std::time::{Duration, Instant, SystemTime};
use std::{fmt, io, thread};

use axum::Router;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{FromRequest, Path as UrlPath, Query, Request};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use galene_config::token::Stateful;
use galene_config::{Error as ConfError, Password, Tagged, UserDescription, UserRef};
use parking_lot::{Mutex, MutexGuard, RwLock};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use time::OffsetDateTime;
use tokio::sync::Semaphore;
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::task;
use tokio::time as tokio_time; // `time` is the time crate

use galene::web::{self, Origins, Sender};
use galene::{config, group};
use store::{
    Added, AddedState, Call, Clock, Conn, Credit, Direction, Entry, Lang, Night, Pass, Platform,
    Profile, PushToken, Ringer, Session, State, Status, Theme, ToSocket,
};

const SESSION_DAYS: i64 = 180;
const TOKEN_HOURS: i64 = 12;

// ---------- settings and state ----------

/// `data/calls.json`, read again whenever it changes.
#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub group: String,
    pub registration: bool,
    pub fcm: Option<String>,
    pub apns: Option<apns::Settings>,
    pub backups: backup::Settings,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            group: "calls".into(),
            registration: false,
            fcm: None,
            apns: None,
            backups: backup::Settings::default(),
        }
    }
}

static DATA_DIR: RwLock<PathBuf> = RwLock::new(PathBuf::new());
static GROUPS_DIR: RwLock<PathBuf> = RwLock::new(PathBuf::new());
static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::new(&data_dir())));

fn data_dir() -> PathBuf {
    DATA_DIR.read().clone()
}

fn lock() -> MutexGuard<'static, State> {
    STATE.lock()
}

/// The group whose subgroups are the calls (calls-rooms/<id>): it has no users, so only a call's
/// own tokens let anyone in. Subgroups of the accounts group would take its users, and with them
/// every account's password.
pub fn rooms_group() -> String {
    format!("{}-rooms", settings().group)
}

/// A call's group: a subgroup of the rooms group.
pub fn is_call_group(name: &str) -> bool {
    name.strip_prefix(&rooms_group())
        .is_some_and(|rest| rest.starts_with('/'))
}

pub fn settings() -> Settings {
    // Asked for on every request: the file is read again only when it changed.
    // shortcut: a change in the same clock tick that keeps the length isn't seen until the next one; hash the file if settings are ever written by a program.
    type Stamp = Option<(SystemTime, u64)>;
    static LAST: Mutex<Option<(PathBuf, Stamp, Settings)>> = Mutex::new(None);
    let path = data_dir().join("calls.json");
    let stamp = fs::metadata(&path)
        .ok()
        .and_then(|m| Some((m.modified().ok()?, m.len())));
    let mut last = LAST.lock();
    if let Some((p, s, v)) = &*last
        && *p == path
        && *s == stamp
    {
        return v.clone();
    }
    let v = match fs::read(&path) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|e| {
            log::info!("{}: {e}", path.display());
            Settings::default()
        }),
        Err(e) => {
            if e.kind() != io::ErrorKind::NotFound {
                log::info!("{}: {e}", path.display());
            }
            Settings::default()
        }
    };
    *last = Some((path, stamp, v.clone()));
    v
}

/// Sets the directories and creates the calls groups if they don't exist: the accounts group, and
/// the rooms group whose subgroups are the calls.  Called by main after config::init (and again by
/// tests, which starts from a clean state).
pub fn init(data_dir: &Path, groups_dir: &Path) {
    data_dir.clone_into(&mut DATA_DIR.write());
    groups_dir.clone_into(&mut GROUPS_DIR.write());
    store::write_changes(); // a test's restart: what the state before changed, on disk first
    *lock() = State::new(data_dir);
    store::start_writer();
    push::init();
    apns::start();
    backup::start(groups_dir);
    let group = settings().group;
    let rooms = rooms_group();
    if !group::valid_group_name(&group) {
        return log::info!("Calls: bad group name {group:?}");
    }
    // Calls don't outlive the server, so neither do their tokens, which would let someone in for
    // up to 12 hours. Also those of calls in the accounts group's subgroups, before the rooms.
    if let Ok(Tagged { value: all, .. }) = config::tokens().all() {
        let old = format!("{group}/");
        for t in all
            .iter()
            .filter(|t| is_call_group(&t.group) || t.group.starts_with(&old))
        {
            revoke_token(&t.token);
        }
    }
    match config::store().description(&group) {
        // Calls used to be its subgroups, which took its users: no subgroups any more.
        Ok(d) if d.auto_subgroups => {
            let off = config::store().sanitised_description(&group).and_then(
                |Tagged {
                     value: mut d, etag, ..
                 }| {
                    d.auto_subgroups = false;
                    config::store().update_description(&group, &etag, &d)
                },
            );
            match off {
                Ok(()) => log::info!("Calls: group {group}: subgroups off (calls are in {rooms})"),
                Err(e) => log::info!("Calls: group {group} must not have \"auto-subgroups\": {e}"),
            }
        }
        Ok(_) => {}
        Err(_) => create_group(groups_dir, &group, "{\"users\": {}}\n"),
    }
    // Before Galène reads it: see limit_clients.
    let file = groups_dir.join(format!("{rooms}.json"));
    limit_clients(&file);
    match config::store().description(&rooms) {
        Ok(d)
            if !d.auto_subgroups
                || d.users.as_ref().is_some_and(|u| !u.is_empty())
                || d.wildcard_user.is_some()
                || d.auth_keys.is_some() =>
        {
            log::info!(
                "Calls: group {rooms} must have \"auto-subgroups\": true and no users or keys"
            )
        }
        Ok(_) => {}
        Err(_) => {
            create_group(groups_dir, &rooms, "{\"auto-subgroups\": true}\n");
            limit_clients(&file);
        }
    }
}

/// Galène connections a person may have open in calls, all their calls together: a call's pass
/// would otherwise open any number, each with its own ports. The rooms group's
/// "max-clients-per-user", which its calls share.
const CLIENTS_PER_PERSON: u32 = 4;

/// Whether the galene in use reads "max-clients-per-user": a field it knows comes back when a
/// description is written out. galene-config 0.2.1 doesn't, and refuses a group file that has it
/// (it reads them strictly: any field it doesn't know), so no call would open.
fn clients_per_person_known() -> bool {
    serde_json::from_value::<galene_config::Description>(json!({"max-clients-per-user": 1}))
        .ok()
        .and_then(|d| serde_json::to_value(d).ok())
        .is_some_and(|d| d.get("max-clients-per-user").is_some())
}

/// Gives the rooms group's file (`file`) "max-clients-per-user" if it has none (older servers made
/// it without), or takes it out for a galene that doesn't read it (one rolled back, say). As JSON,
/// so whatever else the file says stays.
fn limit_clients(file: &Path) {
    let desc = fs::read(file)
        .ok()
        .and_then(|d| serde_json::from_slice(&d).ok());
    let Some(Value::Object(mut desc)) = desc else {
        return;
    };
    let known = clients_per_person_known();
    match (known, desc.contains_key("max-clients-per-user")) {
        (true, false) => desc.insert("max-clients-per-user".into(), json!(CLIENTS_PER_PERSON)),
        (false, true) => desc.remove("max-clients-per-user"),
        _ => return,
    };
    let mut data = serde_json::to_vec_pretty(&desc).unwrap_or_default();
    data.push(b'\n');
    if store::write_file(file, &data).is_ok() {
        let what = if known {
            "added"
        } else {
            "removed (this galene can't read it)"
        };
        log::info!("Calls: {}: \"max-clients-per-user\" {what}", file.display());
    }
}

/// Waits until every change is on disk, for at most `within` (a disk that hangs): main calls it
/// once the server has stopped, so a restart loses nothing.
pub fn flush(within: Duration) -> bool {
    let (tx, rx) = std_mpsc::channel();
    thread::spawn(move || {
        store::write_changes();
        let _ = tx.send(());
    });
    rx.recv_timeout(within).is_ok()
}

fn create_group(groups_dir: &Path, group: &str, json: &str) {
    let file = groups_dir.join(format!("{group}.json"));
    let r = file
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| fs::write(&file, json));
    match r {
        Ok(()) => log::info!("Calls: created {}", file.display()),
        Err(e) => log::info!("Calls: create {}: {e}", file.display()),
    }
}

/// A user entry of the calls group.
fn account(group: &str, user: &str) -> Option<UserDescription> {
    config::store()
        .description(group)
        .ok()?
        .users
        .as_ref()?
        .get(user)
        .cloned()
}

/// The accounts are managed in the group's file (no `writableGroups`).
fn accounts_fixed() -> ApiError {
    err(
        StatusCode::FORBIDDEN,
        "accounts can't be changed on this server",
    )
}

/// Changes the accounts (the calls group's file) on another thread, one change at a time, through
/// a store of its own: Galène's holds its lock while it flushes the file to disk (tens of ms on an
/// SD card), and every request, and every join, reads accounts through it.
async fn change_accounts<T: Send + 'static>(
    change: impl FnOnce(&galene_config::GroupStore) -> Result<T, ConfError> + Send + 'static,
) -> Result<Result<T, ConfError>, ApiError> {
    if !config::writable_groups() {
        return Err(accounts_fixed());
    }
    static ONE: Mutex<()> = Mutex::new(());
    let (groups, data) = (GROUPS_DIR.read().clone(), data_dir());
    let file = groups.join(format!("{}.json", settings().group));
    blocking(move || {
        let _one = ONE.lock();
        let mtime = |f: &Path| fs::metadata(f).and_then(|m| m.modified());
        let before = mtime(&file);
        let r = change(&galene_config::GroupStore::new(groups, data));
        // Galène's store sees a change by the file's size and time: a new password keeps the size,
        // and a coarse clock can give two writes the same time.
        if let (Ok(_), Ok(before), Ok(after)) = (&r, before, mtime(&file))
            && after <= before
        {
            let later = before + Duration::from_millis(1);
            let _ = File::open(&file).and_then(|f| f.set_modified(later));
        }
        r
    })
    .await
}

fn fingerprint(pw: &Password) -> String {
    hex(&Sha256::digest(serde_json::to_vec(pw).unwrap_or_default()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

fn random(n: usize) -> String {
    let bytes: Vec<u8> = (0..n).map(|_| rand::random::<u8>()).collect();
    URL_SAFE_NO_PAD.encode(bytes)
}

/// 1–64 characters, no slash or backslash, not starting with a dot, no control
/// characters: names Galène accepts as usernames and that are safe as file names.
pub fn valid_username(u: &str) -> bool {
    (1..=64).contains(&u.chars().count())
        && !u.starts_with('.')
        && !u.chars().any(|c| c == '/' || c == '\\' || c.is_control())
}

/// Characters that could make a name display as something else: bidirectional overrides and
/// isolates, and invisible ones.
fn deceptive(c: char) -> bool {
    matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

/// A new account's username: as valid_username, and nothing that would make it look like
/// someone else's (usernames are shown as who people really are). Existing accounts keep theirs.
pub fn new_username(u: &str) -> bool {
    valid_username(u) && u.trim() == u && !u.chars().any(deceptive)
}

/// A name as entered: trimmed, at most 64 characters, no control characters and none that could
/// make it display as something else. The zero-width non-joiner stays: Persian spelling needs it
/// (and [`name_key`] ignores it, so it can't make a look-alike).
fn clean_name(n: &str) -> Option<String> {
    let n = n.trim();
    let bad = |c: char| c.is_control() || (deceptive(c) && c != '\u{200c}');
    (n.chars().count() <= 64 && !n.chars().any(bad)).then(|| n.to_owned())
}

/// How names are compared for look-alikes: without case, spaces, and the characters that show as
/// nothing (Unicode's default-ignorable ones, and the blank Braille pattern).
fn name_key(n: &str) -> String {
    let unseen = |c: char| {
        c.is_whitespace()
            || c.is_control()
            || deceptive(c)
            || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
                | '\u{180b}'..='\u{180f}' | '\u{2060}'..='\u{206f}' | '\u{2800}' | '\u{3164}'
                | '\u{fe00}'..='\u{fe0f}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' | '\u{1bca0}'..='\u{1bca3}'
                | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
    };
    n.chars()
        .filter(|c| !unseen(*c))
        .flat_map(char::to_lowercase)
        .collect()
}

/// Whether `name` is how another account than `user` is shown, by its name or its username: nobody
/// passes for someone else. Names taken before this rule stay.
fn name_taken(st: &mut State, user: &str, name: &str) -> bool {
    let key = name_key(name);
    // shortcut: reads every account's name, fine for a family-sized server; index the keys if that grows.
    let users = config::store()
        .description(&settings().group)
        .ok()
        .and_then(|d| d.users.clone())
        .unwrap_or_default();
    !key.is_empty()
        && users
            .keys()
            .filter(|u| *u != user)
            .any(|u| name_key(u) == key || name_key(&st.user(u).name) == key)
}

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

// ---------- HTTP helpers ----------

#[derive(Debug)]
pub struct ApiError(StatusCode, String);

fn err(code: StatusCode, m: impl Into<String>) -> ApiError {
    ApiError(code, m.into())
}

fn internal(e: impl fmt::Display) -> ApiError {
    log::info!("Calls: {e}");
    err(StatusCode::INTERNAL_SERVER_ERROR, "internal server error")
}

fn reply(code: StatusCode, v: Value) -> Response {
    (code, [(header::CACHE_CONTROL, "no-store")], axum::Json(v)).into_response()
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        reply(self.0, json!({"error": self.1}))
    }
}

type ApiResult = Result<Response, ApiError>;

fn ok(v: Value) -> ApiResult {
    Ok(reply(StatusCode::OK, v))
}

fn no_content() -> ApiResult {
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn parse<T: DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body)
        .map_err(|e| err(StatusCode::BAD_REQUEST, format!("bad request: {e}")))
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    task::spawn_blocking(f).await.map_err(internal)
}

/// Runs `f` to its end in a task of its own, even if the request is dropped (its client gave up):
/// for the rest of a change that mustn't stop halfway.
async fn whole<T: Send + 'static>(
    f: impl Future<Output = T> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(f).await.map_err(internal)
}

/// An authenticated request: the user and the SHA-256 (hex) of their session token.
pub struct Auth {
    pub user: String,
    pub session: String,
}

fn unauthorised() -> ApiError {
    err(StatusCode::UNAUTHORIZED, "not authorised")
}

/// The user and (hashed) session of a session token.  Expired sessions, and sessions of
/// deleted accounts or changed passwords, are removed.
fn session_auth(token: &str) -> Result<Auth, ApiError> {
    let group = settings().group;
    let hash = hex(&Sha256::digest(token.as_bytes()));
    let mut st = lock();
    let s = st.sessions.get(&hash).cloned().ok_or_else(unauthorised)?;
    let valid = s.expires > now()
        && account(&group, &s.username).is_some_and(|u| fingerprint(&u.password) == s.password);
    if !valid {
        st.revoke(|h, _| h == hash);
        return Err(unauthorised());
    }
    Ok(Auth {
        user: s.username,
        session: hash,
    })
}

fn auth(headers: &HeaderMap) -> Result<Auth, ApiError> {
    session_auth(&web::bearer(headers))
}

/// The most sessions an account keeps (its phones and browsers): each login makes one.
const MAX_SESSIONS: usize = 32;

fn new_session(user: &str, pw: &Password) -> String {
    let token = random(32);
    let mut st = lock();
    let t = now();
    st.sessions.retain(|_, s| s.expires > t);
    let s = Session {
        username: user.into(),
        expires: t + time::Duration::days(SESSION_DAYS),
        password: fingerprint(pw),
    };
    st.sessions
        .insert(hex(&Sha256::digest(token.as_bytes())), s);
    // The oldest go, with their push tokens and event sockets: a loop of logins would otherwise
    // pile them up, in memory and in the file, for 180 days.
    let mut mine: Vec<(OffsetDateTime, String)> = st
        .sessions
        .iter()
        .filter(|(_, s)| s.username == user)
        .map(|(h, s)| (s.expires, h.clone()))
        .collect();
    mine.sort();
    let extra = mine.len().saturating_sub(MAX_SESSIONS);
    let old: Vec<String> = mine.into_iter().take(extra).map(|(_, h)| h).collect();
    st.revoke(|h, _| old.iter().any(|o| o == h));
    st.save_sessions();
    token
}

fn check_password(pw: &str) -> Result<(), ApiError> {
    if pw.chars().count() < 8 {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "the password must have at least 8 characters",
        ));
    }
    // bcrypt's limit
    if pw.len() > 72 {
        return Err(err(StatusCode::BAD_REQUEST, "the password is too long"));
    }
    Ok(())
}

async fn hash_password(pw: String) -> Result<Password, ApiError> {
    blocking(move || Password::bcrypt(&pw, 8))
        .await?
        .map_err(internal)
}

// ---------- routes ----------

pub fn router() -> Router {
    Router::new()
        .route("/config", get(get_config))
        .route("/register", post(register))
        .route("/login", post(login))
        .route("/logout", post(logout))
        .route("/me", get(me))
        .route("/name", put(set_name))
        .route("/settings", put(set_settings))
        .route("/timezone", put(set_timezone))
        .route("/admin/accounts", get(admin::accounts).post(admin::create))
        .route("/admin/accounts/{username}", delete(admin::delete_account))
        .route("/admin/invites/{username}", post(admin::invite))
        .route("/admin/sign-ins/{username}", post(admin::sign_in_link))
        .route("/admin/passwords/{username}", put(admin::set_password))
        .route("/admin/names/{username}", put(admin::set_name))
        .route("/admin/roles/{username}", put(admin::set_role))
        .route("/admin/settings/{username}", put(admin::set_settings))
        .route(
            "/admin/avatars/{username}",
            put(admin::set_avatar).delete(admin::del_avatar),
        )
        .route(
            "/admin/contacts/{username}/{contact}",
            put(admin::add_contact).delete(admin::del_contact),
        )
        .route("/admin/calls", get(admin::calls))
        .route("/admin/server", get(admin::server).put(admin::set_server))
        .route("/admin/history", get(admin::past_calls))
        .route("/claim", post(claim))
        .route("/sign-in", post(sign_in))
        .route("/avatar", put(set_avatar).delete(del_avatar))
        .route("/avatars/{username}", get(get_avatar))
        .route("/password", post(change_password))
        .route("/contacts", get(contacts))
        .route("/contacts/{username}", put(add_contact).delete(del_contact))
        .route("/calls", post(new_call).get(history))
        .route("/calls/{id}/{action}", post(call_action))
        .route("/push", post(add_push))
        .route("/push/{token}", delete(del_push))
        .route("/events", get(events))
}

async fn get_config() -> ApiResult {
    let registration = settings().registration && config::writable_groups();
    let (push, firebase) =
        blocking(|| (push::configured() || apns::configured(), push::app_ids())).await?;
    let mut config = json!({"registration": registration, "push": push});
    if let Some(ids) = firebase {
        config["firebase"] = ids;
    }
    ok(config)
}

#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

async fn register(body: Bytes) -> ApiResult {
    let c: Credentials = parse(&body)?;
    let group = settings().group;
    if !settings().registration || !config::writable_groups() {
        return Err(err(StatusCode::FORBIDDEN, "registration is closed"));
    }
    if !new_username(&c.username) {
        return Err(err(StatusCode::BAD_REQUEST, "invalid username"));
    }
    check_password(&c.password)?;
    // Until they choose a name, the username is what others see.
    if name_taken(&mut lock(), &c.username, &c.username) {
        return Err(err(StatusCode::CONFLICT, "this username is taken"));
    }
    let pw = hash_password(c.password).await?;
    let (g, u, p) = (group.clone(), c.username.clone(), pw.clone());
    // As the admin API does: create the user, then set its password.
    change_accounts(move |store| {
        store.set_user(&g, UserRef::Named(&u), "", &UserDescription::default())?;
        store.set_password(&g, UserRef::Named(&u), p)
    })
    .await?
    .map_err(|e| match e {
        ConfError::TagMismatch => err(StatusCode::CONFLICT, "this username is taken"),
        e => internal(e),
    })?;
    log::info!("Calls: an account registered");
    let session = new_session(&c.username, &pw);
    Ok(reply(
        StatusCode::CREATED,
        json!({"session": session, "username": c.username}),
    ))
}

/// How long a failed password check takes from its start, whatever failed: bcrypt (cost 8) runs
/// only for an account with a password, ~13 ms on a laptop and, by estimate, 50–60 ms on a
/// Raspberry Pi 4; 300 ms leaves room for five times that on a Pi busy with other work.
const FAILED_CHECK: Duration = Duration::from_millis(300);

/// Password checks running at once: half the cores. Those beyond wait their turn, so that a flood
/// of them leaves cores to calls, and to answers: an account's failures, which bcrypt runs for,
/// come no later than a made-up name's.
static CHECKS: LazyLock<Semaphore> = LazyLock::new(|| {
    let cores = thread::available_parallelism().map_or(1, NonZero::get);
    Semaphore::new((cores / 2).max(1))
});

/// Checks of one username at once (waiting for their turn or running): a right password isn't
/// limited, so one account's logins could otherwise take everyone's turns.
const CHECKS_PER_NAME: usize = 2;

/// A check of a username in flight (see CHECKS_PER_NAME), till it is dropped.
struct InFlight(String);

static IN_FLIGHT: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());

impl InFlight {
    fn take(name: &str) -> Option<InFlight> {
        let mut all = IN_FLIGHT.lock();
        let n = all.entry(name.to_owned()).or_default();
        (*n < CHECKS_PER_NAME).then(|| {
            *n += 1;
            InFlight(name.to_owned())
        })
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        let mut all = IN_FLIGHT.lock();
        if let Some(n) = all.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                all.remove(&self.0);
            }
        }
    }
}

/// Runs `check`, a password check for `name` of a request that `arrived` then, in its turn: what
/// it found, or None (as a wrong password) if the name has too many in flight, or its turn hasn't
/// come in the first half of FAILED_CHECK, which leaves the rest for the check. One started is
/// waited for: a right password on a busy server gets in late rather than not at all. In a task
/// of its own, which keeps the turn until the check ends, even if the request is dropped.
async fn in_turn<T: Send + 'static>(
    arrived: tokio_time::Instant,
    name: &str,
    check: impl Future<Output = Option<T>> + Send + 'static,
) -> Option<T> {
    let mine = InFlight::take(name)?;
    let start_by = arrived + FAILED_CHECK / 2;
    let task = tokio::spawn(async move {
        let _mine = mine;
        let _turn = tokio_time::timeout_at(start_by, CHECKS.acquire())
            .await
            .ok()?;
        check.await
    });
    task.await.ok()?
}

/// Checks a password against the account, delaying failures as Galène does. After a few wrong
/// ones from the same sender, that sender's passwords for the account aren't checked for a while
/// (galene-config's throttle, shared with Galène's own password checks). Every failure gets the
/// same answer at the same time: a wrong password, an account that waits (even with the right
/// one), one without a password, a check whose turn didn't come (many at once), or a name that
/// isn't an account's. So nothing tells which names are accounts, and those that aren't aren't
/// counted.
async fn verify(
    group: &str,
    user: &str,
    password: String,
    who: Option<IpAddr>,
) -> Result<Password, ApiError> {
    use galene_config::throttle;
    let arrived = tokio_time::Instant::now();
    let entry = if valid_username(user) && throttle::wait(group, user, who).is_none() {
        account(group, user)
    } else {
        None
    };
    let (g, u) = (group.to_owned(), user.to_owned());
    let good = match entry {
        Some(a) => {
            let check = blocking(move || {
                // Refused unchecked (checks in flight took the last tries): as a wrong one.
                throttle::matches(&g, &u, &a.password, &password, who)
                    .unwrap_or(false)
                    .then_some(a.password)
            });
            in_turn(arrived, user, async { check.await.ok().flatten() }).await
        }
        None => None,
    };
    if good.is_none() {
        tokio_time::sleep_until(arrived + FAILED_CHECK).await;
    }
    good.ok_or_else(|| err(StatusCode::UNAUTHORIZED, "wrong username or password"))
}

async fn login(Sender(who): Sender, body: Bytes) -> ApiResult {
    let c: Credentials = parse(&body)?;
    let pw = verify(&settings().group, &c.username, c.password, who).await?;
    let session = new_session(&c.username, &pw);
    let Profile { name, avatar } = lock().profile(&c.username);
    ok(json!({"session": session, "username": c.username, "name": name, "avatar": avatar}))
}

async fn logout(headers: HeaderMap) -> ApiResult {
    let a = auth(&headers)?;
    lock().revoke(|h, _| h == a.session);
    no_content()
}

async fn me(headers: HeaderMap) -> ApiResult {
    let a = auth(&headers)?;
    let mut st = lock();
    let Profile { name, avatar } = st.profile(&a.user);
    let d = st.user(&a.user);
    let settings = d.settings();
    ok(
        json!({"username": a.user, "name": name, "avatar": avatar, "settings": settings, "server": st.server_name, "commit": crate::COMMIT}),
    )
}

#[derive(Deserialize)]
struct SettingsChange {
    simple: Option<bool>,
    lang: Option<Lang>,
    voice: Option<bool>,
    night: Option<Night>,
    theme: Option<Theme>,
    clock: Option<Clock>,
    say: Option<bool>,
    flash: Option<bool>,
}

/// Everything the app's settings offer, which the back office can set too; the user's devices get a
/// `settings` event.
async fn set_settings(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    change_settings(&a.user, &body)
}

fn change_settings(user: &str, body: &Bytes) -> ApiResult {
    let s: SettingsChange = parse(body)?;
    if s.lang == Some(Lang::Unset) {
        return Err(err(StatusCode::BAD_REQUEST, "unknown language"));
    }
    if s.theme == Some(Theme::Unset) {
        return Err(err(StatusCode::BAD_REQUEST, "unknown theme"));
    }
    if s.clock == Some(Clock::Unset) {
        return Err(err(StatusCode::BAD_REQUEST, "unknown clock"));
    }
    if s.night.is_some_and(|n| n.from > 23 || n.to > 23) {
        return Err(err(StatusCode::BAD_REQUEST, "no such hour"));
    }
    let mut st = lock();
    let d = st.user(user);
    if let Some(simple) = s.simple {
        d.simple = simple;
    }
    if let Some(lang) = s.lang {
        d.lang = lang;
    }
    if let Some(voice) = s.voice {
        d.voice = voice;
    }
    if let Some(theme) = s.theme {
        d.theme = theme;
    }
    if let Some(clock) = s.clock {
        d.clock = clock;
    }
    d.say = s.say.or(d.say);
    d.flash = s.flash.or(d.flash);
    let other_night = s.night.filter(|n| *n != d.night);
    if let Some(night) = other_night {
        d.night = night;
    }
    let ev = json!({"type": "settings", "settings": d.settings()});
    st.save_user(user);
    st.emit(user, &ev);
    if other_night.is_some() {
        tell_contacts(&mut st, user);
    }
    no_content()
}

/// Has the contacts who have them too, and see what time it is there, fetch their contacts again.
fn tell_contacts(st: &mut State, user: &str) {
    for c in st.user(user).contacts.clone() {
        if st.conns.contains_key(&c) && st.user(&c).contacts.iter().any(|u| u == user) {
            st.emit(&c, &json!({"type": "contacts"}));
        }
    }
}

#[derive(Deserialize)]
struct TimezoneChange {
    timezone: String,
}

/// The time zone the user's device is in, which it tells whenever it connects. Only people who have
/// each other as contacts see it, as the time it is there.
async fn set_timezone(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    let TimezoneChange { timezone } = parse(&body)?;
    // Such as "Asia/Tehran". The browser showing the time knows which zones there are.
    if timezone.is_empty()
        || timezone.len() > 64
        || !timezone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b))
    {
        return Err(err(StatusCode::BAD_REQUEST, "bad time zone"));
    }
    let mut st = lock();
    let d = st.user(&a.user);
    if d.timezone == timezone {
        return no_content();
    }
    d.timezone = timezone;
    st.save_user(&a.user);
    tell_contacts(&mut st, &a.user);
    no_content()
}

#[derive(Deserialize)]
struct NameChange {
    name: String,
}

/// Sets the name others see; empty goes back to the username.
async fn set_name(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    rename(&a.user, &body)
}

fn rename(user: &str, body: &Bytes) -> ApiResult {
    let n: NameChange = parse(body)?;
    let name = clean_name(&n.name).ok_or_else(|| {
        err(
            StatusCode::BAD_REQUEST,
            "the name can have at most 64 characters, without control characters",
        )
    })?;
    let mut st = lock();
    // Their own name as it is can be saved again, even one taken before the rule.
    if st.user(user).name != name && name_taken(&mut st, user, &name) {
        return Err(err(StatusCode::CONFLICT, "this name is taken"));
    }
    st.user(user).name = name;
    st.save_user(user);
    profile_changed(&mut st, user);
    no_content()
}

#[derive(Deserialize)]
struct Claim {
    username: String,
    code: String,
    password: String,
}

/// An invite's holder chooses the password of an account that has none, and is signed in.
async fn claim(body: Bytes) -> ApiResult {
    let c: Claim = parse(&body)?;
    check_password(&c.password)?;
    let group = settings().group;
    let valid = |st: &State| {
        st.invites
            .get(&c.username)
            .is_some_and(|i| i.code == c.code && i.expires > now())
            && account(&group, &c.username).is_some_and(|a| a.password.kind.is_empty())
    };
    let gone = || {
        err(
            StatusCode::GONE,
            "this invite link has expired or was already used",
        )
    };
    if !valid(&lock()) {
        tokio_time::sleep(Duration::from_millis(200)).await;
        return Err(gone());
    }
    let pw = hash_password(c.password).await?;
    {
        // Checked again: hashing took a while, and an invite is used once.
        let mut st = lock();
        if !valid(&st) {
            return Err(gone());
        }
        st.invites.remove(&c.username);
        st.save_invites();
    }
    // Gone from the disk before the password is set: after a crash it would sign in without it.
    // Whole: a request dropped while it waits would leave the invite used and no password.
    let (g, u, p) = (group.clone(), c.username.clone(), pw.clone());
    whole(async move {
        blocking(store::written).await?;
        change_accounts(move |store| store.set_password(&g, UserRef::Named(&u), p))
            .await?
            .map_err(internal)?;
        log::info!("Calls: an account chose its password with an invite");
        Ok(())
    })
    .await??;
    let session = new_session(&c.username, &pw);
    let Profile { name, avatar } = lock().profile(&c.username);
    ok(json!({"session": session, "username": c.username, "name": name, "avatar": avatar}))
}

#[derive(Deserialize)]
struct SignIn {
    username: String,
    code: String,
}

/// A sign-in link's holder is signed in, once, without the password (the back office makes the link).
async fn sign_in(body: Bytes) -> ApiResult {
    let c: SignIn = parse(&body)?;
    let group = settings().group;
    let pw = {
        let mut st = lock();
        let pw = account(&group, &c.username)
            .map(|a| a.password)
            .filter(|p| {
                !p.kind.is_empty()
                    && st
                        .invites
                        .get(&c.username)
                        .is_some_and(|i| i.code == c.code && i.expires > now())
            });
        if pw.is_some() {
            st.invites.remove(&c.username);
            st.save_invites();
        }
        pw
    };
    let Some(pw) = pw else {
        tokio_time::sleep(Duration::from_millis(200)).await;
        return Err(err(
            StatusCode::GONE,
            "this sign-in link has expired or was already used",
        ));
    };
    log::info!("Calls: an account signed in with a link");
    // Made with the link's use, which a dropped request can't then come between; its token goes
    // out once the link is gone from the disk: after a crash it would sign in again.
    let session = new_session(&c.username, &pw);
    blocking(store::written).await?;
    let Profile { name, avatar } = lock().profile(&c.username);
    ok(json!({"session": session, "username": c.username, "name": name, "avatar": avatar}))
}

const MAX_AVATAR: usize = 256 * 1024;

/// The most pixels a side: the web app sends at most 1024, and a picture is shown full screen to
/// whoever its owner calls.
const MAX_AVATAR_SIDE: u16 = 2048;

/// A JPEG's width and height, from its frame header; None if it isn't where one belongs.
fn jpeg_size(b: &[u8]) -> Option<(u16, u16)> {
    let mut i = 2; // past the start marker
    loop {
        // Any number of FF may come before a segment's kind.
        while b.get(i + 1) == Some(&0xff) {
            i += 1;
        }
        // A segment: FF, its kind, and its length (which counts its own two bytes).
        let seg = b.get(i..i + 4)?;
        if seg[0] != 0xff {
            return None;
        }
        // Frame headers are C0 to CF, but for C4, C8 and CC (tables).
        if (0xc0..=0xcf).contains(&seg[1]) && !matches!(seg[1], 0xc4 | 0xc8 | 0xcc) {
            let d = b.get(i + 5..i + 9)?;
            return Some((
                u16::from_be_bytes([d[2], d[3]]),
                u16::from_be_bytes([d[0], d[1]]),
            ));
        }
        i += 2 + usize::from(u16::from_be_bytes([seg[2], seg[3]])).max(2);
    }
}

/// A JPEG of at most 256 KiB and 2048 pixels a side, kept as sent: the server reads only its
/// size, and serves it only as image/jpeg with nosniff.
async fn set_avatar(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    store_avatar(&a.user, body).await
}

async fn store_avatar(user: &str, body: Bytes) -> ApiResult {
    if body.len() > MAX_AVATAR {
        return Err(err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "the picture is too large",
        ));
    }
    if !(body.starts_with(&[0xff, 0xd8, 0xff]) && body.ends_with(&[0xff, 0xd9])) {
        return Err(err(StatusCode::BAD_REQUEST, "the picture must be a JPEG"));
    }
    // What it says it is, before anyone's phone believes it: a few bytes can claim 65535 × 65535.
    match jpeg_size(&body) {
        Some((w, h)) if w == 0 || h == 0 => {
            return Err(err(StatusCode::BAD_REQUEST, "the picture must be a JPEG"));
        }
        Some((w, h)) if w.max(h) <= MAX_AVATAR_SIDE => {}
        Some(_) => {
            return Err(err(
                StatusCode::PAYLOAD_TOO_LARGE,
                "the picture is too large",
            ));
        }
        None => return Err(err(StatusCode::BAD_REQUEST, "the picture must be a JPEG")),
    }
    // On disk before its version exists (contacts cache a version for good), and not under the
    // lock: flushing it to an SD card takes a while.
    let file = lock().avatar_file(user);
    let f = file.clone();
    blocking(move || store::write_file(&f, &body))
        .await?
        .map_err(internal)?;
    let mut st = lock();
    if account(&settings().group, user).is_none() {
        // Deleted meanwhile: nothing of it stays.
        store::remove_file(&file);
        return Err(err(StatusCode::NOT_FOUND, "no such user"));
    }
    if !file.exists() {
        // Removed meanwhile (`DELETE avatar`), after this was written: that came last.
        return ok(json!({"avatar": st.user(user).avatar}));
    }
    let d = st.user(user);
    d.avatar = ((now().unix_timestamp_nanos() / 1_000_000) as u64).max(d.avatar + 1);
    let version = d.avatar;
    st.save_user(user);
    profile_changed(&mut st, user);
    ok(json!({"avatar": version}))
}

async fn del_avatar(headers: HeaderMap) -> ApiResult {
    let a = auth(&headers)?;
    remove_avatar(&a.user)
}

fn remove_avatar(user: &str) -> ApiResult {
    let mut st = lock();
    // Under the lock: an upload checks, under the lock, that its picture is still there.
    store::remove_file(&st.avatar_file(user));
    if st.user(user).avatar != 0 {
        st.user(user).avatar = 0;
        st.save_user(user);
        profile_changed(&mut st, user);
    }
    no_content()
}

/// Any account's picture, to any signed-in user (as names are).  Clients ask for
/// `?v=<version>`, so a response can be cached for good.
async fn get_avatar(headers: HeaderMap, UrlPath(name): UrlPath<String>) -> ApiResult {
    auth(&headers)?;
    let none = || err(StatusCode::NOT_FOUND, "no picture");
    if !valid_username(&name) {
        return Err(none());
    }
    let file = lock().avatar_file(&name);
    let data = blocking(move || fs::read(file))
        .await?
        .map_err(|_| none())?;
    let headers = [
        (header::CONTENT_TYPE, "image/jpeg"),
        (
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        ),
    ];
    Ok((headers, data).into_response())
}

/// Tells the user's other devices, and the online users who have them as a contact, their
/// name and picture.
fn profile_changed(st: &mut State, user: &str) {
    let Profile { name, avatar } = st.profile(user);
    let ev = json!({"type": "profile", "username": user, "name": name, "avatar": avatar});
    st.emit(user, &ev);
    tell_contacts_of(st, user, &ev);
}

#[derive(Deserialize)]
struct PasswordChange {
    old: String,
    new: String,
}

/// Revokes the user's other sessions; this one stays valid.
async fn change_password(Sender(who): Sender, headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    let p: PasswordChange = parse(&body)?;
    check_password(&p.new)?;
    let group = settings().group;
    verify(&group, &a.user, p.old, who)
        .await
        .map_err(|_| err(StatusCode::BAD_REQUEST, "wrong password"))?;
    if !config::writable_groups() {
        return Err(accounts_fixed());
    }
    let pw = hash_password(p.new).await?;
    let (g, u, pp) = (group, a.user.clone(), pw.clone());
    change_accounts(move |store| store.set_password(&g, UserRef::Named(&u), pp))
        .await?
        .map_err(internal)?;
    let mut st = lock();
    st.revoke(|h, s| s.username == a.user && h != a.session);
    if let Some(s) = st.sessions.get_mut(&a.session) {
        s.password = fingerprint(&pw);
    }
    st.save_sessions();
    no_content()
}

async fn contacts(headers: HeaderMap) -> ApiResult {
    let a = auth(&headers)?;
    let group = settings().group;
    let mut st = lock();
    let list = st.user(&a.user).contacts.clone();
    let v: Vec<Value> = list
        .into_iter()
        .filter_map(|c| account(&group, &c).map(|d| (c, d)))
        .map(|(c, d)| {
            let Profile { name, avatar } = st.profile(&c);
            let them = st.user(&c);
            let seen = them.seen;
            // Where they are, and their night, is only for people they have as a contact too.
            let place = (them.contacts.contains(&a.user) && !them.timezone.is_empty())
                .then(|| (them.timezone.clone(), them.night));
            // Joined: they made their account (it has a password); until then nothing can ring them.
            let joined = !d.password.kind.is_empty();
            let mut v = json!({"online": st.conns.contains_key(&c), "seen": seen, "username": c, "name": name, "avatar": avatar, "joined": joined});
            if let Some((timezone, night)) = place {
                v["timezone"] = json!(timezone);
                v["night"] = json!(night);
            }
            v
        })
        .collect();
    ok(json!(v))
}

async fn add_contact(headers: HeaderMap, UrlPath(name): UrlPath<String>) -> ApiResult {
    let a = auth(&headers)?;
    add_contact_of(&a.user, &name)
}

/// Also for the back office; the user's devices get a `contacts` event to fetch them again.
fn add_contact_of(user: &str, name: &str) -> ApiResult {
    if name == user {
        return Err(err(StatusCode::BAD_REQUEST, "that's you"));
    }
    if !valid_username(name) || account(&settings().group, name).is_none() {
        return Err(err(StatusCode::NOT_FOUND, "no such user"));
    }
    let mut st = lock();
    let d = st.user(user);
    if !d.contacts.iter().any(|c| c == name) {
        d.contacts.push(name.to_owned());
        st.save_user(user);
        st.emit(user, &json!({"type": "contacts"}));
    }
    no_content()
}

async fn del_contact(headers: HeaderMap, UrlPath(name): UrlPath<String>) -> ApiResult {
    let a = auth(&headers)?;
    del_contact_of(&a.user, &name)
}

fn del_contact_of(user: &str, name: &str) -> ApiResult {
    let mut st = lock();
    let d = st.user(user);
    let n = d.contacts.len();
    d.contacts.retain(|c| c != name);
    if d.contacts.len() != n {
        st.save_user(user);
        st.emit(user, &json!({"type": "contacts"}));
    }
    no_content()
}

async fn history(headers: HeaderMap) -> ApiResult {
    let a = auth(&headers)?;
    let mut st = lock();
    let h = st.user(&a.user).history.clone();
    // The peer's current name, not the one at the time of the call.
    let v: Vec<Value> = h
        .into_iter()
        .map(|e| {
            let Profile { name, avatar } = st.profile(&e.peer);
            let mut v = json!(e);
            v["name"] = json!(name);
            v["avatar"] = json!(avatar);
            if !e.with.is_empty() {
                v["with"] = people(&mut st, &e.with);
            }
            v
        })
        .collect();
    ok(json!(v))
}

#[derive(Deserialize)]
struct PushRegistration {
    token: String,
    #[serde(default)]
    platform: String,
    /// The app's version, shown in the back office.
    #[serde(default)]
    version: String,
    /// Stays the same when the app is reinstalled: the device's older entry in the account goes.
    #[serde(default)]
    device: String,
}

/// The most devices an account gets its calls on.
const MAX_PUSH_TOKENS: usize = 8;

async fn add_push(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    let p: PushRegistration = parse(&body)?;
    // Firebase gives no format for its tokens: at least text without spaces, as it sends them.
    if p.token.is_empty() || p.token.len() > 4096 || !p.token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(err(StatusCode::BAD_REQUEST, "bad token"));
    }
    let version = clean_name(&p.version)
        .filter(|v| v.chars().count() <= 32)
        .ok_or_else(|| err(StatusCode::BAD_REQUEST, "bad version"))?;
    if p.device.len() > 64
        || !p
            .device
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(err(StatusCode::BAD_REQUEST, "bad device"));
    }
    // An APNs token goes into the URL path of the push request.
    let hex = p.token.bytes().all(|b| b.is_ascii_hexdigit());
    let Some(platform) = Platform::parse(&p.platform).filter(|p| *p == Platform::Android || hex)
    else {
        return Err(err(StatusCode::BAD_REQUEST, "bad token"));
    };
    let dir = data_dir();
    let on_disk = blocking(move || store::user_files(&dir)).await?;
    let mut st = lock();
    // A token belongs to one account: the last one that registered it. A device keeps its latest
    // token, but only within an account: its ID is whatever the app says, so another server's
    // app (or anyone) could send one to take a phone off someone's account.
    // Only once the registration is valid: a refused one changes nobody's.
    // shortcut: reads every account's file, fine for a family-sized server; index tokens if that grows.
    for u in st.known_users(on_disk) {
        let mine = u == a.user;
        let d = st.user(&u);
        let n = d.push.len();
        d.push.retain(|t| {
            t.token != p.token && (!mine || p.device.is_empty() || t.device != p.device)
        });
        if d.push.len() != n {
            st.save_user(&u);
        }
    }
    let registered = (now().unix_timestamp_nanos() / 1_000_000) as u64;
    let d = st.user(&a.user);
    // Android 1.0 sent no version and can't update itself, so it was reinstalled by hand: once a newer app
    // registers, the user's version-less entries are leftovers that would never check in again.
    // shortcut: a second phone still on 1.0 stops ringing until it's opened again; it needs reinstalling anyway.
    if platform == Platform::Android && !version.is_empty() {
        d.push
            .retain(|t| t.platform != Platform::Android || !t.version.is_empty());
    }
    d.push.push(PushToken {
        token: p.token,
        platform,
        session: a.session,
        server: server_url(&headers),
        version,
        device: p.device,
        registered,
    });
    // The oldest go: pushes are sent in turn, so one account's pile would delay everyone's ringing.
    let extra = d.push.len().saturating_sub(MAX_PUSH_TOKENS);
    d.push.drain(..extra);
    st.save_user(&a.user);
    no_content()
}

async fn del_push(headers: HeaderMap, UrlPath(token): UrlPath<String>) -> ApiResult {
    let a = auth(&headers)?;
    drop_push_token(&a.user, &token);
    no_content()
}

fn drop_push_token(user: &str, token: &str) {
    let mut st = lock();
    let d = st.user(user);
    let n = d.push.len();
    d.push.retain(|t| t.token != token);
    if d.push.len() != n {
        st.save_user(user);
    }
}

/// The user's push tokens whose session is still valid, except those of `except`.
fn push_targets(st: &mut State, user: &str, except: Option<&str>) -> Vec<push::Target> {
    let fp = account(&settings().group, user).map(|u| fingerprint(&u.password));
    let t = now();
    let valid: Vec<String> = st
        .sessions
        .iter()
        .filter(|(_, s)| s.username == user && s.expires > t && Some(&s.password) == fp.as_ref())
        .map(|(h, _)| h.clone())
        .collect();
    st.user(user)
        .push
        .iter()
        .filter(|p| valid.contains(&p.session) && Some(p.session.as_str()) != except)
        .map(|p| push::Target {
            user: user.to_owned(),
            token: p.token.clone(),
            server: p.server.clone(),
            platform: p.platform,
        })
        .collect()
}

// ---------- calls ----------

fn make_token(group: &str, user: &str) -> Result<String, ApiError> {
    let t = now();
    let tok = Stateful {
        token: random(16),
        group: group.into(),
        username: Some(user.into()),
        permissions: Some(vec!["present".into(), "message".into()]),
        expires: Some(t + time::Duration::hours(TOKEN_HOURS)),
        issued_at: Some(t),
        ..Default::default()
    };
    config::tokens()
        .update(tok, "")
        .map(|t| t.token)
        .map_err(internal)
}

fn revoke_token(token: &str) {
    // The store's ETag changes with every write; retry if another write slipped in.
    for _ in 0..5 {
        let Ok(Tagged { etag, .. }) = config::tokens().token(token) else {
            return;
        };
        match config::tokens().delete(token, &etag) {
            Err(ConfError::TagMismatch) => continue,
            Err(e) => log::info!("Calls: revoke token: {e}"),
            Ok(()) => {}
        }
        return;
    }
}

// Galène's token store holds its lock while each revocation rewrites its file and flushes it to
// disk: tokens are made and revoked off the runtime, and never under the state's lock.

/// A call's pass for `user`, made on another thread.
async fn new_token(group: String, user: String) -> Result<String, ApiError> {
    blocking(move || make_token(&group, &user)).await?
}

/// Revokes a pass made for nothing (nobody got it), in the background.
fn revoke_later(token: String) {
    task::spawn_blocking(move || revoke_token(&token));
}

/// Revokes `tokens`, then kicks out of `group` its clients (only `user`'s, with one), in the
/// background. The tokens go first: with one, a client could join again unseen. Without `user` the
/// call is over, and its chat goes too: Galène keeps an empty group's for hours.
fn revoke_and_kick(tokens: Vec<String>, group: String, user: Option<String>, why: &'static str) {
    task::spawn_blocking(move || {
        for t in &tokens {
            revoke_token(t);
        }
        let g = group::get(&group);
        for client in g
            .iter()
            .flat_map(|g| g.clients(None))
            .filter(|c| user.as_ref().is_none_or(|u| c.username() == *u))
        {
            client.kick("", None, why);
        }
        if let (Some(g), None) = (g, user) {
            g.clear_chat_history("", "");
        }
    });
}

fn server_url(headers: &HeaderMap) -> String {
    web::request_base_url(headers)
        .map(|b| b.to_string().trim_end_matches('/').to_owned())
        .unwrap_or_default()
}

/// Every byte but the unreserved ones percent-encoded, for any part of a URL.
fn url_encode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// `/invite/<username>` (docs/calls-api.md, Invite links): an https link, which chat apps make
/// tappable, unlike `twogether://`.  A phone's browser is sent straight on to the app with an
/// `intent:` URL (allowed because a tap started the navigation), or to the web page if the app
/// isn't installed; anything else, including in-app web views (`; wv)`), gets the web page.
pub async fn invite(
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if !valid_username(&user) {
        return web::not_found();
    }
    let base = server_url(&headers);
    // An invite code (accounts without a password, `claim`) or a sign-in code (`sign-in`) rides along.
    let mut u = url_encode(&user);
    for k in ["code", "signin"] {
        if let Some(c) = q.get(k).filter(|c| {
            (1..=64).contains(&c.len())
                && c.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        }) {
            u += &format!("&{k}={c}");
        }
    }
    let page = format!("{base}/calls/#u={u}");
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let target = match base.strip_prefix("https://") {
        // The app opens twogether://x as https://x, so only for an https server.  The fragment
        // can't go in an intent: URL, hence ?u=.  Only the Play app may open it (the APK
        // app.twogether is retired): any app can claim twogether://, and the link can carry a
        // code that signs in.
        Some(rest) if ua.contains("Android") && !ua.contains("; wv)") => format!(
            "intent://{rest}/calls/?u={u}#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url={};end",
            url_encode(&page)
        ),
        _ => page,
    };
    (
        StatusCode::FOUND,
        [
            (header::LOCATION, target),
            (header::CACHE_CONTROL, "no-store".to_owned()),
        ],
    )
        .into_response()
}

#[derive(Deserialize)]
struct NewCall {
    to: String,
    #[serde(default)]
    video: bool,
}

/// An account can start this many calls at once, then one every [`CALL_EVERY`]. Each rings phones
/// (pushes go out one at a time, everyone's) and makes a pass, whose revocation is a flushed write
/// of Galène's tokens file, which every join waits for.
const CALLS_AT_ONCE: f64 = 20.0;
const CALL_EVERY: Duration = Duration::from_secs(6);

async fn new_call(headers: HeaderMap, body: Bytes) -> ApiResult {
    let a = auth(&headers)?;
    let c: NewCall = parse(&body)?;
    let group = settings().group;
    if c.to == a.user {
        return Err(err(StatusCode::BAD_REQUEST, "you can't call yourself"));
    }
    if !valid_username(&c.to) || account(&group, &c.to).is_none() {
        return Err(err(StatusCode::NOT_FOUND, "no such user"));
    }
    let id = random(16);
    let t = now();
    let entry = |peer: &str, direction: Direction, status: Status| Entry {
        id: id.clone(),
        peer: peer.into(),
        direction,
        video: c.video,
        started: t,
        answered: None,
        ended: (status == Status::Busy).then_some(t),
        status,
        with: vec![],
    };
    let call_group = format!("{}/{id}", rooms_group());
    let mut call = Call {
        group: call_group.clone(),
        caller: a.user.clone(),
        callee: c.to.clone(),
        video: c.video,
        started: t,
        answered: None,
        tokens: vec![],
        added: vec![],
        left: vec![],
        quality: vec![],
        ringer: None,
        louder: false,
    };
    let busy = |st: &State| st.calls.values().any(|x| x.rings(&c.to));
    let busy_now = {
        let mut st = lock();
        let credit = st.call_credit.entry(a.user.clone()).or_insert(Credit {
            calls: CALLS_AT_ONCE,
            at: Instant::now(),
        });
        let earned = credit.at.elapsed().as_secs_f64() / CALL_EVERY.as_secs_f64();
        credit.calls = (credit.calls + earned).min(CALLS_AT_ONCE);
        credit.at = Instant::now();
        if credit.calls < 1.0 {
            return Err(err(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many calls. Try again in a minute.",
            ));
        }
        credit.calls -= 1.0;
        busy(&st)
    };
    // The caller's pass first, without the lock (see new_token), unless it would be for nothing.
    let token = if busy_now {
        None
    } else {
        Some(new_token(call_group.clone(), a.user.clone()).await?)
    };
    let mut st = lock();
    let token = match token {
        Some(token) if !busy(&st) => token,
        made => {
            // Busy meanwhile: the pass goes again.
            if let Some(t) = made {
                revoke_later(t);
            }
            // Redialling within the minute isn't logged again: a loop of them would push the real calls
            // out of the logs (and write them each time).
            let again = st.user(&a.user).history.front().is_some_and(|e| {
                e.peer == c.to
                    && e.status == Status::Busy
                    && t - e.started < time::Duration::minutes(1)
            });
            // Calling each other at the same moment: the page answers their call instead.
            let theirs = st
                .calls
                .values()
                .any(|x| x.caller == c.to && x.ringing_for(&a.user));
            if !again && !theirs {
                st.add_history(&a.user, entry(&c.to, Direction::Out, Status::Busy));
                admin::log(&mut st, &id, &call, Status::Busy, t);
            }
            return Err(err(StatusCode::CONFLICT, "busy"));
        }
    };
    call.tokens.push(Pass {
        user: a.user.clone(),
        token: token.clone(),
    });
    st.calls.insert(id.clone(), call);
    st.add_history(&a.user, entry(&c.to, Direction::Out, Status::Ringing));
    st.add_history(&c.to, entry(&a.user, Direction::In, Status::Ringing));
    let Profile { name, avatar } = st.profile(&a.user);
    st.emit(&c.to, &json!({"type": "incoming", "call": {"id": id, "from": a.user, "name": name, "avatar": avatar, "video": c.video}}));
    let targets = push_targets(&mut st, &c.to, None);
    let ring = st.ring_timeout;
    drop(st);
    // `server` is set per device, to the address it registered through.
    let data = incoming_push_data(&id, &a.user, &name, avatar, c.video);
    push::send(targets, data, Some(ring));
    tokio::spawn(ring_timer(id.clone(), ring));
    Ok(reply(
        StatusCode::CREATED,
        json!({"id": id, "group": call_group, "token": token}),
    ))
}

/// The FCM data of an incoming call. FCM rejects reserved keys (`from`, `message_type`,
/// `notification`, anything starting with `google` or `gcm`), so the caller is `caller`.
fn incoming_push_data(id: &str, caller: &str, name: &str, avatar: u64, video: bool) -> Value {
    let video = if video { "1" } else { "0" };
    json!({"type": "incoming", "id": id, "caller": caller, "name": name, "avatar": avatar.to_string(), "video": video})
}

/// The `cancelled` push to someone who missed a call: who called them (or added them), as in
/// `incoming`, so the app can show a missed-call notification.
fn missed_push_data(st: &mut State, id: &str, caller: &str, video: bool) -> Value {
    let Profile { name, avatar } = st.profile(caller);
    let mut data = incoming_push_data(id, caller, &name, avatar, video);
    data["type"] = json!("cancelled");
    data["missed"] = json!("1");
    data
}

#[cfg(test)]
#[test]
fn incoming_push_data_has_no_reserved_keys() {
    let data = incoming_push_data("id", "alice", "Alice A.", 0, true);
    let keys: Vec<&str> = data
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    for k in &keys {
        let reserved = ["from", "message_type", "notification"].contains(k)
            || k.starts_with("google")
            || k.starts_with("gcm");
        assert!(!reserved, "reserved FCM data key {k}");
    }
    assert_eq!(data["caller"], "alice");
}

async fn ring_timer(id: String, ring: Duration) {
    tokio_time::sleep(ring).await;
    let st = lock();
    if st.calls.get(&id).is_some_and(|c| c.answered.is_none()) {
        finish(st, &id, Status::Missed, None);
    }
}

/// Removes a call: history, events to everyone still in it (`ended` if it was completed, else its
/// status), tokens revoked, anyone still in the call's group kicked out, and the devices still
/// ringing for it told to stop (people added and still ringing missed it, as did the callee
/// unless they declined).
fn finish(mut st: MutexGuard<'_, State>, id: &str, status: Status, by: Option<&str>) {
    let Some(c) = st.calls.remove(id) else { return };
    let t = now();
    let mut ended: Vec<String> = [&c.caller, &c.callee]
        .into_iter()
        .filter(|u| !c.left.contains(u))
        .cloned()
        .collect();
    for a in c.added.iter().filter(|a| a.state == AddedState::Joined) {
        if !ended.contains(&a.user) {
            ended.push(a.user.clone());
        }
    }
    let ev = match status {
        Status::Completed => json!({"type": "ended", "id": id}),
        _ => json!({"type": status, "id": id}),
    };
    for u in &ended {
        st.update_history(u, id, |e| {
            e.status = status;
            e.ended = Some(t);
        });
        st.emit(u, &ev);
    }
    let mut pushes = vec![];
    if c.answered.is_none() {
        let data = if status == Status::Declined {
            json!({"type": "cancelled", "id": id})
        } else {
            missed_push_data(&mut st, id, &c.caller, c.video)
        };
        pushes.push((push_targets(&mut st, &c.callee, by), data));
    }
    for a in c.ringing_added() {
        st.update_history(&a.user, id, |e| {
            e.status = Status::Missed;
            e.ended = Some(t);
        });
        st.emit(&a.user, &json!({"type": "missed", "id": id}));
        let data = missed_push_data(&mut st, id, &a.by, c.video);
        pushes.push((push_targets(&mut st, &a.user, None), data));
    }
    admin::log(&mut st, id, &c, status, t);
    drop(st);
    let tokens = c.tokens.into_iter().map(|p| p.token).collect();
    revoke_and_kick(tokens, c.group, None, "the call has ended");
    for (targets, data) in pushes {
        push::send(targets, data, None);
    }
}

/// Ends an answered call once its group has stayed empty for the grace period, and samples
/// its quality every 5 s meanwhile.
async fn watch(id: String, group: String, grace: Duration) {
    let mut empty_since: Option<Instant> = None;
    for tick in 1u64.. {
        tokio_time::sleep(Duration::from_millis(500)).await;
        if !lock().calls.contains_key(&id) {
            return;
        }
        if tick % 10 == 0 {
            admin::sample(&id, &group).await;
        }
        if group::get(&group).is_some_and(|g| g.client_count() > 0) {
            empty_since = None;
        } else if empty_since.get_or_insert_with(Instant::now).elapsed() >= grace {
            finish(lock(), &id, Status::Completed, None);
            return;
        }
    }
}

/// What `POST calls/<id>/<action>` does.
#[derive(Clone, Copy, PartialEq)]
enum Action {
    Accept,
    Decline,
    Cancel,
    End,
    Add,
    Ringer,
    Louder,
}

impl Action {
    fn parse(s: &str) -> Option<Action> {
        match s {
            "accept" => Some(Action::Accept),
            "decline" => Some(Action::Decline),
            "cancel" => Some(Action::Cancel),
            "end" => Some(Action::End),
            "add" => Some(Action::Add),
            "ringer" => Some(Action::Ringer),
            "louder" => Some(Action::Louder),
            _ => None,
        }
    }
}

fn no_such_call() -> ApiError {
    err(StatusCode::NOT_FOUND, "no such call")
}

async fn call_action(
    headers: HeaderMap,
    UrlPath((id, action)): UrlPath<(String, String)>,
    body: Bytes,
) -> ApiResult {
    let a = auth(&headers)?;
    let action = Action::parse(&action);
    // The answerer's pass first, without the lock (see new_token), if it rings for them.
    let group = match action {
        Some(Action::Accept) => lock()
            .calls
            .get(&id)
            .filter(|c| c.ringing_for(&a.user))
            .map(|c| c.group.clone()),
        _ => None,
    };
    let pass = match group {
        Some(g) => Some(new_token(g, a.user.clone()).await?),
        None => None,
    };
    let (r, unused) = act(&id, action, &a, &body, pass);
    // Not answered after all (it stopped ringing meanwhile): the pass goes again.
    if let Some(t) = unused {
        revoke_later(t);
    }
    r
}

/// A call action, under the lock; `pass` is the pass made for `accept`, given back if not used.
fn act(
    id: &str,
    action: Option<Action>,
    a: &Auth,
    body: &Bytes,
    pass: Option<String>,
) -> (ApiResult, Option<String>) {
    let mut st = lock();
    // Answering a waiting call: they leave the call they're in, as with `end` there.
    if action == Some(Action::Accept) && st.calls.get(id).is_some_and(|c| c.ringing_for(&a.user)) {
        let others: Vec<String> = st
            .calls
            .iter()
            .filter(|(cid, c)| *cid != id && c.joined().contains(&a.user))
            .map(|(cid, _)| cid.clone())
            .collect();
        for other in others {
            leave(st, &other, &a.user);
            st = lock();
        }
    }
    let Some(c) = st.calls.get(id).filter(|c| {
        c.caller == a.user || c.callee == a.user || c.added.iter().any(|x| x.user == a.user)
    }) else {
        return (Err(no_such_call()), pass);
    };
    let Some(action) = action else {
        return (Err(err(StatusCode::NOT_FOUND, "no such action")), pass);
    };
    let callee = c.callee == a.user;
    let added = c.added.iter().find(|x| x.user == a.user).map(|x| x.state);
    let ringing_for_me = match added {
        Some(s) => s == AddedState::Ringing,
        None => callee && c.answered.is_none(),
    };
    let in_call = c.joined().contains(&a.user);
    let conflict = |m: &str| -> ApiResult { Err(err(StatusCode::CONFLICT, m)) };
    let r = match action {
        Action::Accept | Action::Decline if !callee && added.is_none() => {
            conflict("only the callee can do that")
        }
        Action::Accept | Action::Decline if !ringing_for_me => conflict("the call is not ringing"),
        Action::Cancel if a.user != c.caller || added.is_some() => {
            conflict("only the caller can do that")
        }
        Action::Cancel if c.answered.is_some() => conflict("the call is not ringing"),
        Action::End | Action::Add if c.answered.is_none() => {
            conflict("the call has not been answered")
        }
        Action::End | Action::Add if !in_call => conflict("you are not in the call"),
        Action::Accept => {
            let Some(t) = pass else {
                return (conflict("the call is not ringing"), None);
            };
            let r = if added.is_some() {
                accept_added(st, id, a, &t)
            } else {
                accept(st, id, a, &t)
            };
            let unused = r.is_err().then_some(t);
            return (r, unused);
        }
        Action::Decline if added.is_some() => {
            not_joining(st, id, &a.user, Status::Declined, Some(&a.session));
            no_content()
        }
        Action::Decline => {
            finish(st, id, Status::Declined, Some(&a.session));
            no_content()
        }
        Action::Cancel => {
            finish(st, id, Status::Cancelled, None);
            no_content()
        }
        Action::End => {
            leave(st, id, &a.user);
            no_content()
        }
        Action::Add => add(st, id, a, body),
        Action::Ringer if !callee || !ringing_for_me => conflict("the call is not ringing"),
        Action::Ringer => ringer(st, id, body),
        Action::Louder if a.user != c.caller || added.is_some() => {
            conflict("only the caller can do that")
        }
        Action::Louder if c.answered.is_some() => conflict("the call is not ringing"),
        Action::Louder => louder(st, id, a),
    };
    (r, pass)
}

#[derive(Deserialize)]
struct RingerReport {
    ringer: String,
    volume: Option<u8>,
    #[serde(default)]
    dnd: bool,
}

/// How the callee's phone rings (docs/calls-api.md, Ring status), for the caller to see: of
/// several devices, the one most likely heard.
fn ringer(mut st: MutexGuard<'_, State>, id: &str, body: &Bytes) -> ApiResult {
    let r: RingerReport = parse(body)?;
    let Some(new) = Ringer::parse(&r.ringer) else {
        return Err(err(StatusCode::BAD_REQUEST, "unknown ringer"));
    };
    let Some(c) = st.calls.get_mut(id) else {
        return Err(no_such_call());
    };
    if c.ringer.is_some_and(|old| old > new) {
        return no_content();
    }
    let v = json!({"ringer": r.ringer, "volume": r.volume.map(|v| v.min(100)), "dnd": r.dnd});
    c.ringer = Some(new);
    let caller = c.caller.clone();
    st.emit(&caller, &json!({"type": "ringer", "id": id, "ringer": v}));
    no_content()
}

/// The caller has the callee's phones ring at full volume, even on silent or vibrate
/// (docs/calls-api.md, Ring status): only someone in the callee's contacts, once a call, and not in
/// their night.
fn louder(mut st: MutexGuard<'_, State>, id: &str, a: &Auth) -> ApiResult {
    let Some(c) = st.calls.get(id) else {
        return Err(no_such_call());
    };
    let (callee, video, started, louder) = (c.callee.clone(), c.video, c.started, c.louder);
    let them = st.user(&callee);
    if !them.contacts.contains(&a.user) {
        return Err(err(
            StatusCode::FORBIDDEN,
            "only their contacts can make their phone ring louder",
        ));
    }
    if them.is_night() {
        return Err(err(StatusCode::CONFLICT, "night there"));
    }
    // Again would only ring them again (and fill everyone's push queue): done already.
    if louder {
        return no_content();
    }
    if let Some(c) = st.calls.get_mut(id) {
        c.louder = true;
    }
    let Profile { name, avatar } = st.profile(&a.user);
    // The Android app does it; an iPhone's VoIP push must always start a call.
    let targets: Vec<push::Target> = push_targets(&mut st, &callee, None)
        .into_iter()
        .filter(|t| t.platform == Platform::Android)
        .collect();
    let left = st
        .ring_timeout
        .saturating_sub((now() - started).try_into().unwrap_or_default());
    drop(st);
    let mut data = incoming_push_data(id, &a.user, &name, avatar, video);
    data["loud"] = json!("1");
    push::send(targets, data, Some(left));
    no_content()
}

/// Usernames with their names, for events.
fn people(st: &mut State, users: &[String]) -> Value {
    json!(
        users
            .iter()
            .map(|u| {
                let Profile { name, avatar } = st.profile(u);
                json!({"username": u, "name": name, "avatar": avatar})
            })
            .collect::<Vec<_>>()
    )
}

/// The `members` event of a call (who is in it, and who is ringing for it), and who is in it.
fn members_event(st: &mut State, id: &str) -> Option<(Vec<String>, Value)> {
    let c = st.calls.get(id)?;
    let joined = c.joined();
    let ringing: Vec<(String, String)> = c
        .ringing_added()
        .map(|a| (a.user.clone(), a.by.clone()))
        .collect();
    let mut list = vec![];
    for u in &joined {
        let Profile { name, avatar } = st.profile(u);
        list.push(json!({"username": u, "name": name, "avatar": avatar, "state": "joined"}));
    }
    for (u, by) in &ringing {
        let Profile { name, avatar } = st.profile(u);
        list.push(
            json!({"username": u, "name": name, "avatar": avatar, "state": "ringing", "by": by}),
        );
    }
    let ev = json!({"type": "members", "id": id, "members": list});
    Some((joined, ev))
}

/// Tells everyone in a call who is in it, and who is ringing for it.
fn members(st: &mut State, id: &str) {
    let Some((joined, ev)) = members_event(st, id) else {
        return;
    };
    for u in &joined {
        st.emit(u, &ev);
    }
}

/// Hanging up. A one-to-one call ends for both; from a group call they leave, and it goes on
/// while two people are in it (or one, with someone ringing).
fn leave(mut st: MutexGuard<'_, State>, id: &str, user: &str) {
    let Some(c) = st.calls.get_mut(id) else {
        return;
    };
    let rest = c.joined().into_iter().filter(|u| u != user).count();
    let ringing = c.ringing_added().next().is_some();
    if c.added.is_empty() || rest == 0 || (rest == 1 && !ringing) {
        return finish(st, id, Status::Completed, None);
    }
    let group = c.group.clone();
    match c
        .added
        .iter_mut()
        .find(|a| a.user == user && a.state == AddedState::Joined)
    {
        Some(a) => a.state = AddedState::Left,
        None => c.left.push(user.to_owned()),
    }
    let theirs: Vec<String> = c
        .tokens
        .iter()
        .filter(|p| p.user == user)
        .map(|p| p.token.clone())
        .collect();
    c.tokens.retain(|p| p.user != user);
    let t = now();
    st.update_history(user, id, |e| {
        e.status = Status::Completed;
        e.ended = Some(t);
    });
    st.emit(user, &json!({"type": "ended", "id": id}));
    members(&mut st, id);
    drop(st);
    revoke_and_kick(theirs, group, Some(user.to_owned()), "you left the call");
}

/// Takes someone out of every call, as if they'd hung up, or declined or cancelled one still
/// ringing: their account is deleted, or its password reset.  Takes the lock and gives it back.
pub(super) fn out_of_calls(mut st: MutexGuard<'_, State>, user: &str) {
    enum Out {
        Leave,
        Decline,
        Finish(Status),
    }
    let ids: Vec<String> = st.calls.keys().cloned().collect();
    for id in ids {
        let out = match st.calls.get(&id) {
            Some(c) if c.joined().iter().any(|u| u == user) => Out::Leave,
            Some(c) if c.ringing_added().any(|a| a.user == user) => Out::Decline,
            Some(c) if c.answered.is_none() && c.caller == user => Out::Finish(Status::Cancelled),
            Some(c) if c.answered.is_none() && c.callee == user => Out::Finish(Status::Declined),
            _ => continue,
        };
        match out {
            Out::Leave => leave(st, &id, user),
            Out::Decline => not_joining(st, &id, user, Status::Declined, None),
            Out::Finish(s) => finish(st, &id, s, None),
        }
        st = lock();
    }
}

/// The most people in a call, ringing included: every stream goes to everyone else.
const MAX_PEOPLE: usize = 6;

#[derive(Deserialize)]
struct AddPerson {
    to: String,
}

/// Someone in an answered call adds another account: it rings for them as a call from the
/// adder, with the others named.
fn add(mut st: MutexGuard<'_, State>, id: &str, a: &Auth, body: &Bytes) -> ApiResult {
    let p: AddPerson = parse(body)?;
    if !valid_username(&p.to) || account(&settings().group, &p.to).is_none() {
        return Err(err(StatusCode::NOT_FOUND, "no such user"));
    }
    let busy = st.calls.values().any(|x| x.rings(&p.to));
    let Some(c) = st.calls.get_mut(id) else {
        return Err(no_such_call());
    };
    let joined = c.joined();
    if joined.contains(&p.to) || c.ringing_added().any(|x| x.user == p.to) {
        return Err(err(StatusCode::CONFLICT, "already in the call"));
    }
    if joined.len() + c.ringing_added().count() >= MAX_PEOPLE {
        return Err(err(StatusCode::CONFLICT, "the call is full"));
    }
    if busy {
        return Err(err(StatusCode::CONFLICT, "busy"));
    }
    let video = c.video;
    let with: Vec<String> = joined.into_iter().filter(|u| *u != a.user).collect();
    c.added.retain(|x| x.user != p.to);
    let since = Instant::now();
    c.added.push(Added {
        user: p.to.clone(),
        by: a.user.clone(),
        state: AddedState::Ringing,
        since,
    });
    st.user(&p.to).history.retain(|e| e.id != id);
    let entry = Entry {
        id: id.into(),
        peer: a.user.clone(),
        direction: Direction::In,
        video,
        started: now(),
        answered: None,
        ended: None,
        status: Status::Ringing,
        with: with.clone(),
    };
    st.add_history(&p.to, entry);
    let Profile { name, avatar } = st.profile(&a.user);
    let with = people(&mut st, &with);
    let call = json!({"id": id, "from": a.user, "name": name, "avatar": avatar, "video": video, "with": with});
    st.emit(&p.to, &json!({"type": "incoming", "call": call}));
    members(&mut st, id);
    let targets = push_targets(&mut st, &p.to, None);
    let ring = st.ring_timeout;
    drop(st);
    log::info!("Calls: someone was added to a call");
    push::send(
        targets,
        incoming_push_data(id, &a.user, &name, avatar, video),
        Some(ring),
    );
    tokio::spawn(ring_added(id.to_owned(), p.to, since, ring));
    no_content()
}

async fn ring_added(id: String, user: String, since: Instant, ring: Duration) {
    tokio_time::sleep(ring).await;
    let st = lock();
    if st.calls.get(&id).is_some_and(|c| {
        c.ringing_added()
            .any(|a| a.user == user && a.since == since)
    }) {
        not_joining(st, &id, &user, Status::Missed, None);
    }
}

/// Someone added who didn't join (`declined` or `missed`): their phones stop ringing, the
/// others are told, and a call left with one person and nobody ringing ends.
fn not_joining(
    mut st: MutexGuard<'_, State>,
    id: &str,
    user: &str,
    status: Status,
    by: Option<&str>,
) {
    let Some(c) = st.calls.get_mut(id) else {
        return;
    };
    let mut adder = String::new();
    if let Some(a) = c.added.iter_mut().find(|a| a.user == user) {
        a.state = if status == Status::Missed {
            AddedState::Missed
        } else {
            AddedState::Declined
        };
        adder.clone_from(&a.by);
    }
    let video = c.video;
    let alone = c.joined().len() < 2 && c.ringing_added().next().is_none();
    let t = now();
    st.update_history(user, id, |e| {
        e.status = status;
        e.ended = Some(t);
    });
    st.emit(user, &json!({"type": status, "id": id}));
    let targets = push_targets(&mut st, user, by);
    // Declined: only their other devices, which just stop ringing.
    let data = if status == Status::Missed {
        missed_push_data(&mut st, id, &adder, video)
    } else {
        json!({"type": "cancelled", "id": id})
    };
    if alone {
        finish(st, id, Status::Completed, None);
    } else {
        members(&mut st, id);
        drop(st);
    }
    push::send(targets, data, None);
}

/// Someone added joins: their pass to the call's group (`token`); everyone's history names them.
fn accept_added(mut st: MutexGuard<'_, State>, id: &str, a: &Auth, token: &str) -> ApiResult {
    let Some(c) = st.calls.get_mut(id) else {
        return Err(no_such_call());
    };
    let group = c.group.clone();
    let t = now();
    c.tokens.push(Pass {
        user: a.user.clone(),
        token: token.to_owned(),
    });
    if let Some(x) = c.added.iter_mut().find(|x| x.user == a.user) {
        x.state = AddedState::Joined;
    }
    let others: Vec<String> = c.joined().into_iter().filter(|u| *u != a.user).collect();
    st.update_history(&a.user, id, |e| {
        e.status = Status::Active;
        e.answered = Some(t);
        e.with = others.iter().filter(|u| **u != e.peer).cloned().collect();
    });
    for u in &others {
        st.update_history(u, id, |e| {
            if e.peer != a.user && !e.with.contains(&a.user) {
                e.with.push(a.user.clone());
            }
        });
    }
    st.emit(&a.user, &json!({"type": "answered-elsewhere", "id": id}));
    let targets = push_targets(&mut st, &a.user, Some(&a.session));
    members(&mut st, id);
    drop(st);
    push::send(targets, json!({"type": "cancelled", "id": id}), None);
    ok(json!({"id": id, "group": group, "token": token}))
}

fn accept(mut st: MutexGuard<'_, State>, id: &str, a: &Auth, token: &str) -> ApiResult {
    let Some(c) = st.calls.get_mut(id) else {
        return Err(no_such_call());
    };
    let group = c.group.clone();
    let t = now();
    c.answered = Some(t);
    c.tokens.push(Pass {
        user: a.user.clone(),
        token: token.to_owned(),
    });
    let (caller, callee) = (c.caller.clone(), c.callee.clone());
    for u in [&caller, &callee] {
        st.update_history(u, id, |e| {
            e.status = Status::Active;
            e.answered = Some(t);
        });
    }
    st.emit(
        &caller,
        &json!({"type": "accepted", "id": id, "group": group}),
    );
    // To all the callee's sockets: a client ignores it for the call it is accepting.
    st.emit(&callee, &json!({"type": "answered-elsewhere", "id": id}));
    let targets = push_targets(&mut st, &callee, Some(&a.session));
    let grace = st.grace;
    drop(st);
    push::send(targets, json!({"type": "cancelled", "id": id}), None);
    tokio::spawn(watch(id.to_owned(), group.clone(), grace));
    ok(json!({"id": id, "group": group, "token": token}))
}

// ---------- events ----------

async fn events(req: Request) -> Response {
    if web::origin_allowed(req.headers(), Origins::Clients).is_none() {
        return err(StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    // The session comes as the socket's first message, never in the URL, which servers and
    // proxies log (?session= worked until 1.9.7, for pages loaded before 1.9.6).
    match WebSocketUpgrade::from_request(req, &()).await {
        // Pages send only their session, so nobody gets to make the server read (or parse) 64 MiB
        // before signing in.
        Ok(up) => {
            up.max_message_size(4096)
                .max_frame_size(4096)
                .on_upgrade(move |mut ws| async move {
                    // Closed without one: the page asks the API, gets 401 and signs out.
                    if let Some(a) = first_message_auth(&mut ws).await {
                        event_socket(ws, a).await
                    }
                })
        }
        Err(e) => e.into_response(),
    }
}

/// `{"session": "<session>"}`, the first message of an event socket, within 10 s.
async fn first_message_auth(ws: &mut WebSocket) -> Option<Auth> {
    let m = tokio_time::timeout(Duration::from_secs(10), ws.recv())
        .await
        .ok()??
        .ok()?;
    let Message::Text(text) = m else { return None };
    #[derive(Deserialize)]
    struct First {
        session: String,
    }
    let first: First = serde_json::from_str(&text).ok()?;
    session_auth(&first.session).ok()
}

static NEXT_CONN: AtomicU64 = AtomicU64::new(1);

/// The most event sockets an account keeps open (its phones and browser tabs): each gets every
/// event for the account.
const MAX_EVENT_SOCKETS: usize = 16;

/// Registers an event socket: replays the calls ringing for the user and who is in the calls
/// they're in, and tells the user's contacts that they are online if this is their first socket.
fn connect(a: &Auth, tx: UnboundedSender<ToSocket>) -> u64 {
    /// A call ringing for the user: who it's from, and who else is in it.
    struct Ringing {
        id: String,
        from: String,
        video: bool,
        with: Vec<String>,
    }
    let id = NEXT_CONN.fetch_add(1, Ordering::Relaxed);
    let mut st = lock();
    let ringing: Vec<Ringing> = st
        .calls
        .iter()
        .filter_map(|(cid, c)| {
            if c.callee == a.user && c.answered.is_none() {
                return Some(Ringing {
                    id: cid.clone(),
                    from: c.caller.clone(),
                    video: c.video,
                    with: vec![],
                });
            }
            let x = c.ringing_added().find(|x| x.user == a.user)?;
            Some(Ringing {
                id: cid.clone(),
                from: x.by.clone(),
                video: c.video,
                with: c.joined().into_iter().filter(|u| *u != x.by).collect(),
            })
        })
        .collect();
    for r in ringing {
        let Profile { name, avatar } = st.profile(&r.from);
        let mut call =
            json!({"id": r.id, "from": r.from, "name": name, "avatar": avatar, "video": r.video});
        if !r.with.is_empty() {
            call["with"] = people(&mut st, &r.with);
        }
        let _ = tx.send(ToSocket::Event(
            json!({"type": "incoming", "call": call}).to_string(),
        ));
    }
    // Someone may have been added while this device was offline: it would take them for a stranger.
    let active: Vec<String> = st
        .calls
        .iter()
        .filter(|(_, c)| c.joined().contains(&a.user))
        .map(|(cid, _)| cid.clone())
        .collect();
    for cid in active {
        if let Some((_, ev)) = members_event(&mut st, &cid) {
            let _ = tx.send(ToSocket::Event(ev.to_string()));
        }
    }
    let first = !st.conns.contains_key(&a.user);
    let list = st.conns.entry(a.user.clone()).or_default();
    list.push(Conn {
        id,
        session: a.session.clone(),
        tx,
    });
    // The oldest make way: a page that is still open connects again.
    let extra = list.len().saturating_sub(MAX_EVENT_SOCKETS);
    for old in list.drain(..extra) {
        let _ = old.tx.send(ToSocket::Close);
    }
    if first {
        presence(&mut st, &a.user, true);
    }
    id
}

/// An event socket registered by [`connect`], till it is dropped: however its task ends.
struct Connected {
    user: String,
    id: u64,
}

impl Drop for Connected {
    fn drop(&mut self) {
        disconnect(&self.user, self.id);
    }
}

fn disconnect(user: &str, id: u64) {
    let mut st = lock();
    let Some(list) = st.conns.get_mut(user) else {
        return;
    };
    list.retain(|c| c.id != id);
    if list.is_empty() {
        st.conns.remove(user);
        if account(&settings().group, user).is_some() {
            st.user(user).seen = (now().unix_timestamp_nanos() / 1_000_000) as u64;
            st.save_user(user);
        }
        presence(&mut st, user, false);
    }
}

fn presence(st: &mut State, user: &str, online: bool) {
    let seen = st.user(user).seen;
    tell_contacts_of(
        st,
        user,
        &json!({"type": "presence", "username": user, "online": online, "seen": seen}),
    );
}

/// Sends an event to the online users who have `user` as a contact.
fn tell_contacts_of(st: &mut State, user: &str, ev: &Value) {
    let others: Vec<String> = st.conns.keys().filter(|u| *u != user).cloned().collect();
    for u in others {
        if st.user(&u).contacts.iter().any(|c| c == user) {
            st.emit(&u, ev);
        }
    }
}

/// How long an event may take to go out to a socket before the socket is given up.
const SEND_WITHIN: Duration = Duration::from_secs(20);

async fn event_socket(mut ws: WebSocket, a: Auth) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let _connected = Connected {
        id: connect(&a, tx),
        user: a.user,
    };
    let mut ping = tokio_time::interval(Duration::from_secs(25));
    let mut seen = Instant::now();
    loop {
        tokio::select! {
            m = rx.recv() => match m {
                // One that doesn't read is dropped: its events would pile up here without end.
                Some(ToSocket::Event(text)) => match tokio_time::timeout(SEND_WITHIN, ws.send(Message::Text(text.into()))).await {
                    Ok(Ok(())) => {}
                    _ => break,
                },
                Some(ToSocket::Close) | None => break,
            },
            m = ws.recv() => match m {
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => seen = Instant::now(),
            },
            _ = ping.tick() => {
                // A phone that vanished doesn't close its socket: drop it if it stopped answering pings.
                if seen.elapsed() > Duration::from_secs(60) || ws.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
        }
    }
}
