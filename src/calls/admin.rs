//! The back office (web/admin/): accounts and the calls going on, for the calls group's
//! administrators.  An administrator is an account with Galène's `admin` permission in the
//! calls group, signed in with a calls session; the admin API's credentials (Basic) work too.

use super::*;
use galene_config::Permissions;

type AdminResult = Result<Response, Response>;

fn fail(e: ApiError) -> Response {
    e.into_response()
}

fn rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339).unwrap_or_default()
}

fn is_admin(desc: &galene_config::Description, user: &UserDescription) -> bool {
    user.permissions.permissions(Some(desc)).iter().any(|p| p == "admin")
}

/// The administrator's username for a calls session, `None` for the admin API's credentials.
async fn check(headers: &HeaderMap) -> Result<Option<String>, Response> {
    let group = settings().group;
    let token = galene::web::bearer(headers);
    if token.is_empty() {
        return galene::api::check_admin(headers, &group, "").await.map(|_| None);
    }
    let a = session_auth(&token).map_err(fail)?;
    let admin = config::store()
        .get_description(&group)
        .ok()
        .is_some_and(|d| d.users.as_ref().and_then(|u| u.get(&a.user)).is_some_and(|u| is_admin(&d, u)));
    if !admin {
        return Err(fail(err(StatusCode::FORBIDDEN, "this account is not an administrator")));
    }
    Ok(Some(a.user))
}

/// Every account: its profile, role, whether it has a password (else a pending invite's
/// expiry), presence, last call and how many phones get its calls.
pub(super) async fn accounts(headers: HeaderMap) -> AdminResult {
    check(&headers).await?;
    let desc = config::store().get_description(&settings().group).map_err(|e| fail(internal(e)))?;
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
            json!({
                "username": u, "name": data.name, "avatar": data.avatar, "admin": is_admin(&desc, d),
                "password": !d.password.kind.is_empty(), "invite": invite, "online": online,
                "seen": data.seen, "lastCall": last_call, "devices": data.push.len(),
            })
        })
        .collect();
    Ok(reply(StatusCode::OK, json!(list)))
}

const INVITE_DAYS: i64 = 7;

