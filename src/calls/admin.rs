//! The back office (web/admin/): accounts, the calls going on and past calls, for the calls
//! group's administrators.  An administrator is an account with Galène's `admin` permission in the
//! calls group, signed in with a calls session; the admin API's credentials (Basic) work too.

use std::collections::HashMap;
use std::fs;
use std::net::IpAddr;
use std::path::Path;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{Path as UrlPath, Query};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use galene::web::{self, Origins, Sender};
use galene::{api, config, group};
use galene_config::{Error as ConfError, Password, Permissions, UserDescription, UserRef};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::time as tokio_time;
use tokio::time::Instant; // `time` is the time crate

use super::store::{self, AddedState, Call, State, Status};
use super::{
    ApiError, FAILED_CHECK, account, add_contact_of, blocking, change_accounts, change_settings,
    check_password, clean_name, del_contact_of, err, fingerprint, hash_password, in_turn, internal,
    lock, name_taken, now, parse, random, remove_avatar, rename, reply, session_auth, settings,
    store_avatar, whole,
};

type AdminResult = Result<Response, Response>;

fn fail(e: ApiError) -> Response {
    e.into_response()
}

pub(super) fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&Rfc3339).unwrap_or_default()
}

fn is_admin(desc: &galene_config::Description, user: &UserDescription) -> bool {
    user.permissions
        .permissions(Some(desc))
        .iter()
        .any(|p| p == "admin")
}

/// Who is acting in the back office.
enum Admin {
    /// An administrator's account, signed in with a calls session.
    Account(String),
    /// The admin API's credentials.
    Api,
}

impl Admin {
    fn is(&self, user: &str) -> bool {
        matches!(self, Admin::Account(u) if u == user)
    }
}

async fn check(headers: &HeaderMap, who: Option<IpAddr>) -> Result<Admin, Response> {
    let group = settings().group;
    let token = web::bearer(headers);
    if token.is_empty() {
        // A browser sends Basic credentials it has cached to any site's requests: only this
        // site's pages (or no browser at all) may use them.
        if web::origin_allowed(headers, Origins::Admin).is_none() {
            return Err(fail(err(StatusCode::FORBIDDEN, "origin not allowed")));
        }
        // As a failed login (see verify): one answer, at one time, whatever failed.
        let arrived = Instant::now();
        let name = web::basic_auth(headers).unwrap_or_default().username;
        let check = api::check_admin(headers, who, &group, "");
        if in_turn(arrived, &name, async { check.await.ok() })
            .await
            .is_some()
        {
            return Ok(Admin::Api);
        }
        tokio_time::sleep_until(arrived + FAILED_CHECK).await;
        let realm = [(header::WWW_AUTHENTICATE, "basic realm=\"/galene-api/\"")];
        return Err((StatusCode::UNAUTHORIZED, realm, "Haha!").into_response()); // Galène's
    }
    let a = session_auth(&token).map_err(fail)?;
    let admin = config::store().description(&group).ok().is_some_and(|d| {
        d.users
            .as_ref()
            .and_then(|u| u.get(&a.user))
            .is_some_and(|u| is_admin(&d, u))
    });
    if !admin {
        return Err(fail(err(
            StatusCode::FORBIDDEN,
            "this account is not an administrator",
        )));
    }
    Ok(Admin::Account(a.user))
}

/// Every account: its profile, role, whether it has a password (else a pending invite's
/// expiry), presence, last call and the phones that get its calls.
pub(super) async fn accounts(Sender(who): Sender, headers: HeaderMap) -> AdminResult {
    check(&headers, who).await?;
    let desc = config::store()
        .description(&settings().group)
        .map_err(|e| fail(internal(e)))?;
    let mut st = lock();
    let t = now();
    let list: Vec<Value> = desc
        .users
        .iter()
        .flatten()
        .map(|(u, d)| {
            let invite = st.invites.get(u).filter(|i| i.expires > t).map(|i| rfc3339(i.expires));
            let online = st.conns.contains_key(u);
            let data = st.user(u);
            let last_call = data.history.iter().map(|e| e.started).max().map(rfc3339);
            let devices: Vec<Value> =
                data.push.iter().map(|p| json!({"platform": p.platform, "version": p.version, "registered": p.registered})).collect();
            // Not accounts deleted since.
            let contacts: Vec<&String> = data.contacts.iter().filter(|c| desc.users.as_ref().is_some_and(|us| us.contains_key(*c))).collect();
            json!({
                "username": u, "name": data.name, "avatar": data.avatar, "admin": is_admin(&desc, d),
                "password": !d.password.kind.is_empty(), "invite": invite, "online": online,
                "seen": data.seen, "lastCall": last_call, "devices": devices, "contacts": contacts,
                "settings": data.settings(),
            })
        })
        .collect();
    Ok(reply(StatusCode::OK, json!(list)))
}