fn new_invite(st: &mut State, user: &str) -> store::Invite {
    let i = store::Invite { code: random(16), expires: now() + time::Duration::days(INVITE_DAYS) };
    st.invites.insert(user.to_owned(), i.clone());
    st.save_invites();
    i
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
pub(super) async fn create(headers: HeaderMap, body: Bytes) -> AdminResult {
    let by = check(&headers).await?;
    let n: NewAccount = parse(&body).map_err(fail)?;
    if !valid_username(&n.username) {
        return Err(fail(err(StatusCode::BAD_REQUEST, "invalid username")));
    }
    if !config::writable_groups() {
        return Err(fail(err(StatusCode::FORBIDDEN, "the server's groups are not writable")));
    }
    let name = clean_name(&n.name)
        .ok_or_else(|| fail(err(StatusCode::BAD_REQUEST, "the name can have at most 64 characters, without control characters")))?;
    let (g, u) = (settings().group, n.username.clone());
    blocking(move || config::store().update_user(&g, &u, false, "", &UserDescription::default()))
        .await
        .map_err(fail)?
        .map_err(|e| match e {
            ConfError::TagMismatch => fail(err(StatusCode::CONFLICT, "this username is taken")),
            e => fail(internal(e)),
        })?;
    log::info!("Calls: {} added {}", by.as_deref().unwrap_or("the admin"), n.username);
    let mut st = lock();
    st.forget(&n.username); // a deleted account's leftovers never reach a new one
    if !name.is_empty() {
        st.user(&n.username).name = name;
        st.save_user(&n.username);
    }
    let i = new_invite(&mut st, &n.username);
    Ok(invite_reply(StatusCode::CREATED, &i))
}

#[derive(Deserialize, Default)]
struct InviteOptions {
    /// For an account with a password: remove it (signing it out everywhere) and make a new link.
    #[serde(default)]
    reset: bool,
}

/// The invite code of an account without a password (its current one, or a new one valid for
/// 7 days); with `reset`, a new code for an account that has one, whose password goes.
pub(super) async fn invite(headers: HeaderMap, UrlPath(user): UrlPath<String>, body: Bytes) -> AdminResult {
    let by = check(&headers).await?;
    let o: InviteOptions = if body.is_empty() { InviteOptions::default() } else { parse(&body).map_err(fail)? };
    let group = settings().group;
    let Some(account) = account(&group, &user) else {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    };
    let has_password = !account.password.kind.is_empty();
    if has_password && !o.reset {
        return Err(fail(err(StatusCode::CONFLICT, "this account has a password")));
    }
    if has_password {
        let (g, u) = (group.clone(), user.clone());
        blocking(move || config::store().set_user_password(&g, &u, false, Password::default()))
            .await
            .map_err(fail)?
            .map_err(|e| fail(internal(e)))?;
        lock().revoke(|_, s| s.username == user);
        log::info!("Calls: {} reset the password of {user}", by.as_deref().unwrap_or("the admin"));
    }
    let mut st = lock();
    let i = match st.invites.get(&user) {
        Some(i) if i.expires > now() && !has_password => i.clone(),
        _ => new_invite(&mut st, &user),
    };
    Ok(invite_reply(StatusCode::OK, &i))
}

/// Sets an account's name, as the user can (`PUT name`).
pub(super) async fn set_name(headers: HeaderMap, UrlPath(user): UrlPath<String>, body: Bytes) -> AdminResult {
    check(&headers).await?;
    if account(&settings().group, &user).is_none() {
        return Err(fail(err(StatusCode::NOT_FOUND, "no such user")));
    }
    rename(&user, &body).map_err(fail)
}

#[derive(Deserialize)]
struct Role {
    admin: bool,
}

/// Gives or takes the `admin` permission; an administrator keeps their own.
pub(super) async fn set_role(headers: HeaderMap, UrlPath(user): UrlPath<String>, body: Bytes) -> AdminResult {
    let by = check(&headers).await?;
    let r: Role = parse(&body).map_err(fail)?;
    if !r.admin && by.as_deref() == Some(user.as_str()) {
        return Err(fail(err(StatusCode::CONFLICT, "you can't remove your own admin role")));
    }
    let (g, u) = (settings().group, user.clone());
    blocking(move || {
        let store = config::store();
        let desc = store.get_description(&g)?;
        let old = desc.users.as_ref().and_then(|us| us.get(&u)).ok_or(ConfError::NotFound)?;
        let mut perms = old.permissions.permissions(Some(&desc));
        perms.retain(|p| p != "admin");
        if r.admin {
            perms.push("admin".into());
        }
        let permissions = if perms.is_empty() { Permissions::Unset } else { Permissions::List(perms) };
        let etag = store.get_user_tag(&g, &u, false)?;
        store.update_user(&g, &u, false, &etag, &UserDescription { password: Password::default(), permissions })
    })
    .await
    .map_err(fail)?
    .map_err(|e| match e {
        ConfError::NotFound => fail(err(StatusCode::NOT_FOUND, "no such user")),
        ConfError::TagMismatch => fail(err(StatusCode::CONFLICT, "the account changed meanwhile; try again")),
        e => fail(internal(e)),
    })?;
    log::info!("Calls: {} made {user} {}", by.as_deref().unwrap_or("the admin"), if r.admin { "an admin" } else { "a user" });
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Deletes an account with its sessions, data and picture; an administrator keeps their own.
pub(super) async fn delete_account(headers: HeaderMap, UrlPath(user): UrlPath<String>) -> AdminResult {
    let by = check(&headers).await?;
    if by.as_deref() == Some(user.as_str()) {
        return Err(fail(err(StatusCode::CONFLICT, "you can't delete your own account")));
    }
    let (g, u) = (settings().group, user.clone());
    blocking(move || {
        let store = config::store();
        let etag = store.get_user_tag(&g, &u, false)?;
        store.delete_user(&g, &u, false, &etag)
    })
    .await
    .map_err(fail)?
    .map_err(|e| match e {
        ConfError::NotFound => fail(err(StatusCode::NOT_FOUND, "no such user")),
        ConfError::TagMismatch => fail(err(StatusCode::CONFLICT, "the account changed meanwhile; try again")),
        e => fail(internal(e)),
    })?;
    let mut st = lock();
    st.revoke(|_, s| s.username == user);
    if st.invites.remove(&user).is_some() {
        st.save_invites();
    }
    st.forget(&user);
    log::info!("Calls: {} deleted {user}", by.as_deref().unwrap_or("the admin"));
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A connection's tracks in one: total bitrate (bit/s), worst loss (0..1) and jitter (ms).
fn summary(conns: Option<&Value>) -> Value {
    let tracks: Vec<&Value> =
        conns.and_then(Value::as_array).into_iter().flatten().filter_map(|c| c["tracks"].as_array()).flatten().collect();
    if tracks.is_empty() {
        return Value::Null;
    }
    let sum = |k: &str| tracks.iter().filter_map(|t| t[k].as_f64()).sum::<f64>();
    let max = |k: &str| tracks.iter().filter_map(|t| t[k].as_f64()).fold(0.0, f64::max);
    // Video first: "video/AV1", "audio/opus" → ["AV1", "opus"].
    let mut codecs: Vec<&str> = tracks.iter().filter_map(|t| t["codec"].as_str()).collect();
    codecs.sort_by_key(|c| !c.starts_with("video/"));
    codecs.dedup();
    let codecs: Vec<&str> = codecs.iter().map(|c| c.split_once('/').map_or(*c, |(_, n)| n)).collect();
    json!({"bitrate": sum("bitrate"), "loss": max("loss"), "jitter": max("jitter"), "codecs": codecs})
}

/// The calls ringing or going on; for each person in one, what the server receives from them
/// (`up`) and sends them (`down`).
pub(super) async fn calls(headers: HeaderMap) -> AdminResult {
    check(&headers).await?;
    type Row = (String, String, String, String, bool, Option<OffsetDateTime>, Vec<Value>);
    let list: Vec<Row> = lock()
        .calls
        .iter()
        .map(|(id, c)| {
            let added = c
                .added
                .iter()
                .filter(|a| a.state == "joined" || a.state == "ringing")
                .map(|a| json!({"username": a.user, "state": a.state}))
                .collect();
            (id.clone(), c.group.clone(), c.caller.clone(), c.callee.clone(), c.video, c.answered, added)
        })
        .collect();
    let mut out = vec![];
    for (id, group, caller, callee, video, answered, added) in list {
        let mut people = vec![];
        for c in galene::group::get(&group).map(|g| g.get_clients(None)).unwrap_or_default() {
            let Some(rx) = c.stats() else { continue };
            let Ok(Ok(v)) = tokio::time::timeout(Duration::from_secs(2), rx).await else { continue };
            people.push(json!({"username": c.username(), "up": summary(v.get("up")), "down": summary(v.get("down"))}));
        }
        out.push(json!({
            "id": id, "caller": caller, "callee": callee, "video": video, "added": added,
            "answered": answered.map(rfc3339), "people": people,
        }));
    }
    Ok(reply(StatusCode::OK, json!(out)))
}