/// About three months: family members often get to it late.
const INVITE_DAYS: i64 = 90;

fn new_invite(st: &mut State, user: &str) -> store::Invite {
    let i = store::Invite {
        code: random(16),
        expires: now() + time::Duration::days(INVITE_DAYS),
    };
    st.invites.insert(user.to_owned(), i.clone());
    st.save_invites();
    i
}

/// The first administrator's username, on a new server.
const FIRST_ADMIN: &str = "admin";

/// A new server, so that nothing needs editing by hand (even in a container): without a
/// config.json, makes one that lets the back office add accounts (`writableGroups`); until an
/// administrator has a password, makes the account `admin` and logs an invite link for it.
/// Returns that invite's code.
pub fn first_run(data_dir: &Path) -> Option<String> {
    let file = data_dir.join("config.json");
    if !file.exists() {
        match fs::create_dir_all(data_dir)
            .and_then(|()| fs::write(&file, "{\"writableGroups\": true}\n"))
        {
            Ok(()) => log::info!(
                "Calls: created {} (the back office may add accounts)",
                file.display()
            ),
            Err(e) => log::info!("Calls: create {}: {e}", file.display()),
        }
    }
    let group = settings().group;
    let desc = config::store().description(&group).ok()?;
    let users = desc.users.clone().unwrap_or_default();
    if users
        .values()
        .any(|u| is_admin(&desc, u) && !u.password.kind.is_empty())
    {
        return None;
    }
    match users.get(FIRST_ADMIN) {
        Some(u) if !is_admin(&desc, u) => {
            log::info!(
                "Calls: no administrator yet; give an account the \"admin\" permission in the group {group}"
            );
            return None;
        }
        Some(_) => {}
        None => {
            let admin = UserDescription {
                password: Password::default(),
                permissions: Permissions::List(vec!["admin".into()]),
            };
            if let Err(e) =
                config::store().set_user(&group, UserRef::Named(FIRST_ADMIN), "", &admin)
            {
                log::info!("Calls: create the account {FIRST_ADMIN}: {e}");
                return None;
            }
        }
    }
    let i = new_invite(&mut lock(), FIRST_ADMIN);
    // Never the server's address in the log, even the one in its settings.
    let base = "https://<this server's address>";
    log::info!(
        "Calls: no administrator yet. Within {INVITE_DAYS} days, open {base}/invite/{FIRST_ADMIN}?code={} to choose the \
         password of the account {FIRST_ADMIN}; the back office is then at {base}/admin/",
        i.code
    );
    Some(i.code)
}

fn invite_reply(code: StatusCode, i: &store::Invite) -> Response {
    reply(code, json!({"code": i.code, "expires": rfc3339(i.expires)}))
}

#[derive(Deserialize)]
struct NewAccount {
    username: String,
    #[serde(default)]
    name: String,
}

/// Creates an account without a password, and its invite (`POST claim` chooses the password).
pub(super) async fn create(Sender(who): Sender, headers: HeaderMap, body: Bytes) -> AdminResult {
    check(&headers, who).await?;
    let n: NewAccount = parse(&body).map_err(fail)?;
    if !super::new_username(&n.username) {
        return Err(fail(err(StatusCode::BAD_REQUEST, "invalid username")));
    }
    if !config::writable_groups() {
        return Err(fail(err(
            StatusCode::FORBIDDEN,
            "the server's groups are not writable",
        )));
    }
    let name = clean_name(&n.name).ok_or_else(|| {
        fail(err(
            StatusCode::BAD_REQUEST,
            "the name can have at most 64 characters, without control characters",
        ))
    })?;
    // The username too: until they choose a name, it is what others see.
    if name_taken(&mut lock(), &n.username, &n.username) {
        return Err(fail(err(StatusCode::CONFLICT, "this username is taken")));
    }
    if name_taken(&mut lock(), &n.username, &name) {
        return Err(fail(err(StatusCode::CONFLICT, "this name is taken")));
    }
    let (g, u) = (settings().group, n.username.clone());
    change_accounts(move |store| {
        store.set_user(&g, UserRef::Named(&u), "", &UserDescription::default())
    })
    .await
    .map_err(fail)?
    .map_err(|e| match e {
        ConfError::TagMismatch => fail(err(StatusCode::CONFLICT, "this username is taken")),
        e => fail(internal(e)),
    })?;
    log::info!("Calls: an administrator added an account");
    let i = {
        let mut st = lock();
        st.forget(&n.username); // a deleted account's leftovers never reach a new one
        if !name.is_empty() {
            st.user(&n.username).name = name;
            st.save_user(&n.username);
        }
        new_invite(&mut st, &n.username)
    };
    // On disk before the answer: after a crash, the account would find a deleted one's file.
    blocking(store::written).await.map_err(fail)?;
    Ok(invite_reply(StatusCode::CREATED, &i))
}

#[derive(Deserialize, Default)]
struct InviteOptions {
    /// For an account with a password: remove it (signing it out everywhere) and make a new link.
    #[serde(default)]
    reset: bool,
}

/// The invite code of an account without a password (its current one, or a new one valid for
/// 90 days); with `reset`, a new code for an account that has one, whose password goes.
pub(super) async fn invite(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    check(&headers, who).await?;
    let o: InviteOptions = if body.is_empty() {
        InviteOptions::default()
    } else {
        parse(&body).map_err(fail)?
    };
    let group = settings().group;
    let Some(account) = account(&group, &user) else {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    };
    let has_password = !account.password.kind.is_empty();
    if has_password && !o.reset {
        return Err(fail(err(
            StatusCode::CONFLICT,
            "this account has a password",
        )));
    }
    let i = {
        let mut st = lock();
        match st.invites.get(&user) {
            Some(i) if i.expires > now() && !has_password => i.clone(),
            _ => new_invite(&mut st, &user),
        }
    };
    if has_password {
        // The new invite replaces a sign-in link on the disk before the password goes: after a
        // crash, the link's code would choose the password.
        blocking(store::written).await.map_err(fail)?;
        let (g, u) = (group.clone(), user.clone());
        change_accounts(move |store| {
            store.set_password(&g, UserRef::Named(&u), Password::default())
        })
        .await
        .map_err(fail)?
        .map_err(|e| fail(internal(e)))?;
        lock().revoke(|_, s| s.username == user);
        super::out_of_calls(lock(), &user);
        log::info!("Calls: an administrator reset an account's password");
    }
    Ok(invite_reply(StatusCode::OK, &i))
}

#[derive(Deserialize)]
struct NewPassword {
    password: String,
}

/// Sets an account's password. Its phones stay signed in (a reset, `POST admin/invites` with
/// `reset`, signs them out); a pending invite or sign-in link stops working: with a password, an
/// invite's code would sign in like a sign-in link.
pub(super) async fn set_password(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    check(&headers, who).await?;
    let p: NewPassword = parse(&body).map_err(fail)?;
    check_password(&p.password).map_err(fail)?;
    if !config::writable_groups() {
        return Err(fail(err(
            StatusCode::FORBIDDEN,
            "the server's groups are not writable",
        )));
    }
    let group = settings().group;
    let Some(old) = account(&group, &user).map(|a| fingerprint(&a.password)) else {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    };
    let pw = hash_password(p.password).await.map_err(fail)?;
    // The invite or link goes first, and from the disk: after a crash, an invite's code would sign
    // in with the password set.
    {
        let mut st = lock();
        if st.invites.remove(&user).is_some() {
            st.save_invites();
        }
    }
    // Whole: a request dropped while it waits would leave the invite gone and no password, or the
    // password set and the phones signed out.
    whole(async move {
        blocking(store::written).await.map_err(fail)?;
        let (g, u, pp) = (group, user.clone(), pw.clone());
        change_accounts(move |store| store.set_password(&g, UserRef::Named(&u), pp))
            .await
            .map_err(fail)?
            .map_err(|e| match e {
                ConfError::NotFound => fail(err(StatusCode::NOT_FOUND, "no such user")),
                e => fail(internal(e)),
            })?;
        let mut st = lock();
        // Only the sessions that were valid: not those a change elsewhere (galenectl, the file) ended.
        let new = fingerprint(&pw);
        for s in st
            .sessions
            .values_mut()
            .filter(|s| s.username == user && s.password == old)
        {
            s.password.clone_from(&new);
        }
        st.save_sessions();
        log::info!("Calls: an administrator set an account's password");
        Ok(StatusCode::NO_CONTENT.into_response())
    })
    .await
    .map_err(fail)?
}

const SIGN_IN_HOURS: i64 = 24;

/// A link that signs an account with a password in once, without it (`POST sign-in`): kept with
/// the invites, which only accounts without a password have. Replaces an earlier link.
pub(super) async fn sign_in_link(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
) -> AdminResult {
    check(&headers, who).await?;
    let Some(account) = account(&settings().group, &user) else {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    };
    if account.password.kind.is_empty() {
        return Err(fail(err(
            StatusCode::CONFLICT,
            "this account has no password yet: send an invite",
        )));
    }
    let i = store::Invite {
        code: random(16),
        expires: now() + time::Duration::hours(SIGN_IN_HOURS),
    };
    {
        let mut st = lock();
        st.invites.insert(user.clone(), i.clone());
        st.save_invites();
    }
    // The earlier link gone from the disk before the answer: after a crash it would work again.
    blocking(store::written).await.map_err(fail)?;
    log::info!("Calls: an administrator made a sign-in link for an account");
    Ok(invite_reply(StatusCode::OK, &i))
}

/// Sets an account's name, as the user can (`PUT name`).
pub(super) async fn set_name(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    rename(&user, &body).map_err(fail)
}

/// The server's name, which the apps show in their settings (`GET me`). Required: the back office
/// asks for one until it has it.
pub(super) async fn server(Sender(who): Sender, headers: HeaderMap) -> AdminResult {
    check(&headers, who).await?;
    Ok(reply(
        StatusCode::OK,
        json!({"name": lock().server_name, "version": env!("CARGO_PKG_VERSION")}),
    ))
}

#[derive(Deserialize)]
struct ServerName {
    name: String,
}

/// Renames the server; every open app gets a `server` event.
pub(super) async fn set_server(
    Sender(who): Sender,
    headers: HeaderMap,
    body: Bytes,
) -> AdminResult {
    check(&headers, who).await?;
    let n: ServerName = parse(&body).map_err(fail)?;
    let name = clean_name(&n.name)
        .filter(|n| !n.is_empty())
        .ok_or_else(|| {
            fail(err(
                StatusCode::BAD_REQUEST,
                "the server's name needs 1 to 64 characters, without control characters",
            ))
        })?;
    let mut st = lock();
    st.server_name = name;
    st.save_server();
    st.emit_all(&json!({"type": "server", "name": st.server_name}));
    log::info!("Calls: the server's name changed");
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Setting up someone's phone from here: what they could do in the app themselves.
async fn existing(headers: &HeaderMap, who: Option<IpAddr>, user: &str) -> Result<(), Response> {
    check(headers, who).await?;
    if account(&settings().group, user).is_none() {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    }
    Ok(())
}

pub(super) async fn set_settings(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    change_settings(&user, &body).map_err(fail)
}

pub(super) async fn set_avatar(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    store_avatar(&user, body).await.map_err(fail)
}

pub(super) async fn del_avatar(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    remove_avatar(&user).map_err(fail)
}

pub(super) async fn add_contact(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath((user, contact)): UrlPath<(String, String)>,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    add_contact_of(&user, &contact).map_err(fail)
}

pub(super) async fn del_contact(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath((user, contact)): UrlPath<(String, String)>,
) -> AdminResult {
    existing(&headers, who, &user).await?;
    del_contact_of(&user, &contact).map_err(fail)
}

#[derive(Deserialize)]
struct Role {
    admin: bool,
}

/// Gives or takes the `admin` permission; an administrator keeps their own.
pub(super) async fn set_role(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
    body: Bytes,
) -> AdminResult {
    let by = check(&headers, who).await?;
    let r: Role = parse(&body).map_err(fail)?;
    if !r.admin && by.is(&user) {
        return Err(fail(err(
            StatusCode::CONFLICT,
            "you can't remove your own admin role",
        )));
    }
    let (g, u) = (settings().group, user.clone());
    change_accounts(move |store| {
        let desc = store.description(&g)?;
        let old = desc
            .users
            .as_ref()
            .and_then(|us| us.get(&u))
            .ok_or(ConfError::NotFound)?;
        let mut perms = old.permissions.permissions(Some(&desc));
        perms.retain(|p| p != "admin");
        if r.admin {
            perms.push("admin".into());
        }
        let permissions = if perms.is_empty() {
            Permissions::Unset
        } else {
            Permissions::List(perms)
        };
        let etag = store.user_tag(&g, UserRef::Named(&u))?;
        store.set_user(
            &g,
            UserRef::Named(&u),
            &etag,
            &UserDescription {
                password: Password::default(),
                permissions,
            },
        )
    })
    .await
    .map_err(fail)?
    .map_err(|e| match e {
        ConfError::NotFound => fail(err(StatusCode::NOT_FOUND, "no such user")),
        ConfError::TagMismatch => fail(err(
            StatusCode::CONFLICT,
            "the account changed meanwhile; try again",
        )),
        e => fail(internal(e)),
    })?;
    log::info!(
        "Calls: an administrator made an account {}",
        if r.admin { "an admin" } else { "a user" }
    );
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Deletes an account with its sessions, data and picture; an administrator keeps their own.
pub(super) async fn delete_account(
    Sender(who): Sender,
    headers: HeaderMap,
    UrlPath(user): UrlPath<String>,
) -> AdminResult {
    let by = check(&headers, who).await?;
    if by.is(&user) {
        return Err(fail(err(
            StatusCode::CONFLICT,
            "you can't delete your own account",
        )));
    }
    let (g, u) = (settings().group, user.clone());
    change_accounts(move |store| {
        let etag = store.user_tag(&g, UserRef::Named(&u))?;
        store.delete_user(&g, UserRef::Named(&u), &etag)
    })
    .await
    .map_err(fail)?
    .map_err(|e| match e {
        ConfError::NotFound => fail(err(StatusCode::NOT_FOUND, "no such user")),
        ConfError::TagMismatch => fail(err(
            StatusCode::CONFLICT,
            "the account changed meanwhile; try again",
        )),
        e => fail(internal(e)),
    })?;
    super::out_of_calls(lock(), &user);
    {
        let mut st = lock();
        st.revoke(|_, s| s.username == user);
        if st.invites.remove(&user).is_some() {
            st.save_invites();
        }
        st.forget(&user);
    }
    // Its data gone from the disk before the answer (see `create`).
    blocking(store::written).await.map_err(fail)?;
    log::info!("Calls: an administrator deleted an account");
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A connection's tracks in one: total bitrate (bit/s), worst loss (0..1), jitter and
/// round-trip time (ms, 0 if not measured).
fn summary(conns: Option<&Value>) -> Value {
    let tracks: Vec<&Value> = conns
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|c| c["tracks"].as_array())
        .flatten()
        .collect();
    if tracks.is_empty() {
        return Value::Null;
    }
    let sum = |k: &str| tracks.iter().filter_map(|t| t[k].as_f64()).sum::<f64>();
    let max = |k: &str| {
        tracks
            .iter()
            .filter_map(|t| t[k].as_f64())
            .fold(0.0, f64::max)
    };
    // Video first: "video/AV1", "audio/opus" → ["AV1", "opus"].
    let mut codecs: Vec<&str> = tracks.iter().filter_map(|t| t["codec"].as_str()).collect();
    codecs.sort_by_key(|c| !c.starts_with("video/"));
    codecs.dedup();
    let codecs: Vec<&str> = codecs
        .iter()
        .map(|c| c.split_once('/').map_or(*c, |(_, n)| n))
        .collect();
    json!({"bitrate": sum("bitrate"), "loss": max("loss"), "jitter": max("jitter"), "rtt": max("rtt"), "codecs": codecs})
}

/// What the server receives from someone in a call (`up`) and sends them (`down`).
struct Flow {
    user: String,
    up: Value,
    down: Value,
}

/// For each person in a call's group, what the server receives from them and sends them.
async fn flows(group: &str) -> Vec<Flow> {
    let mut out = vec![];
    for c in group::get(group)
        .map(|g| g.clients(None))
        .unwrap_or_default()
    {
        let Some(rx) = c.stats() else { continue };
        let Ok(Ok(v)) = tokio_time::timeout(Duration::from_secs(2), rx).await else {
            continue;
        };
        out.push(Flow {
            user: c.username(),
            up: summary(v.get("up")),
            down: summary(v.get("down")),
        });
    }
    out
}

/// Adds what the server sees now of each person in an answered call to its quality record.
pub(super) async fn sample(id: &str, group: &str) {
    let flows = flows(group).await;
    let mut st = lock();
    let Some(c) = st.calls.get_mut(id) else {
        return;
    };
    for f in flows
        .into_iter()
        .filter(|f| !(f.up.is_null() && f.down.is_null()))
    {
        let i = c
            .quality
            .iter()
            .position(|q| q.user == f.user)
            .unwrap_or_else(|| {
                c.quality.push(store::Quality::new(f.user));
                c.quality.len() - 1
            });
        c.quality[i].add(&f.up, &f.down);
    }
}

/// Logs a finished call (or a busy attempt) for `GET admin/history`.
pub(super) fn log(st: &mut State, id: &str, c: &Call, status: Status, ended: OffsetDateTime) {
    // Those still ringing when it ended missed it.
    let added: Vec<Value> = c
        .added
        .iter()
        .map(|a| json!({"username": a.user, "by": a.by, "state": if a.state == AddedState::Ringing { AddedState::Missed } else { a.state }}))
        .collect();
    let quality: Vec<Value> = c.quality.iter().map(store::Quality::json).collect();
    st.log_call(json!({
        "id": id, "caller": c.caller, "callee": c.callee, "added": added, "video": c.video,
        "started": rfc3339(c.started), "answered": c.answered.map(rfc3339), "ended": rfc3339(ended),
        "status": status, "quality": quality,
    }));
}

/// Past calls, newest first; `?limit=` (default 100).
pub(super) async fn past_calls(
    Sender(who): Sender,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> AdminResult {
    check(&headers, who).await?;
    let limit = match q.get("limit") {
        Some(n) => n
            .parse()
            .map_err(|_| fail(err(StatusCode::BAD_REQUEST, "bad limit")))?,
        None => 100,
    };
    let list: Vec<Value> = lock().log.iter().take(limit).cloned().collect();
    Ok(reply(StatusCode::OK, json!(list)))
}

/// The calls ringing or going on; for each person in one, what the server receives from them
/// (`up`) and sends them (`down`).
pub(super) async fn calls(Sender(who): Sender, headers: HeaderMap) -> AdminResult {
    check(&headers, who).await?;
    type Row = (
        String,
        String,
        String,
        String,
        bool,
        Option<OffsetDateTime>,
        Vec<Value>,
    );
    let list: Vec<Row> = lock()
        .calls
        .iter()
        .map(|(id, c)| {
            let added = c
                .added
                .iter()
                .filter(|a| matches!(a.state, AddedState::Joined | AddedState::Ringing))
                .map(|a| json!({"username": a.user, "state": a.state}))
                .collect();
            (
                id.clone(),
                c.group.clone(),
                c.caller.clone(),
                c.callee.clone(),
                c.video,
                c.answered,
                added,
            )
        })
        .collect();
    let mut out = vec![];
    for (id, group, caller, callee, video, answered, added) in list {
        let people: Vec<Value> = flows(&group)
            .await
            .into_iter()
            .map(|f| json!({"username": f.user, "up": f.up, "down": f.down}))
            .collect();
        out.push(json!({
            "id": id, "caller": caller, "callee": callee, "video": video, "added": added,
            "answered": answered.map(rfc3339), "people": people,
        }));
    }
    Ok(reply(StatusCode::OK, json!(out)))
}
