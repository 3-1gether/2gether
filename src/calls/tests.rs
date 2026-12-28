//! Tests of the calls API: through the router (as the browser and the app use it), with
//! event sockets attached directly (connect/disconnect), Galène joins through the group
//! registry, and FCM against a local mock.

use std::collections::HashMap;
use std::fs::{self, File};
use std::net::SocketAddr;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Barrier};
use std::time::SystemTime;
use std::{env, thread};

use axum::body::{self, Body};
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request as HttpRequest};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use galene_config::{ClientCredentials, Grant, throttle};
use rsa::pkcs1v15::{Signature, VerifyingKey};
use serde_json::Map;
use time::format_description::well_known::Rfc3339;
use tokio::net::TcpListener;
use tokio::sync::mpsc::{self, UnboundedReceiver};
use tokio::sync::oneshot;
use tokio::task::JoinSet;
use tokio::time as tokio_time; // `time` is the time crate
use tower::ServiceExt;
use url::form_urlencoded;

use galene::group::{ChatEntry, Client, Group, JoinError};
use galene::media::{UpConn, UpTrack};
use galene::{config, group, web};

use super::*;

/// A throwaway key for the FCM mock test; it signs nothing anywhere else.
const TEST_KEY: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDKZI/zstBvcz2F\nOZBvewO5NgLtL+KaxoKdRX4i/uVEjihhk08WqWRCq5PBMLmY2rahF6sl+i0KUPRJ\n0pVf6sAxbi0HXOTIijeFl46asA/6X4uh3S81ilfe1fX9WRlNkIUVbRKTbc0jlrAC\nyITFbZlpkHSJ/+DTJKJlaukTeuJNmaQabFf6fhjsIh1SbaB2Lb68Cg03RSDA6U5j\n4sT0NTShoWjksCpCimI1FETIQ97S7b/ecsNLk4e/9IzTKJXC5ELgWxE/w2pnqRRu\nPZcNI7dkGpGMdbYdD5SMTFZzjfsD6fDR1bv0Rie6fhFV7Qj2rEx9h1QyEgD4yJRH\nbCGce2gNAgMBAAECggEAHt2AMIeMDvsRnkAdnUqy0iuA/cAIPFdasvZWmqqpty9A\nzESlUozpq9szsMon+74bDO0pniSNet3Gq31wZ0zLG560QkOx5j1h4z8uMbv469Nn\nXXt4SB99cA/MMGNGnxQTn6VfKFmd57gCxqHi0aL5uuYbR7JcjIaxN2s6+UwLuA6Z\nAGqMOi7f9ZLOYiyn4682pq8amJRGjuKZgMIfH9jrMNlm+dvTn2euQUlvZ/eq48y0\neRPBKsAlftOaF8PDsp9UmDJpPeeuPIXyHH26glPpTYzNlKLdUe3YhhfQC6bqzeNu\nCA4xOTSRC78xMV0m8HhJSH0uFDuCOzdjBvW6sL+y1wKBgQD6Z8136tEwSkhU7Vc7\naVcXbZ5tUB/rrMIwQa92iPA9NMZ3EPwakY96t7KXRwH3r+dXYHx+g1/ttW7hcLTW\nEklr0wKmAesn2q0l7aeIsiu/EwOMPRXiV351ynJapUSc0UD0ToiSuBxUSN4L4dnK\nxTfnv/Jj+weacHaPNcwZpeoVWwKBgQDO6iaTM0N6PKE9pNO+x8fAFzCdiq6Io/wT\ne1WRc6654WjnAtnkzrKNnFtfKq4P4Hop/86I9CxFESqgUp0NbnfytvLstnNgENP1\nGXsSVj6v6B7ky2YuPvkw/vvUPummND3/lkNOKQw/gGyGld03DnkMfjNfXpy1iIxC\njzRVM/estwKBgFlrNgFLljYDYL8LHip2HIaeO4PXp/5168Zlvm26yudgcDrWkuA9\n+Jme/aRt0/MKGremGe7npRryvky8/aawUw2xBXIYn0vVGB3CNyBmV57dAFhU+/qe\nuecAS0O5Xr4NL3/Oh5C1NFCY0Mo3dZmmQad9cOZpHzb0UDIlyOOjzuqfAoGAXBO+\nzsqFQKQybKgowkFNFqI7NCA+wveWeWTtEykTnAw/Dm4qYLPKqVHnJ1Zq1w3hz0bS\ntgdSm/mjqmyZDx0Vq6DWQZh/h0R1ziBksChJBSaaeN46vmGvqqoNjsngV+HvpQlN\nMj76AFg58zpFkvaRz4lpewszWWVGZWgsta3GjckCgYEApHzQHVBvfnxY04UuMPl+\nTcO6T8Xz6c5wJqg+X0dmpq4XLWDvO9VWeLjowNx42S3+hk0LyUo6m1XGGTI45ATu\n0kcrneaM83+u7vDpMKRRkMSnjegHWYGyGzkKzehukWBtTzhYqQw/Ne5b+VcYDBTw\ni5OMpqgxzemqLm3GIpwjPsY=\n-----END PRIVATE KEY-----\n";

struct Env {
    _groups: tempfile::TempDir,
    data: tempfile::TempDir,
}

/// The writer done before the directories go: it would make them again.
impl Drop for Env {
    fn drop(&mut self) {
        store::write_changes();
    }
}

/// Every change on disk, for a test that looks at the files.
fn flush() {
    assert!(super::flush(Duration::from_secs(10)), "flushed");
}

/// A clean server: accounts alice, bob and carol in the calls group.
fn setup(registration: bool) -> Env {
    galene::set_app(crate::app()); // its routes in galene::web::router()
    galene::init_test_server(true, &env::temp_dir());
    let (groups, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let config = r#"{"writableGroups": true, "users": {"root": {"password": "root-pw", "permissions": "admin"}}}"#;
    fs::write(data.path().join("config.json"), config).unwrap();
    fs::write(
        data.path().join("calls.json"),
        json!({"registration": registration}).to_string(),
    )
    .unwrap();
    let users = r#"{"auto-subgroups": true, "users": {
        "alice": {"password": "alice-pw"}, "bob": {"password": "bob-pw-1"}, "carol": {"password": "carol-pw"}}}"#;
    fs::write(groups.path().join("calls.json"), users).unwrap();
    config::init(groups.path(), data.path());
    init(data.path(), groups.path());
    Env {
        _groups: groups,
        data,
    }
}

async fn api(method: &str, path: &str, session: &str, body: Value) -> (StatusCode, Value) {
    api_via("localhost", method, path, session, body).await
}

/// A request to the server under another address.
async fn api_via(
    host: &str,
    method: &str,
    path: &str,
    session: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut r = HttpRequest::builder()
        .method(method)
        .uri(format!("http://{host}/calls-api/v1/{path}"));
    if !session.is_empty() {
        r = r.header("Authorization", format!("Bearer {session}"));
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let res = web::router().oneshot(r.body(body).unwrap()).await.unwrap();
    let code = res.status();
    let bytes = body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn login(user: &str, pw: &str) -> String {
    let (code, v) = api(
        "POST",
        "login",
        "",
        json!({"username": user, "password": pw}),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["username"], user);
    v["session"].as_str().unwrap().to_owned()
}

async fn history(session: &str) -> Vec<Value> {
    let (code, v) = api("GET", "calls", session, Value::Null).await;
    assert_eq!(code, StatusCode::OK);
    v.as_array().unwrap().clone()
}

/// A made-up JPEG that says it is `w` × `h`: a frame header, `n` bytes of filler, the end marker.
fn jpeg_sized(w: u16, h: u16, n: usize) -> Vec<u8> {
    let (w, h) = (w.to_be_bytes(), h.to_be_bytes());
    let frame = [0xff, 0xc0, 0, 11, 8, h[0], h[1], w[0], w[1], 1, 1, 0x11, 0];
    [&[0xff, 0xd8][..], &frame, &vec![7; n], &[0xff, 0xd9]].concat()
}

fn jpeg(n: usize) -> Vec<u8> {
    jpeg_sized(64, 64, n)
}

/// An event socket, minus the socket.
struct Events {
    rx: UnboundedReceiver<ToSocket>,
    user: String,
    id: u64,
}

fn listen(session: &str) -> Events {
    let a = session_auth(session).unwrap();
    let (tx, rx) = mpsc::unbounded_channel();
    let id = connect(&a, tx);
    Events {
        rx,
        user: a.user,
        id,
    }
}

impl Events {
    fn pending(&mut self) -> Vec<Value> {
        let mut v = vec![];
        while let Ok(ToSocket::Event(m)) = self.rx.try_recv() {
            v.push(serde_json::from_str(&m).unwrap());
        }
        v
    }

    async fn wait(&mut self, kind: &str) -> Value {
        let found = tokio_time::timeout(Duration::from_secs(10), async {
            loop {
                let Some(ToSocket::Event(m)) = self.rx.recv().await else {
                    panic!("socket closed");
                };
                let v: Value = serde_json::from_str(&m).unwrap();
                if v["type"] == kind {
                    return v;
                }
            }
        });
        found
            .await
            .unwrap_or_else(|_| panic!("{}: no {kind} event", self.user))
    }

    fn close(self) {
        disconnect(&self.user, self.id);
    }
}

fn session_hash(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

#[tokio::test]
async fn sessions() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);

    let t0 = Instant::now();
    let (code, v) = api(
        "POST",
        "login",
        "",
        json!({"username": "alice", "password": "nope"}),
    )
    .await;
    assert_eq!(
        (code, v["error"].is_string()),
        (StatusCode::UNAUTHORIZED, true)
    );
    assert!(
        t0.elapsed() >= Duration::from_millis(200),
        "failed logins are delayed"
    );
    let (code, _) = api(
        "POST",
        "login",
        "",
        json!({"username": "nobody", "password": "whatever1"}),
    )
    .await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);
    let (code, _) = api("POST", "login", "", json!({"username": "alice"})).await;
    assert_eq!(code, StatusCode::BAD_REQUEST);

    let s = login("alice", "alice-pw").await;
    assert_eq!(s.len(), 43, "32 bytes, base64url");
    let (code, v) = api("GET", "me", &s, Value::Null).await;
    assert_eq!(
        (code, v),
        (
            StatusCode::OK,
            json!({"username": "alice", "name": "", "avatar": 0, "settings": {"simple": false, "lang": "", "voice": false, "night": {"from": 22, "to": 7}, "theme": "", "clock": "", "say": null, "flash": null}, "server": "", "commit": crate::COMMIT})
        )
    );
    let (code, _) = api("GET", "me", "", Value::Null).await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);
    let (code, _) = api("GET", "me", "garbage", Value::Null).await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);

    // Stored hashed.
    flush();
    let file = fs::read_to_string(env.data.path().join("var/call-sessions.json")).unwrap();
    assert!(!file.contains(&s) && file.contains(&session_hash(&s)));

    // Logout ends this session only, and closes its event sockets.
    let s2 = login("alice", "alice-pw").await;
    let mut ev = listen(&s);
    let (code, _) = api("POST", "logout", &s, Value::Null).await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    assert_eq!(
        ev.rx.recv().await,
        Some(ToSocket::Close),
        "socket asked to close"
    );
    ev.close();
    assert_eq!(
        api("GET", "me", &s, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(api("GET", "me", &s2, Value::Null).await.0, StatusCode::OK);

    // Expiry.
    lock().sessions.get_mut(&session_hash(&s2)).unwrap().expires =
        now() - time::Duration::seconds(1);
    assert_eq!(
        api("GET", "me", &s2, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert!(!lock().sessions.contains_key(&session_hash(&s2)));

    // Changing the password keeps this session and revokes the others.
    let (a1, a2) = (
        login("alice", "alice-pw").await,
        login("alice", "alice-pw").await,
    );
    let change = |old: &str, new: &str| json!({"old": old, "new": new});
    assert_eq!(
        api("POST", "password", &a1, change("wrong-pw", "new-alice-pw"))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api("POST", "password", &a1, change("alice-pw", "short"))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api("POST", "password", &a1, change("alice-pw", "new-alice-pw"))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(api("GET", "me", &a1, Value::Null).await.0, StatusCode::OK);
    assert_eq!(
        api("GET", "me", &a2, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        api(
            "POST",
            "login",
            "",
            json!({"username": "alice", "password": "alice-pw"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    login("alice", "new-alice-pw").await;
    let desc = config::store().description("calls").unwrap();
    assert_eq!(
        desc.users.as_ref().unwrap()["alice"].password.kind,
        "bcrypt"
    );

    // A password changed or an account deleted by the admin revokes the sessions too.
    let b = login("bob", "bob-pw-1").await;
    config::store()
        .set_password("calls", UserRef::Named("bob"), Password::plain("other-pw"))
        .unwrap();
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let c = login("carol", "carol-pw").await;
    let etag = config::store()
        .user_tag("calls", UserRef::Named("carol"))
        .unwrap();
    config::store()
        .delete_user("calls", UserRef::Named("carol"), &etag)
        .unwrap();
    assert_eq!(
        api("GET", "me", &c, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn registration() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let reg = |u: &str, p: &str| json!({"username": u, "password": p});

    let (_, v) = api("GET", "config", "", Value::Null).await;
    assert_eq!(v, json!({"registration": false, "push": false}));
    let (code, v) = api("POST", "register", "", reg("dave", "dave-password")).await;
    assert_eq!(
        (code, v["error"].as_str()),
        (StatusCode::FORBIDDEN, Some("registration is closed"))
    );

    fs::write(
        env.data.path().join("calls.json"),
        r#"{"registration": true}"#,
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["registration"],
        true
    );
    let (code, v) = api("POST", "register", "", reg("dave", "dave-password")).await;
    assert_eq!(code, StatusCode::CREATED, "{v}");
    assert_eq!(v["username"], "dave");
    let s = v["session"].as_str().unwrap();
    assert_eq!(api("GET", "me", s, Value::Null).await.1["username"], "dave");
    login("dave", "dave-password").await;
    let desc = config::store().description("calls").unwrap();
    let dave = &desc.users.as_ref().unwrap()["dave"];
    assert_eq!(
        (dave.password.kind.as_str(), &dave.permissions),
        ("bcrypt", &galene_config::Permissions::Unset)
    );

    assert_eq!(
        api("POST", "register", "", reg("dave", "other-password"))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", "register", "", reg("alice", "other-password"))
            .await
            .0,
        StatusCode::CONFLICT
    );
    let long = "x".repeat(65);
    for bad in ["", ".hidden", "a/b", "a\\b", "tab\there", long.as_str()] {
        assert_eq!(
            api("POST", "register", "", reg(bad, "good-password"))
                .await
                .0,
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }
    assert_eq!(
        api("POST", "register", "", reg("Émile Zola", "good-password"))
            .await
            .0,
        StatusCode::CREATED
    );
    assert_eq!(
        api("POST", "register", "", reg("erin", "short")).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api("POST", "register", "", reg("erin", &"x".repeat(73)))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );

    // Accounts are group users, so registration needs writable groups.
    fs::write(env.data.path().join("config.json"), "{}").unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["registration"],
        false
    );
    assert_eq!(
        api("POST", "register", "", reg("erin", "erin-password"))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
}

/// What time it is where someone is: only between people who have each other as contacts.
#[tokio::test]
async fn time_zones_of_mutual_contacts() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let a = login("alice", "alice-pw").await;
    let b = login("bob", "bob-pw-1").await;
    let tehran = json!({"timezone": "Asia/Tehran"});
    assert_eq!(
        api("PUT", "timezone", "", tehran.clone()).await.0,
        StatusCode::UNAUTHORIZED
    );
    for bad in ["", "Asia/<b>", "Asia/Tehran ", &"x".repeat(65)] {
        assert_eq!(
            api("PUT", "timezone", &b, json!({"timezone": bad})).await.0,
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }

    // Alice has bob, who doesn't have her: she isn't told where he is.
    api("PUT", "contacts/bob", &a, Value::Null).await;
    let mut ea = listen(&a);
    assert_eq!(
        api("PUT", "timezone", &b, tehran.clone()).await.0,
        StatusCode::NO_CONTENT
    );
    assert!(ea.pending().is_empty());
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(v[0].get("timezone"), None);

    // Once he has her too, she is, and hears when he travels; the same zone again is no news.
    api("PUT", "contacts/alice", &b, Value::Null).await;
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(v[0]["timezone"], "Asia/Tehran");
    api("PUT", "timezone", &b, tehran).await;
    assert!(ea.pending().is_empty());
    api("PUT", "timezone", &b, json!({"timezone": "Etc/GMT+5"})).await;
    assert_eq!(ea.pending(), vec![json!({"type": "contacts"})]);
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(v[0]["timezone"], "Etc/GMT+5");

    // His night: 22 to 7 until he says otherwise, and alice hears when he does.
    assert_eq!(v[0]["night"], json!({"from": 22, "to": 7}));
    for bad in [
        json!({"from": 24, "to": 7}),
        json!({"from": 22, "to": -1}),
        json!({"from": 22}),
    ] {
        assert_eq!(
            api("PUT", "settings", &b, json!({"night": bad})).await.0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
    let early = json!({"from": 20, "to": 9});
    for news in [vec![json!({"type": "contacts"})], vec![]] {
        let (code, _) = api("PUT", "settings", &b, json!({"night": early})).await;
        assert_eq!(code, StatusCode::NO_CONTENT);
        assert_eq!(ea.pending(), news, "the same night again is no news");
    }
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(v[0]["night"], early);
    // Not once he no longer has her.
    api("DELETE", "contacts/alice", &b, Value::Null).await;
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!((v[0].get("timezone"), v[0].get("night")), (None, None));
}

#[tokio::test]
async fn contacts_and_presence() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let a = login("alice", "alice-pw").await;
    let b = login("bob", "bob-pw-1").await;

    assert_eq!(
        api("PUT", "contacts/nobody", &a, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("PUT", "contacts/alice", &a, Value::Null).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api("PUT", "contacts/bob", "", Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        api("PUT", "contacts/bob", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("PUT", "contacts/bob", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("PUT", "contacts/carol", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(
        v,
        json!([{"username": "bob", "name": "", "avatar": 0, "online": false, "seen": 0, "joined": true}, {"username": "carol", "name": "", "avatar": 0, "online": false, "seen": 0, "joined": true}])
    );

    let mut ea = listen(&a);
    let eb = listen(&b);
    assert_eq!(
        ea.pending(),
        vec![json!({"type": "presence", "username": "bob", "online": true, "seen": 0})]
    );
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(
        v[0],
        json!({"username": "bob", "name": "", "avatar": 0, "online": true, "seen": 0, "joined": true})
    );
    let eb2 = listen(&b);
    assert!(ea.pending().is_empty(), "already online");
    eb.close();
    assert!(ea.pending().is_empty(), "still online on another device");
    let before = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as u64;
    eb2.close();
    // Offline: when he was last online goes with it, and into the contacts list.
    let ev = ea.pending();
    let seen = ev[0]["seen"].as_u64().unwrap();
    assert!(seen >= before, "seen {seen} before {before}");
    assert_eq!(
        ev,
        vec![json!({"type": "presence", "username": "bob", "online": false, "seen": seen})]
    );
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(v[0]["seen"], seen);
    // Bob doesn't have alice as a contact: no presence for him.
    let mut eb = listen(&b);
    ea.close();
    assert!(eb.pending().is_empty());

    assert_eq!(
        api("DELETE", "contacts/bob", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    let (_, v) = api("GET", "contacts", &a, Value::Null).await;
    assert_eq!(
        v,
        json!([{"username": "carol", "name": "", "avatar": 0, "online": false, "seen": 0, "joined": true}])
    );
    // Deleted accounts disappear from the list.
    let etag = config::store()
        .user_tag("calls", UserRef::Named("carol"))
        .unwrap();
    config::store()
        .delete_user("calls", UserRef::Named("carol"), &etag)
        .unwrap();
    assert_eq!(api("GET", "contacts", &a, Value::Null).await.1, json!([]));
    // An account made by the admin, not yet joined (no password).
    config::store()
        .set_user(
            "calls",
            UserRef::Named("dave"),
            "",
            &UserDescription::default(),
        )
        .unwrap();
    assert_eq!(
        api("PUT", "contacts/dave", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("GET", "contacts", &a, Value::Null).await.1[0]["joined"],
        false
    );
}

fn creds(token: &str) -> ClientCredentials {
    ClientCredentials {
        token: token.into(),
        ..Default::default()
    }
}

fn permission(group: &str, token: &str) -> Result<Grant, JoinError> {
    let desc = config::read_description(group)?;
    config::authenticate(&desc, group, &creds(token))
}

#[tokio::test]
async fn call_accept_end() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b1, b2, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let (mut ea, mut eb1, mut eb2) = (listen(&a), listen(&b1), listen(&b2));

    assert_eq!(
        api("POST", "calls", &a, json!({"to": "alice"})).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api("POST", "calls", &a, json!({"to": "nobody"})).await.0,
        StatusCode::NOT_FOUND
    );
    let (code, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    assert_eq!(code, StatusCode::CREATED, "{call}");
    let id = call["id"].as_str().unwrap();
    assert_eq!(id.len(), 22);
    assert_eq!(call["group"], format!("calls-rooms/{id}"));
    let group = call["group"].as_str().unwrap();
    let incoming = json!({"type": "incoming", "call": {"id": id, "from": "alice", "name": "", "avatar": 0, "video": true}});
    assert_eq!(eb1.pending(), vec![incoming.clone()]);
    assert_eq!(eb2.pending(), vec![incoming]);

    let h = &history(&a).await[0];
    assert_eq!(
        (
            &h["id"],
            &h["peer"],
            &h["direction"],
            &h["video"],
            &h["status"]
        ),
        (
            &json!(id),
            &json!("bob"),
            &json!("out"),
            &json!(true),
            &json!("ringing")
        )
    );
    assert!(h["answered"].is_null() && h["ended"].is_null() && h["started"].is_string());
    let h = &history(&b1).await[0];
    assert_eq!(
        (&h["peer"], &h["direction"], &h["status"]),
        (&json!("alice"), &json!("in"), &json!("ringing"))
    );

    // Bob calls alice at the same moment: his page answers her call instead, so it isn't a busy one.
    let (code, v) = api("POST", "calls", &b1, json!({"to": "alice"})).await;
    assert_eq!((code, v), (StatusCode::CONFLICT, json!({"error": "busy"})));
    assert_eq!(history(&b1).await.len(), 1);

    // Busy: bob is ringing, alice is calling.
    let (code, v) = api("POST", "calls", &c, json!({"to": "bob", "video": false})).await;
    assert_eq!((code, v), (StatusCode::CONFLICT, json!({"error": "busy"})));
    assert_eq!(
        api("POST", "calls", &c, json!({"to": "alice"})).await.0,
        StatusCode::CONFLICT
    );
    let h = history(&c).await;
    assert_eq!(
        (h.len(), &h[0]["status"], &h[0]["peer"]),
        (2, &json!("busy"), &json!("alice"))
    );
    assert!(h[0]["ended"].is_string());

    // Roles and states.
    assert_eq!(
        api("POST", &format!("calls/{id}/accept"), &a, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/end"), &b1, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/accept"), &c, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/bogus"), &a, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("POST", "calls/nope/accept", &b1, Value::Null).await.0,
        StatusCode::NOT_FOUND
    );

    let (code, acc) = api("POST", &format!("calls/{id}/accept"), &b1, Value::Null).await;
    assert_eq!(code, StatusCode::OK, "{acc}");
    assert_eq!((&acc["id"], &acc["group"]), (&json!(id), &json!(group)));
    assert_eq!(
        ea.pending(),
        vec![json!({"type": "accepted", "id": id, "group": group})]
    );
    assert_eq!(
        eb2.pending(),
        vec![json!({"type": "answered-elsewhere", "id": id})]
    );
    assert_eq!(
        eb1.pending(),
        vec![json!({"type": "answered-elsewhere", "id": id})],
        "every socket of the callee"
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/accept"), &b2, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/cancel"), &a, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    for s in [&a, &b1] {
        let h = &history(s).await[0];
        assert_eq!(h["status"], "active");
        assert!(h["answered"].is_string() && h["ended"].is_null());
    }
    // In a call, another call still rings (call waiting).
    let (code, waiting) = api("POST", "calls", &c, json!({"to": "bob"})).await;
    assert_eq!(code, StatusCode::CREATED);
    assert_eq!(eb1.pending()[0]["call"]["from"], "carol");
    api(
        "POST",
        &format!("calls/{}/cancel", waiting["id"].as_str().unwrap()),
        &c,
        Value::Null,
    )
    .await;
    eb1.pending();

    // Tokens: each participant's, for this call only.
    let (ta, tb) = (
        call["token"].as_str().unwrap(),
        acc["token"].as_str().unwrap(),
    );
    let Grant {
        username: user,
        permissions: mut perms,
        ..
    } = permission(group, ta).unwrap();
    perms.sort();
    assert_eq!(
        (user.as_str(), perms),
        ("alice", vec!["message".to_string(), "present".to_string()])
    );
    assert_eq!(permission(group, tb).unwrap().username, "bob");
    assert!(permission("calls-rooms/someothercall", ta).is_err());
    assert!(permission(group, "made-up").is_err());
    // Only the call's tokens let anyone in, not an account's password: the rooms group has no
    // users, and the accounts group no longer has subgroups (calls were, which took its users).
    let password = |u: &str, p: &str| {
        let desc = config::read_description(group).unwrap();
        let c = ClientCredentials {
            username: Some(u.into()),
            password: p.into(),
            ..Default::default()
        };
        config::authenticate(&desc, group, &c)
    };
    assert!(password("carol", "carol-pw").is_err());
    assert!(password("alice", "alice-pw").is_err());
    assert!(!config::store().description("calls").unwrap().auto_subgroups);
    assert!(config::read_description(&format!("calls/{id}")).is_err());
    let (s, t) = (
        config::tokens().token(ta).unwrap().value,
        OffsetDateTime::now_utc(),
    );
    assert!(
        s.expires.unwrap() > t + time::Duration::hours(11)
            && s.expires.unwrap() < t + time::Duration::hours(13)
    );

    assert_eq!(
        api("POST", &format!("calls/{id}/end"), &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(ea.pending(), vec![json!({"type": "ended", "id": id})]);
    assert_eq!(eb1.pending(), vec![json!({"type": "ended", "id": id})]);
    for s in [&a, &b1] {
        let h = history(s)
            .await
            .into_iter()
            .find(|e| e["id"] == id)
            .unwrap();
        assert_eq!(h["status"], "completed");
        assert!(h["ended"].is_string());
    }
    // Revoked in the background (each a write of the tokens file).
    until("tokens revoked", || {
        config::tokens().token(ta).is_err() && config::tokens().token(tb).is_err()
    })
    .await;
    assert!(permission(group, ta).is_err());
    assert_eq!(
        api("POST", &format!("calls/{id}/end"), &b1, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn decline_cancel_missed() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let (mut ea, mut eb) = (listen(&a), listen(&b));
    let ring = |a: String| async move {
        let (code, v) = api("POST", "calls", &a, json!({"to": "bob", "video": false})).await;
        assert_eq!(code, StatusCode::CREATED);
        (
            v["id"].as_str().unwrap().to_owned(),
            v["token"].as_str().unwrap().to_owned(),
        )
    };

    let (id, token) = ring(a.clone()).await;
    eb.pending();
    assert_eq!(
        api("POST", &format!("calls/{id}/decline"), &b, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(ea.pending(), vec![json!({"type": "declined", "id": id})]);
    assert_eq!(
        eb.pending(),
        vec![json!({"type": "declined", "id": id})],
        "the callee's other devices stop ringing"
    );
    assert_eq!(history(&a).await[0]["status"], "declined");
    assert_eq!(history(&b).await[0]["status"], "declined");
    until("token revoked", || config::tokens().token(&token).is_err()).await;
    assert_eq!(
        api("POST", &format!("calls/{id}/decline"), &b, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    let (id, _) = ring(a.clone()).await;
    assert_eq!(
        api("POST", &format!("calls/{id}/cancel"), &b, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", &format!("calls/{id}/decline"), &a, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    eb.pending();
    assert_eq!(
        api("POST", &format!("calls/{id}/cancel"), &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(eb.pending(), vec![json!({"type": "cancelled", "id": id})]);
    assert_eq!(ea.pending(), vec![json!({"type": "cancelled", "id": id})]);
    assert_eq!(history(&b).await[0]["status"], "cancelled");

    lock().ring_timeout = Duration::from_millis(300);
    let (id, _) = ring(a.clone()).await;
    let t0 = Instant::now();
    assert_eq!(eb.wait("missed").await, json!({"type": "missed", "id": id}));
    assert!(t0.elapsed() >= Duration::from_millis(250));
    assert_eq!(ea.wait("missed").await["id"], json!(id));
    for s in [&a, &b] {
        let h = &history(s).await[0];
        assert_eq!(
            (&h["status"], &h["video"]),
            (&json!("missed"), &json!(false))
        );
    }
    assert_eq!(
        api("POST", &format!("calls/{id}/accept"), &b, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn incoming_replayed_on_connect() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let mut eb = listen(&b);
    assert_eq!(
        eb.pending(),
        vec![
            json!({"type": "incoming", "call": {"id": call["id"], "from": "alice", "name": "", "avatar": 0, "video": true}})
        ]
    );
    let mut ea = listen(&a);
    assert!(ea.pending().is_empty(), "nothing rings for the caller");
}

/// A Galène client that only sits in a group, with the connection statistics it is given.
struct Dummy {
    id: String,
    name: Mutex<String>,
    stats: Mutex<Option<Value>>,
}

impl Client for Dummy {
    fn id(&self) -> String {
        self.id.clone()
    }
    fn username(&self) -> String {
        self.name.lock().clone()
    }
    fn permissions(&self) -> Vec<String> {
        vec![]
    }
    fn data(&self) -> Map<String, Value> {
        Map::new()
    }
    fn init(&self, username: String, _: Vec<String>) {
        *self.name.lock() = username;
    }
    fn push_client(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: &str,
        _: &[String],
        _: &Map<String, Value>,
    ) {
    }
    fn push_conn(
        &self,
        _: &Arc<Group>,
        _: &str,
        _: Option<Arc<UpConn>>,
        _: Vec<Arc<UpTrack>>,
        _: &str,
    ) {
    }
    fn request_conns(&self, _: Arc<dyn Client>, _: &Arc<Group>, _: &str) {}
    fn joined(&self, _: &str, _: &str) {}
    fn kick(&self, _: &str, _: Option<&str>, _: &str) {}
    fn stats(&self) -> Option<oneshot::Receiver<Value>> {
        let v = self.stats.lock().clone()?;
        let (tx, rx) = oneshot::channel();
        let _ = tx.send(v);
        Some(rx)
    }
}

fn join(group: &str, token: &str) -> Result<(Arc<Group>, Arc<Dummy>), JoinError> {
    let d = Arc::new(Dummy {
        id: random(8),
        name: Mutex::new(String::new()),
        stats: Mutex::new(None),
    });
    let g = group::add_client(group, d.clone(), Some(creds(token)))?;
    Ok((g, d))
}

/// A call's chat goes when the call ends (Galène keeps an empty group's for hours), not when
/// someone leaves a group call that goes on.
#[tokio::test]
async fn a_calls_chat_ends_with_it() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap();
    let act = |s: &str, action: &str, body: Value| {
        let (s, path) = (s.to_owned(), format!("calls/{id}/{action}"));
        async move { api("POST", &path, &s, body).await.0 }
    };
    act(&b, "accept", Value::Null).await;
    let (g, _) = join(
        call["group"].as_str().unwrap(),
        call["token"].as_str().unwrap(),
    )
    .unwrap();
    g.add_to_chat_history(ChatEntry {
        id: "m1".into(),
        source: "alice-client".into(),
        user: Some("alice".into()),
        time: SystemTime::now(),
        kind: String::new(),
        value: None,
    });
    act(&a, "add", json!({"to": "carol"})).await;
    let (_, carols) = api("POST", &format!("calls/{id}/accept"), &c, Value::Null).await;
    act(&c, "end", Value::Null).await;
    until("carol's pass revoked", || {
        config::tokens()
            .token(carols["token"].as_str().unwrap())
            .is_err()
    })
    .await;
    tokio_time::sleep(Duration::from_millis(100)).await;
    assert_eq!(g.chat_history().len(), 1, "the call goes on");
    act(&a, "end", Value::Null).await;
    assert!(!lock().calls.contains_key(id));
    until("the chat cleared", || g.chat_history().is_empty()).await;
}

#[tokio::test]
async fn ends_when_both_leave() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    lock().grace = Duration::from_millis(1500);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let mut ea = listen(&a);
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let (id, group) = (
        call["id"].as_str().unwrap(),
        call["group"].as_str().unwrap(),
    );
    let (_, acc) = api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    // A token for another call doesn't open this one.
    let carol_token = make_token(&format!("calls/{}", random(16)), "carol").unwrap();
    assert!(join(group, &carol_token).is_err());
    assert!(join(group, "").is_err());

    let (g, da) = join(group, call["token"].as_str().unwrap()).unwrap();
    let (_, db) = join(group, acc["token"].as_str().unwrap()).unwrap();
    assert_eq!(
        (da.username(), db.username(), g.client_count()),
        ("alice".into(), "bob".into(), 2)
    );

    // One leaving (or both, for less than the grace period) doesn't end it.
    group::delete_client(&g, da.as_ref());
    tokio_time::sleep(Duration::from_millis(2000)).await;
    assert!(lock().calls.contains_key(id));
    let (_, da) = join(group, call["token"].as_str().unwrap()).unwrap();
    group::delete_client(&g, da.as_ref());
    group::delete_client(&g, db.as_ref());
    let t0 = Instant::now();
    assert_eq!(ea.wait("ended").await, json!({"type": "ended", "id": id}));
    assert!(t0.elapsed() >= Duration::from_millis(1000));
    assert_eq!(history(&a).await[0]["status"], "completed");
    until("token revoked", || {
        join(group, call["token"].as_str().unwrap()).is_err()
    })
    .await;
}

#[tokio::test]
async fn history_order_cap_and_restart() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let (_, first) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    api(
        "POST",
        &format!("calls/{}/cancel", first["id"].as_str().unwrap()),
        &a,
        Value::Null,
    )
    .await;
    let (_, second) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let h = history(&b).await;
    assert_eq!(
        (&h[0]["id"], &h[1]["id"]),
        (&second["id"], &first["id"]),
        "newest first"
    );

    // A restart closes what was ringing.
    init(env.data.path(), env._groups.path());
    let h = history(&b).await;
    assert_eq!(
        (&h[0]["status"], &h[1]["status"]),
        (&json!("missed"), &json!("cancelled"))
    );
    assert_eq!(
        api(
            "POST",
            &format!("calls/{}/accept", second["id"].as_str().unwrap()),
            &b,
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );

    {
        let mut st = lock();
        let e = st.user("bob").history[0].clone();
        for _ in 0..250 {
            st.add_history("bob", e.clone());
        }
    }
    assert_eq!(history(&b).await.len(), 200);
}

#[tokio::test]
async fn names() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, a2, b) = (
        login("alice", "alice-pw").await,
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    api("PUT", "contacts/alice", &b, Value::Null).await;
    let (mut ea2, mut eb) = (listen(&a2), listen(&b));
    eb.pending();

    assert_eq!(
        api("PUT", "name", "", json!({"name": "x"})).await.0,
        StatusCode::UNAUTHORIZED
    );
    for bad in ["a\nb", "\u{202e}ecilA", &"x".repeat(65)] {
        assert_eq!(
            api("PUT", "name", &a, json!({"name": bad})).await.0,
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }
    assert_eq!(
        api("PUT", "name", &a, json!({"name": "é".repeat(64)}))
            .await
            .0,
        StatusCode::NO_CONTENT,
        "64 characters"
    );
    assert_eq!(
        api("PUT", "name", &a, json!({"name": "  Alice Liddell "}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    let ev = json!({"type": "profile", "username": "alice", "name": "Alice Liddell", "avatar": 0});
    // Bob has alice as a contact; alice's other device updates too.
    assert_eq!(eb.pending().last(), Some(&ev));
    assert_eq!(ea2.pending().last(), Some(&ev));
    assert_eq!(
        api("GET", "me", &a, Value::Null).await.1["name"],
        "Alice Liddell"
    );
    assert_eq!(
        api("GET", "contacts", &b, Value::Null).await.1,
        json!([{"username": "alice", "name": "Alice Liddell", "avatar": 0, "online": true, "seen": 0, "joined": true}])
    );
    let (_, v) = api(
        "POST",
        "login",
        "",
        json!({"username": "alice", "password": "alice-pw"}),
    )
    .await;
    assert_eq!(v["name"], "Alice Liddell");

    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    assert_eq!(eb.wait("incoming").await["call"]["name"], "Alice Liddell");
    assert_eq!(history(&b).await[0]["name"], "Alice Liddell");
    assert_eq!(history(&a).await[0]["name"], "", "bob has no name");
    api(
        "POST",
        &format!("calls/{}/cancel", call["id"].as_str().unwrap()),
        &a,
        Value::Null,
    )
    .await;

    // Kept across restarts; empty goes back to the username.
    init(env.data.path(), env._groups.path());
    assert_eq!(
        api("GET", "me", &a, Value::Null).await.1["name"],
        "Alice Liddell"
    );
    assert_eq!(
        api("PUT", "name", &a, json!({"name": ""})).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(api("GET", "me", &a, Value::Null).await.1["name"], "");
}

#[tokio::test]
async fn admin_names() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let b = login("bob", "bob-pw-1").await;
    api("PUT", "contacts/alice", &b, Value::Null).await;
    let mut eb = listen(&b);
    let basic = |u: &str, p: &str| format!("Basic {}", STANDARD.encode(format!("{u}:{p}")));
    let call = |method: &str, path: &str, auth: String, body: &str| {
        let r = HttpRequest::builder()
            .method(method)
            .uri(format!("http://localhost/calls-api/v1/admin/{path}"))
            .header("Authorization", auth)
            .body(Body::from(body.to_owned()))
            .unwrap();
        async move {
            let res = web::router().oneshot(r).await.unwrap();
            let code = res.status();
            let body = body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            (
                code,
                serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null),
            )
        }
    };
    let admin = || basic("root", "root-pw");

    // Only an administrator: not a calling account, not a wrong password.
    for who in [basic("alice", "alice-pw"), basic("root", "nope")] {
        assert_eq!(
            call("GET", "accounts", who.clone(), "").await.0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            call("POST", "invites/bob", who.clone(), "").await.0,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            call("PUT", "names/alice", who, r#"{"name": "X"}"#).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        call(
            "PUT",
            "names/alice",
            admin(),
            r#"{"name": "Alice Liddell"}"#
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        eb.wait("profile").await["name"],
        "Alice Liddell",
        "contacts are told"
    );
    assert_eq!(
        call("PUT", "names/alice", admin(), "{\"name\": \"a\\nb\"}")
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call("PUT", "names/nobody", admin(), r#"{"name": "N"}"#)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let (code, accounts) = call("GET", "accounts", admin(), "").await;
    assert_eq!(code, StatusCode::OK);
    let find = |u: &str| {
        accounts
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["username"] == u)
            .cloned()
            .unwrap()
    };
    assert_eq!(
        (&find("alice")["name"], &find("alice")["password"]),
        (&json!("Alice Liddell"), &json!(true))
    );
    assert_eq!(
        (&find("bob")["name"], &find("bob")["admin"]),
        (&json!(""), &json!(false))
    );
    let a = login("alice", "alice-pw").await;
    assert_eq!(
        api("GET", "me", &a, Value::Null).await.1["name"],
        "Alice Liddell"
    );
    drop(env);
}

#[tokio::test]
async fn invite_codes() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let group = settings().group;
    // Accounts made by the admin without a password: nobody can sign in to them.
    for u in ["dave", "erin"] {
        config::store()
            .set_user(&group, UserRef::Named(u), "", &UserDescription::default())
            .unwrap();
    }
    let dave_login = || {
        api(
            "POST",
            "login",
            "",
            json!({"username": "dave", "password": "dave-password"}),
        )
    };
    assert_eq!(dave_login().await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        api(
            "POST",
            "login",
            "",
            json!({"username": "dave", "password": ""})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );

    let admin = |path: &str| {
        let r = HttpRequest::builder()
            .method("POST")
            .uri(format!("http://localhost/calls-api/v1/admin/{path}"))
            .header(
                "Authorization",
                format!("Basic {}", STANDARD.encode("root:root-pw")),
            )
            .body(Body::empty())
            .unwrap();
        async move {
            let res = web::router().oneshot(r).await.unwrap();
            let code = res.status();
            let body = body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
            (
                code,
                serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null),
            )
        }
    };
    let (code, inv) = admin("invites/dave").await;
    assert_eq!(code, StatusCode::OK);
    let code1 = inv["code"].as_str().unwrap().to_owned();
    assert!(code1.len() >= 20, "{code1}");
    let expires = OffsetDateTime::parse(inv["expires"].as_str().unwrap(), &Rfc3339).unwrap();
    assert!(
        expires > now() + time::Duration::days(89) && expires <= now() + time::Duration::days(90)
    );
    assert_eq!(
        admin("invites/dave").await.1["code"],
        code1.as_str(),
        "the same code until used"
    );
    assert_eq!(
        admin("invites/alice").await.0,
        StatusCode::CONFLICT,
        "alice has a password"
    );
    assert_eq!(admin("invites/nobody").await.0, StatusCode::NOT_FOUND);

    let claim = |user: &str, code: &str, pw: &str| {
        api(
            "POST",
            "claim",
            "",
            json!({"username": user, "code": code, "password": pw}),
        )
    };
    assert_eq!(
        claim("dave", "wrong", "dave-password").await.0,
        StatusCode::GONE
    );
    assert_eq!(
        claim("erin", &code1, "dave-password").await.0,
        StatusCode::GONE,
        "dave's code isn't erin's"
    );
    assert_eq!(
        claim("dave", &code1, "short").await.0,
        StatusCode::BAD_REQUEST
    );

    // Kept across a restart; used once, then gone.
    init(env.data.path(), env._groups.path());
    let (code, r) = claim("dave", &code1, "dave-password").await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!((&r["username"], &r["name"]), (&json!("dave"), &json!("")));
    assert_eq!(
        api("GET", "me", r["session"].as_str().unwrap(), Value::Null)
            .await
            .1["username"],
        "dave"
    );
    assert_eq!(dave_login().await.0, StatusCode::OK);
    assert_eq!(
        claim("dave", &code1, "other-password").await.0,
        StatusCode::GONE,
        "used"
    );
    assert_eq!(
        admin("invites/dave").await.0,
        StatusCode::CONFLICT,
        "dave has a password now"
    );

    // An expired code is refused.
    let erin = admin("invites/erin").await.1["code"]
        .as_str()
        .unwrap()
        .to_owned();
    lock().invites.get_mut("erin").unwrap().expires = now() - time::Duration::seconds(1);
    assert_eq!(
        claim("erin", &erin, "erin-password").await.0,
        StatusCode::GONE
    );
    assert_ne!(
        admin("invites/erin").await.1["code"],
        erin.as_str(),
        "a new code"
    );
}

#[tokio::test]
async fn adding_people() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let (mut ea, mut eb, mut ec) = (listen(&a), listen(&b), listen(&c));
    let act = |s: &str, id: &str, what: &str, body: Value| {
        let (s, path) = (s.to_owned(), format!("calls/{id}/{what}"));
        async move { api("POST", &path, &s, body).await }
    };
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    // Only once answered, and only by someone in it.
    assert_eq!(
        act(&a, &id, "add", json!({"to": "carol"})).await.0,
        StatusCode::CONFLICT
    );
    act(&b, &id, "accept", Value::Null).await;
    assert_eq!(
        act(&c, &id, "add", json!({"to": "carol"})).await.0,
        StatusCode::NOT_FOUND,
        "carol isn't in it"
    );
    assert_eq!(
        act(&a, &id, "add", json!({"to": "bob"})).await,
        (
            StatusCode::CONFLICT,
            json!({"error": "already in the call"})
        )
    );
    assert_eq!(
        act(&a, &id, "add", json!({"to": "nobody"})).await.0,
        StatusCode::NOT_FOUND
    );
    ea.pending();
    eb.pending();

    // Bob adds carol: it rings for her as a call from bob, with alice named; both are told.
    assert_eq!(
        act(&b, &id, "add", json!({"to": "carol"})).await.0,
        StatusCode::NO_CONTENT
    );
    let with = json!([{"username": "alice", "name": "", "avatar": 0}]);
    assert_eq!(
        ec.pending(),
        vec![
            json!({"type": "incoming", "call": {"id": id, "from": "bob", "name": "", "avatar": 0, "video": true, "with": with}})
        ]
    );
    let members = |ringing: bool| {
        let mut m = vec![
            json!({"username": "alice", "name": "", "avatar": 0, "state": "joined"}),
            json!({"username": "bob", "name": "", "avatar": 0, "state": "joined"}),
        ];
        m.push(if ringing {
            json!({"username": "carol", "name": "", "avatar": 0, "state": "ringing", "by": "bob"})
        } else {
            json!({"username": "carol", "name": "", "avatar": 0, "state": "joined"})
        });
        json!({"type": "members", "id": id, "members": m})
    };
    assert_eq!(ea.pending(), vec![members(true)]);
    assert_eq!(eb.pending(), vec![members(true)]);
    assert_eq!(
        act(&a, &id, "add", json!({"to": "carol"})).await.0,
        StatusCode::CONFLICT,
        "already ringing"
    );
    let h = &history(&c).await[0];
    assert_eq!(
        (&h["peer"], &h["direction"], &h["status"], &h["with"]),
        (&json!("bob"), &json!("in"), &json!("ringing"), &with)
    );
    // A reconnecting phone rings too.
    let mut ec2 = listen(&c);
    assert_eq!(ec2.pending()[0]["call"]["with"], with);
    // Busy for anyone else.
    assert_eq!(
        api("POST", "calls", &a, json!({"to": "carol"})).await.0,
        StatusCode::CONFLICT
    );

    // Carol joins: a pass to the same group; everyone's history names everyone.
    let (code, acc) = act(&c, &id, "accept", Value::Null).await;
    assert_eq!(code, StatusCode::OK, "{acc}");
    assert_eq!(acc["group"], call["group"]);
    let perms = permission(
        acc["group"].as_str().unwrap(),
        acc["token"].as_str().unwrap(),
    )
    .unwrap()
    .permissions;
    assert!(perms.contains(&"present".to_string()));
    assert_eq!(
        ec2.pending(),
        vec![
            json!({"type": "answered-elsewhere", "id": id}),
            members(false)
        ],
        "her other phone stops ringing"
    );
    assert_eq!(ea.pending(), vec![members(false)]);
    let entry = |h: Vec<Value>| h.into_iter().find(|e| e["id"] == id.as_str()).unwrap();
    assert_eq!(
        entry(history(&a).await)["with"],
        json!([{"username": "carol", "name": "", "avatar": 0}])
    );
    assert_eq!(history(&c).await[0]["status"], "active");

    // Alice leaves: the call goes on for bob and carol.
    assert_eq!(
        act(&a, &id, "end", Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(ea.pending(), vec![json!({"type": "ended", "id": id})]);
    assert_eq!(
        eb.pending().last().unwrap()["members"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(entry(history(&a).await)["status"], "completed");
    assert_eq!(history(&b).await[0]["status"], "active");
    // Her token went with her (with it a client could join again, unseen); theirs still work.
    let group = call["group"].as_str().unwrap();
    until("her token revoked", || {
        permission(group, call["token"].as_str().unwrap()).is_err()
    })
    .await;
    assert!(permission(group, acc["token"].as_str().unwrap()).is_ok());
    assert_eq!(
        act(&a, &id, "add", json!({"to": "alice"})).await.0,
        StatusCode::CONFLICT,
        "not in it any more"
    );
    // Bob adds her back; she declines; still two.
    act(&b, &id, "add", json!({"to": "alice"})).await;
    assert_eq!(ea.pending()[0]["type"], "incoming");
    assert_eq!(
        act(&a, &id, "decline", Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(ea.pending(), vec![json!({"type": "declined", "id": id})]);
    assert_eq!(entry(history(&a).await)["status"], "declined");
    assert!(lock().calls.contains_key(&id));

    // Not answered in time: missed for her, the call goes on. The time of the ring she declined just
    // before, over in the middle of this one, doesn't end it.
    lock().ring_timeout = Duration::from_secs(1);
    act(&c, &id, "add", json!({"to": "alice"})).await;
    act(&a, &id, "decline", Value::Null).await;
    tokio_time::sleep(Duration::from_millis(700)).await;
    act(&c, &id, "add", json!({"to": "alice"})).await;
    tokio_time::sleep(Duration::from_millis(500)).await;
    assert_eq!(ea.pending().last().unwrap()["type"], "incoming");
    assert_eq!(entry(history(&a).await)["status"], "ringing");
    tokio_time::sleep(Duration::from_millis(800)).await;
    assert_eq!(
        ea.pending().last(),
        Some(&json!({"type": "missed", "id": id}))
    );
    assert_eq!(entry(history(&a).await)["status"], "missed");

    // Carol leaves: bob would be alone, so the call ends for him too.
    act(&c, &id, "end", Value::Null).await;
    assert!(!lock().calls.contains_key(&id));
    assert_eq!(
        eb.pending().last(),
        Some(&json!({"type": "ended", "id": id}))
    );
    assert_eq!(history(&b).await[0]["status"], "completed");
    assert_eq!(history(&c).await[0]["status"], "completed");
}

#[tokio::test]
async fn call_waiting() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let group = settings().group;
    config::store()
        .set_user(
            &group,
            UserRef::Named("dave"),
            "",
            &UserDescription::default(),
        )
        .unwrap();
    config::store()
        .set_password(&group, UserRef::Named("dave"), Password::plain("dave-pw-1"))
        .unwrap();
    let (a, b, c, d) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
        login("dave", "dave-pw-1").await,
    );
    let (mut ea, mut eb, mut ed) = (listen(&a), listen(&b), listen(&d));
    let act = |s: &str, id: &str, what: &str, body: Value| {
        let (s, path) = (s.to_owned(), format!("calls/{id}/{what}"));
        async move { api("POST", &path, &s, body).await }
    };
    let call = |s: &str, to: &str| {
        let s = s.to_owned();
        let body = json!({"to": to});
        async move {
            let (code, v) = api("POST", "calls", &s, body).await;
            assert_eq!(code, StatusCode::CREATED, "{v}");
            v["id"].as_str().unwrap().to_owned()
        }
    };

    // Alice and bob are in a call; carol calls bob: it rings for him all the same.
    let ab = call(&a, "bob").await;
    act(&b, &ab, "accept", Value::Null).await;
    eb.pending();
    let cb = call(&c, "bob").await;
    assert_eq!(eb.wait("incoming").await["call"]["id"], cb.as_str());
    // While it rings, no other call rings for him, nor for carol, who is ringing someone.
    assert_eq!(
        api("POST", "calls", &d, json!({"to": "bob"})).await,
        (StatusCode::CONFLICT, json!({"error": "busy"}))
    );
    assert_eq!(history(&d).await[0]["status"], "busy");
    assert_eq!(
        api("POST", "calls", &d, json!({"to": "carol"})).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        act(&a, &ab, "add", json!({"to": "carol"})).await,
        (StatusCode::CONFLICT, json!({"error": "busy"}))
    );

    // Bob answers without hanging up first: his call with alice ends as if he had.
    ea.pending();
    let (code, acc) = act(&b, &cb, "accept", Value::Null).await;
    assert_eq!(code, StatusCode::OK, "{acc}");
    assert_eq!(ea.pending(), vec![json!({"type": "ended", "id": ab})]);
    assert!(!lock().calls.contains_key(&ab));
    let h = history(&b).await;
    assert_eq!(
        (&h[0]["id"], &h[0]["status"], &h[1]["id"], &h[1]["status"]),
        (
            &json!(cb),
            &json!("active"),
            &json!(ab),
            &json!("completed")
        )
    );

    // Someone in a call can be added to another: carol, with bob, answers dave's add; her call
    // with bob ends.
    let ad = call(&a, "dave").await;
    act(&d, &ad, "accept", Value::Null).await;
    assert_eq!(
        act(&d, &ad, "add", json!({"to": "carol"})).await.0,
        StatusCode::NO_CONTENT
    );
    eb.pending();
    assert_eq!(act(&c, &ad, "accept", Value::Null).await.0, StatusCode::OK);
    assert!(!lock().calls.contains_key(&cb));
    assert_eq!(
        eb.pending().last(),
        Some(&json!({"type": "ended", "id": cb}))
    );
    assert_eq!(lock().calls[&ad].joined(), ["alice", "dave", "carol"]);

    // Leaving a group call for a waiting one: it goes on for the others.
    let bd = call(&b, "dave").await;
    ed.pending();
    assert_eq!(act(&d, &bd, "accept", Value::Null).await.0, StatusCode::OK);
    assert_eq!(ed.pending()[0], json!({"type": "ended", "id": ad}));
    assert_eq!(lock().calls[&ad].joined(), ["alice", "carol"]);
    assert_eq!(lock().calls[&bd].joined(), ["bob", "dave"]);
}

#[tokio::test]
async fn full_call_and_one_to_one_end() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let group = settings().group;
    let mut sessions = vec![];
    for i in 0..7 {
        let u = format!("p{i}");
        config::store()
            .set_user(&group, UserRef::Named(&u), "", &UserDescription::default())
            .unwrap();
        let pw = Password {
            kind: "plain".into(),
            key: Some(format!("{u}-password")),
            ..Default::default()
        };
        config::store()
            .set_password(&group, UserRef::Named(&u), pw)
            .unwrap();
        sessions.push(login(&u, &format!("{u}-password")).await);
    }
    let (_, call) = api("POST", "calls", &sessions[0], json!({"to": "p1"})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    api(
        "POST",
        &format!("calls/{id}/accept"),
        &sessions[1],
        Value::Null,
    )
    .await;
    for i in 2..6 {
        assert_eq!(
            api(
                "POST",
                &format!("calls/{id}/add"),
                &sessions[0],
                json!({"to": format!("p{i}")})
            )
            .await
            .0,
            StatusCode::NO_CONTENT
        );
    }
    let (code, v) = api(
        "POST",
        &format!("calls/{id}/add"),
        &sessions[0],
        json!({"to": "p6"}),
    )
    .await;
    assert_eq!(
        (code, v),
        (StatusCode::CONFLICT, json!({"error": "the call is full"})),
        "six with those ringing"
    );
    // Two in the call, the rest ringing: when one of the two hangs up, the other stays for them.
    api(
        "POST",
        &format!("calls/{id}/end"),
        &sessions[1],
        Value::Null,
    )
    .await;
    assert!(lock().calls.contains_key(&id));
    // Without anyone added, hanging up ends a call for both.
    let (_, c2) = api("POST", "calls", &sessions[6], json!({"to": "alice"})).await;
    let a = login("alice", "alice-pw").await;
    let id2 = c2["id"].as_str().unwrap();
    api("POST", &format!("calls/{id2}/accept"), &a, Value::Null).await;
    api("POST", &format!("calls/{id2}/end"), &a, Value::Null).await;
    assert!(!lock().calls.contains_key(id2));
}

#[tokio::test]
async fn back_office() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let group = settings().group;
    let b = login("bob", "bob-pw-1").await;
    // Not an administrator yet: refused, signed in or not.
    assert_eq!(
        api("GET", "admin/accounts", &b, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api("GET", "admin/accounts", "", Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    // The role is Galène's admin permission; their other permissions stay.
    let desc = UserDescription {
        permissions: galene_config::Permissions::named("present").unwrap(),
        ..Default::default()
    };
    let etag = config::store()
        .user_tag(&group, UserRef::Named("alice"))
        .unwrap();
    config::store()
        .set_user(&group, UserRef::Named("alice"), &etag, &desc)
        .unwrap();
    let a = login("alice", "alice-pw").await;
    assert_eq!(
        api("PUT", "admin/roles/alice", &a, json!({"admin": true}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let etag = config::store()
        .user_tag(&group, UserRef::Named("alice"))
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["present".into(), "admin".into()]),
        ..Default::default()
    };
    config::store()
        .set_user(&group, UserRef::Named("alice"), &etag, &desc)
        .unwrap();
    let (code, list) = api("GET", "admin/accounts", &a, Value::Null).await;
    assert_eq!(code, StatusCode::OK);
    let row = |list: &Value, u: &str| {
        list.as_array()
            .unwrap()
            .iter()
            .find(|r| r["username"] == u)
            .cloned()
    };
    let alice = row(&list, "alice").unwrap();
    assert_eq!(
        (
            &alice["admin"],
            &alice["password"],
            &alice["invite"],
            &alice["devices"]
        ),
        (&json!(true), &json!(true), &Value::Null, &json!([]))
    );

    // Her phone's app and version, updated when it registers again (on every start).
    let push = |version: &str| {
        api(
            "POST",
            "push",
            &a,
            json!({"token": "alice-phone", "platform": "android", "version": version}),
        )
    };
    for bad in ["x".repeat(33).as_str(), "1.3\n(4)", "\u{202e}4.1"] {
        assert_eq!(push(bad).await.0, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    // A leftover of Android 1.0 (no version), from before a reinstall: dropped once a newer app registers.
    api("POST", "push", &a, json!({"token": "alice-old-phone"})).await;
    let before = (now().unix_timestamp_nanos() / 1_000_000) as u64;
    assert_eq!(push("1.3 (4)").await.0, StatusCode::NO_CONTENT);
    assert_eq!(push("1.4 (5)").await.0, StatusCode::NO_CONTENT);
    let devices = row(
        &api("GET", "admin/accounts", &a, Value::Null).await.1,
        "alice",
    )
    .unwrap()["devices"]
        .clone();
    let registered = devices[0]["registered"].as_u64().unwrap();
    assert!(registered >= before, "{devices}");
    assert_eq!(
        devices,
        json!([{"platform": "android", "version": "1.4 (5)", "registered": registered}])
    );
    // Reinstalled: a new token from the same device replaces its entry.
    let on = |token: &str, device: &str| {
        api(
            "POST",
            "push",
            &a,
            json!({"token": token, "platform": "android", "version": "1.8 (9)", "device": device}),
        )
    };
    assert_eq!(on("alice-phone", "a1b2c3").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        on("alice-reinstalled", "a1b2c3").await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(on("alice-other", "a1/b2").await.0, StatusCode::BAD_REQUEST);
    let devices = row(
        &api("GET", "admin/accounts", &a, Value::Null).await.1,
        "alice",
    )
    .unwrap()["devices"]
        .clone();
    assert_eq!(
        (devices.as_array().unwrap().len(), &devices[0]["version"]),
        (1, &json!("1.8 (9)")),
        "{devices}"
    );
    // An app from before versions: none.
    api(
        "POST",
        "push",
        &a,
        json!({"token": "abcd", "platform": "ios"}),
    )
    .await;
    let devices = row(
        &api("GET", "admin/accounts", &a, Value::Null).await.1,
        "alice",
    )
    .unwrap()["devices"]
        .clone();
    assert_eq!(
        (&devices[1]["platform"], &devices[1]["version"]),
        (&json!("ios"), &json!(""))
    );

    // A new account: no password, an invite; its name; a taken or bad username is refused.
    let (code, inv) = api(
        "POST",
        "admin/accounts",
        &a,
        json!({"username": "dave", "name": " Dave D "}),
    )
    .await;
    assert_eq!(code, StatusCode::CREATED);
    assert_eq!(
        api("POST", "admin/accounts", &a, json!({"username": "dave"}))
            .await
            .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        api("POST", "admin/accounts", &a, json!({"username": "a/b"}))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let dave = row(
        &api("GET", "admin/accounts", &a, Value::Null).await.1,
        "dave",
    )
    .unwrap();
    assert_eq!(
        (&dave["name"], &dave["password"], &dave["seen"]),
        (&json!("Dave D"), &json!(false), &json!(0))
    );
    assert!(dave["invite"].is_string());
    let claim = |code: &str, pw: &str| {
        api(
            "POST",
            "claim",
            "",
            json!({"username": "dave", "code": code, "password": pw}),
        )
    };
    let (code, r) = claim(inv["code"].as_str().unwrap(), "dave-password").await;
    assert_eq!(code, StatusCode::OK);
    let d = r["session"].as_str().unwrap().to_owned();

    // A new sign-in link: the password goes, with every session; the link sets a new one.
    assert_eq!(
        api("POST", "admin/invites/dave", &a, Value::Null).await.0,
        StatusCode::CONFLICT,
        "has a password"
    );
    let (code, inv2) = api("POST", "admin/invites/dave", &a, json!({"reset": true})).await;
    assert_eq!(code, StatusCode::OK);
    assert_ne!(inv2["code"], inv["code"]);
    assert_eq!(
        api("GET", "me", &d, Value::Null).await.0,
        StatusCode::UNAUTHORIZED,
        "signed out"
    );
    assert_eq!(
        api(
            "POST",
            "login",
            "",
            json!({"username": "dave", "password": "dave-password"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        claim(inv2["code"].as_str().unwrap(), "dave-password-2")
            .await
            .0,
        StatusCode::OK
    );

    // A sign-in link: once, without the password; the password and the other sessions stay. Only for an
    // account with a password, made by an admin.
    let d2 = login("dave", "dave-password-2").await;
    assert_eq!(
        api("POST", "admin/sign-ins/dave", &b, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api("POST", "admin/sign-ins/nobody", &a, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    api("POST", "admin/accounts", &a, json!({"username": "erin"})).await;
    assert_eq!(
        api("POST", "admin/sign-ins/erin", &a, Value::Null).await.0,
        StatusCode::CONFLICT,
        "no password: an invite"
    );
    let (code, link) = api("POST", "admin/sign-ins/dave", &a, Value::Null).await;
    assert_eq!(code, StatusCode::OK);
    let sign_in = |code: &Value| {
        api(
            "POST",
            "sign-in",
            "",
            json!({"username": "dave", "code": code}),
        )
    };
    assert_eq!(sign_in(&json!("wrong")).await.0, StatusCode::GONE);
    assert_eq!(
        claim(link["code"].as_str().unwrap(), "dave-password-3")
            .await
            .0,
        StatusCode::GONE,
        "not an invite"
    );
    let (code, r) = sign_in(&link["code"]).await;
    assert_eq!((code, &r["username"]), (StatusCode::OK, &json!("dave")));
    assert_eq!(
        api("GET", "me", r["session"].as_str().unwrap(), Value::Null)
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(sign_in(&link["code"]).await.0, StatusCode::GONE, "used");
    assert_eq!(
        api("GET", "me", &d2, Value::Null).await.0,
        StatusCode::OK,
        "still signed in on the other phone"
    );
    login("dave", "dave-password-2").await;

    // Roles: given and taken; never your own.
    assert_eq!(
        api("PUT", "admin/roles/bob", &a, json!({"admin": true}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("GET", "admin/accounts", &b, Value::Null).await.0,
        StatusCode::OK,
        "bob is an admin now"
    );
    assert_eq!(
        api("PUT", "admin/roles/bob", &b, json!({"admin": false}))
            .await
            .0,
        StatusCode::CONFLICT,
        "not his own"
    );
    assert_eq!(
        api("PUT", "admin/roles/bob", &a, json!({"admin": false}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("GET", "admin/accounts", &b, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        account(&group, "alice").unwrap().permissions,
        galene_config::Permissions::List(vec!["present".into(), "admin".into()])
    );
    assert_eq!(
        api("PUT", "admin/roles/nobody", &a, json!({"admin": true}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );

    // Deleting: never your own; the account, its sessions and data go, and a new account
    // with the same name starts clean.
    assert_eq!(
        api("DELETE", "admin/accounts/alice", &a, Value::Null)
            .await
            .0,
        StatusCode::CONFLICT
    );
    let d = login("dave", "dave-password-2").await;
    api("PUT", "name", &d, json!({"name": "Old Dave"})).await;
    flush();
    assert!(env.data.path().join("var/calls/dave.json").exists());
    assert_eq!(
        api("DELETE", "admin/accounts/dave", &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        api("GET", "me", &d, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    flush();
    assert!(!env.data.path().join("var/calls/dave.json").exists());
    assert!(
        row(
            &api("GET", "admin/accounts", &a, Value::Null).await.1,
            "dave"
        )
        .is_none()
    );
    assert_eq!(
        api("DELETE", "admin/accounts/dave", &a, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    api("POST", "admin/accounts", &a, json!({"username": "dave"})).await;
    assert_eq!(
        row(
            &api("GET", "admin/accounts", &a, Value::Null).await.1,
            "dave"
        )
        .unwrap()["name"],
        ""
    );

    // The calls going on: none.
    assert_eq!(
        api("GET", "admin/calls", &a, Value::Null).await,
        (StatusCode::OK, json!([]))
    );
}

#[tokio::test]
async fn admin_passwords() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let group = settings().group;
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let etag = config::store()
        .user_tag(&group, UserRef::Named("alice"))
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .set_user(&group, UserRef::Named("alice"), &etag, &desc)
        .unwrap();
    let set = |who: &str, user: &str, pw: &str| {
        let (path, who, body) = (
            format!("admin/passwords/{user}"),
            who.to_owned(),
            json!({"password": pw}),
        );
        async move { api("PUT", &path, &who, body).await }
    };

    // Only administrators, for accounts that exist, with a password the app would take.
    assert_eq!(set(&b, "bob", "new-bob-pw").await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        set(&a, "nobody", "new-bob-pw").await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(set(&a, "bob", "short").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(
        set(&a, "bob", &"x".repeat(73)).await.0,
        StatusCode::BAD_REQUEST
    );

    // Bob's phone stays signed in; only the new password signs in.
    let stale = login("bob", "bob-pw-1").await;
    config::store()
        .set_password(
            &group,
            UserRef::Named("bob"),
            Password::bcrypt("changed-in-the-file", 4).unwrap(),
        )
        .unwrap();
    let b = login("bob", "changed-in-the-file").await;
    assert_eq!(set(&a, "bob", "new-bob-pw").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.0,
        StatusCode::OK,
        "still signed in"
    );
    assert_eq!(
        api("GET", "me", &stale, Value::Null).await.0,
        StatusCode::UNAUTHORIZED,
        "ended by the change in the file"
    );
    assert_eq!(
        api(
            "POST",
            "login",
            "",
            json!({"username": "bob", "password": "changed-in-the-file"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    login("bob", "new-bob-pw").await;

    // An invited account: its password set here, its invite gone (it would sign in like a sign-in link).
    let (_, inv) = api("POST", "admin/accounts", &a, json!({"username": "dave"})).await;
    assert_eq!(
        set(&a, "dave", "dave-password").await.0,
        StatusCode::NO_CONTENT
    );
    let dave = api("GET", "admin/accounts", &a, Value::Null)
        .await
        .1
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["username"] == "dave")
        .cloned()
        .unwrap();
    assert_eq!(
        (&dave["password"], &dave["invite"]),
        (&json!(true), &Value::Null)
    );
    assert_eq!(
        api(
            "POST",
            "sign-in",
            "",
            json!({"username": "dave", "code": inv["code"]})
        )
        .await
        .0,
        StatusCode::GONE
    );
    assert_eq!(
        api(
            "POST",
            "claim",
            "",
            json!({"username": "dave", "code": inv["code"], "password": "other-pw-1"})
        )
        .await
        .0,
        StatusCode::GONE
    );
    login("dave", "dave-password").await;
}

/// The server's name: set by an administrator, required (never blank), shown to every app.
#[tokio::test]
async fn server_name() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let group = settings().group;
    let etag = config::store()
        .user_tag(&group, UserRef::Named("alice"))
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .set_user(&group, UserRef::Named("alice"), &etag, &desc)
        .unwrap();
    let mut eb = listen(&b);

    // None yet: the back office asks for one; the apps show none.
    assert_eq!(
        api("GET", "admin/server", &a, Value::Null).await,
        (
            StatusCode::OK,
            json!({"name": "", "version": crate::VERSION})
        )
    );
    // The server and the app carry one version (CHANGELOG.md).
    assert!(
        include_str!("../../android/app/build.gradle.kts").contains(concat!(
            "versionName = \"",
            env!("CARGO_PKG_VERSION"),
            "\""
        )),
        "Cargo.toml and android/app/build.gradle.kts have different versions"
    );
    assert_eq!(api("GET", "me", &b, Value::Null).await.1["server"], "");
    // Only administrators.
    assert_eq!(
        api("GET", "admin/server", &b, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api("PUT", "admin/server", &b, json!({"name": "Mine"}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    // Never blank, never too long or with control characters.
    for bad in ["", "   ", &"x".repeat(65), "a\nb"] {
        assert_eq!(
            api("PUT", "admin/server", &a, json!({"name": bad})).await.0,
            StatusCode::BAD_REQUEST,
            "{bad:?}"
        );
    }
    assert_eq!(
        api(
            "PUT",
            "admin/server",
            &a,
            json!({"name": "  Home server  "})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    // Open apps hear of it at once; the others read it from GET me.
    assert_eq!(
        eb.wait("server").await,
        json!({"type": "server", "name": "Home server"})
    );
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.1["server"],
        "Home server"
    );
    assert_eq!(
        api("GET", "admin/server", &a, Value::Null).await.1,
        json!({"name": "Home server", "version": crate::VERSION})
    );
    // Kept across a restart.
    init(env.data.path(), env._groups.path());
    assert_eq!(
        api("GET", "admin/server", &a, Value::Null).await.1,
        json!({"name": "Home server", "version": crate::VERSION})
    );
}

/// The back office sets up someone's phone: their contacts, photo, simple mode and language.
#[tokio::test]
async fn setting_up_a_phone() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let group = settings().group;
    let etag = config::store()
        .user_tag(&group, UserRef::Named("alice"))
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .set_user(&group, UserRef::Named("alice"), &etag, &desc)
        .unwrap();
    let mut eb = listen(&b);
    let row = |list: Value| {
        list.as_array()
            .unwrap()
            .iter()
            .find(|r| r["username"] == "bob")
            .cloned()
            .unwrap()
    };

    // Nobody chose anything yet: each device keeps its own language.
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.1["settings"],
        json!({"simple": false, "lang": "", "voice": false, "night": {"from": 22, "to": 7}, "theme": "", "clock": "", "say": null, "flash": null})
    );
    // Only administrators, and only for accounts that exist.
    assert_eq!(
        api("PUT", "admin/settings/alice", &b, json!({"simple": true}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api("PUT", "admin/contacts/alice/bob", &b, Value::Null)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        raw(
            "PUT",
            "admin/avatars/alice",
            &b,
            vec![0xff, 0xd8, 0xff, 0xd9]
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        api("PUT", "admin/settings/nobody", &a, json!({"simple": true}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("PUT", "admin/contacts/nobody/bob", &a, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("PUT", "admin/contacts/bob/nobody", &a, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        api("PUT", "admin/contacts/bob/bob", &a, Value::Null)
            .await
            .0,
        StatusCode::BAD_REQUEST
    );

    // Settings: bob's phone hears at once.
    for bad in [
        json!({"lang": "de"}),
        json!({"theme": "purple"}),
        json!({"clock": "13"}),
        json!({"clock": ""}),
        json!({"say": "yes"}),
    ] {
        assert_eq!(
            api("PUT", "admin/settings/bob", &a, bad.clone()).await.0,
            StatusCode::BAD_REQUEST,
            "{bad}"
        );
    }
    assert_eq!(
        api(
            "PUT",
            "admin/settings/bob",
            &a,
            json!({"simple": true, "lang": "fa", "voice": true, "night": {"from": 22, "to": 7}, "theme": "dark", "clock": "12", "say": true, "flash": false})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        eb.wait("settings").await["settings"],
        json!({"simple": true, "lang": "fa", "voice": true, "night": {"from": 22, "to": 7}, "theme": "dark", "clock": "12", "say": true, "flash": false})
    );
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.1["settings"],
        json!({"simple": true, "lang": "fa", "voice": true, "night": {"from": 22, "to": 7}, "theme": "dark", "clock": "12", "say": true, "flash": false})
    );
    // The user changes one; the other stays.
    assert_eq!(
        api("PUT", "settings", &b, json!({"simple": false})).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        eb.wait("settings").await["settings"],
        json!({"simple": false, "lang": "fa", "voice": true, "night": {"from": 22, "to": 7}, "theme": "dark", "clock": "12", "say": true, "flash": false})
    );
    assert_eq!(
        row(api("GET", "admin/accounts", &a, Value::Null).await.1)["settings"],
        json!({"simple": false, "lang": "fa", "voice": true, "night": {"from": 22, "to": 7}, "theme": "dark", "clock": "12", "say": true, "flash": false})
    );

    // Contacts, in the order added.
    assert_eq!(
        api("PUT", "admin/contacts/bob/carol", &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    eb.wait("contacts").await;
    assert_eq!(
        api("PUT", "admin/contacts/bob/alice", &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    eb.wait("contacts").await;
    let names = |v: Value| {
        v.as_array()
            .unwrap()
            .iter()
            .map(|c| c["username"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(api("GET", "contacts", &b, Value::Null).await.1),
        ["carol", "alice"]
    );
    assert_eq!(
        row(api("GET", "admin/accounts", &a, Value::Null).await.1)["contacts"],
        json!(["carol", "alice"])
    );
    assert_eq!(
        api("DELETE", "admin/contacts/bob/carol", &a, Value::Null)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    eb.wait("contacts").await;
    assert_eq!(
        names(api("GET", "contacts", &b, Value::Null).await.1),
        ["alice"]
    );

    // The photo, checked as the user's own is; bob and his contacts see it.
    assert_eq!(
        raw("PUT", "admin/avatars/bob", &a, b"<svg>".to_vec())
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    let jpeg = jpeg(100);
    let (code, _, body) = raw("PUT", "admin/avatars/bob", &a, jpeg.clone()).await;
    assert_eq!(code, StatusCode::OK);
    let v = serde_json::from_slice::<Value>(&body).unwrap()["avatar"]
        .as_u64()
        .unwrap();
    assert_eq!(eb.wait("profile").await["avatar"], v);
    assert_eq!(raw("GET", "avatars/bob", &a, vec![]).await.2, jpeg);
    assert_eq!(
        raw("DELETE", "admin/avatars/bob", &a, vec![]).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(eb.wait("profile").await["avatar"], 0);
    eb.close();
}

#[tokio::test]
async fn invite_links() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let go = |path: &str, ua: &str| {
        let r = HttpRequest::builder()
            .uri(format!("http://calls.example:8443{path}"))
            .header("User-Agent", ua)
            .body(Body::empty())
            .unwrap();
        async move {
            let res = web::router().oneshot(r).await.unwrap();
            (
                res.status(),
                res.headers()
                    .get("location")
                    .map(|v| v.to_str().unwrap().to_owned())
                    .unwrap_or_default(),
            )
        }
    };
    let phone = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
    let in_app = "Mozilla/5.0 (Linux; Android 15; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0 Mobile Safari/537.36";
    let desktop = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

    // A plain-http server: the app only opens https, so everyone gets the web page.
    assert_eq!(
        go("/invite/bob", phone).await,
        (
            StatusCode::FOUND,
            "http://calls.example:8443/calls/#u=bob".into()
        )
    );

    let config = r#"{"writableGroups": true, "proxyURL": "https://calls.example:8443"}"#;
    fs::write(env.data.path().join("config.json"), config).unwrap();
    config::init(env._groups.path(), env.data.path());
    assert_eq!(
        go("/invite/bob", desktop).await.1,
        "https://calls.example:8443/calls/#u=bob"
    );
    assert_eq!(
        go("/invite/bob", in_app).await.1,
        "https://calls.example:8443/calls/#u=bob",
        "a web view can't open apps"
    );
    // Only the Play app opens it: any app can claim twogether://, and invite links carry codes.
    let fallback = "https%3A%2F%2Fcalls.example%3A8443%2Fcalls%2F%23u%3Dbob";
    let want = format!(
        "intent://calls.example:8443/calls/?u=bob#Intent;scheme=twogether;package=you.me.twogether;S.browser_fallback_url={fallback};end"
    );
    assert_eq!(go("/invite/bob", phone).await, (StatusCode::FOUND, want));
    // Whatever a username holds can't break out of its place in the URL.
    let (_, odd) = go("/invite/a%3Bb%23c%20d", phone).await;
    assert!(
        odd.starts_with("intent://calls.example:8443/calls/?u=a%3Bb%23c%20d#Intent;"),
        "{odd}"
    );
    assert_eq!(go("/invite/..", phone).await.0, StatusCode::NOT_FOUND);
    let (_, with_code) = go("/invite/bob?code=Ab1_-x", phone).await;
    assert!(
        with_code.starts_with("intent://calls.example:8443/calls/?u=bob&code=Ab1_-x#Intent;"),
        "{with_code}"
    );
    assert!(
        with_code.contains("%23u%3Dbob%26code%3DAb1_-x;end"),
        "{with_code}"
    );
    assert_eq!(
        go("/invite/bob?code=Ab1_-x", desktop).await.1,
        "https://calls.example:8443/calls/#u=bob&code=Ab1_-x"
    );
    assert_eq!(
        go("/invite/bob?code=a%23b", desktop).await.1,
        "https://calls.example:8443/calls/#u=bob",
        "not a code"
    );
    assert_eq!(
        go("/invite/bob?signin=Zz9", desktop).await.1,
        "https://calls.example:8443/calls/#u=bob&signin=Zz9"
    );
    let (_, signin) = go("/invite/bob?signin=Zz9", phone).await;
    assert!(
        signin.starts_with(
            "intent://calls.example:8443/calls/?u=bob&signin=Zz9#Intent;scheme=twogether;package=you.me.twogether;"
        ),
        "{signin}"
    );
}

#[tokio::test]
async fn first_administrator() {
    let _serial = galene::SERIAL.lock().await;
    galene::set_app(crate::app());
    galene::init_test_server(true, &env::temp_dir());
    let env = Env {
        _groups: tempfile::tempdir().unwrap(),
        data: tempfile::tempdir().unwrap(),
    };
    let (groups, data) = (&env._groups, &env.data);
    config::init(groups.path(), data.path());
    init(data.path(), groups.path());

    // A new server: the back office may add accounts, and the account admin comes with an invite.
    let code = first_run(data.path()).expect("an invite for admin");
    assert_eq!(
        fs::read_to_string(data.path().join("config.json")).unwrap(),
        "{\"writableGroups\": true}\n"
    );
    let (code_, v) = api(
        "POST",
        "claim",
        "",
        json!({"username": "admin", "code": code, "password": "admin-password"}),
    )
    .await;
    assert_eq!(code_, StatusCode::OK, "{v}");
    let session = v["session"].as_str().unwrap().to_owned();
    let (code_, v) = api("GET", "admin/accounts", &session, Value::Null).await;
    assert_eq!(
        (code_, v[0]["username"].as_str(), v[0]["admin"].as_bool()),
        (StatusCode::OK, Some("admin"), Some(true))
    );
    assert_eq!(
        api(
            "POST",
            "admin/accounts",
            &session,
            json!({"username": "grandma"})
        )
        .await
        .0,
        StatusCode::CREATED
    );

    // Then nothing more, and a config.json stays as it is.
    fs::write(data.path().join("config.json"), "{}").unwrap();
    assert_eq!(first_run(data.path()), None);
    assert_eq!(
        fs::read_to_string(data.path().join("config.json")).unwrap(),
        "{}"
    );
}

/// A raw request (the picture endpoints don't take JSON): status, headers and body.
async fn raw(
    method: &str,
    path: &str,
    session: &str,
    body: Vec<u8>,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    let mut r = HttpRequest::builder()
        .method(method)
        .uri(format!("http://localhost/calls-api/v1/{path}"));
    if !session.is_empty() {
        r = r.header("Authorization", format!("Bearer {session}"));
    }
    let res = web::router()
        .oneshot(r.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let (parts, body) = res.into_parts();
    (
        parts.status,
        parts.headers,
        body::to_bytes(body, usize::MAX).await.unwrap().to_vec(),
    )
}

#[tokio::test]
async fn avatars() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    api("PUT", "contacts/alice", &b, Value::Null).await;
    let mut eb = listen(&b);

    assert_eq!(
        raw("PUT", "avatar", "", jpeg(10)).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        raw("PUT", "avatar", &a, b"<svg onload=alert(1)>".to_vec())
            .await
            .0,
        StatusCode::BAD_REQUEST,
        "not a JPEG"
    );
    assert_eq!(
        raw("PUT", "avatar", &a, jpeg(256 * 1024)).await.0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    // What it says it is counts too: a few bytes can claim more pixels than a phone can hold.
    for (w, h, code) in [
        (2048, 2048, StatusCode::OK),
        (2049, 64, StatusCode::PAYLOAD_TOO_LARGE),
        (64, 65535, StatusCode::PAYLOAD_TOO_LARGE),
        (0, 64, StatusCode::BAD_REQUEST),
    ] {
        let sent = raw("PUT", "avatar", &a, jpeg_sized(w, h, 10)).await.0;
        assert_eq!(sent, code, "{w} × {h}");
    }
    // No frame header, or one cut short: not a picture.
    for bytes in [
        [&[0xff, 0xd8, 0xff, 0xe0][..], &[7; 100], &[0xff, 0xd9]].concat(),
        vec![0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 0xff, 0xd9],
        vec![0xff, 0xd8, 0xff, 0xd9],
    ] {
        let sent = raw("PUT", "avatar", &a, bytes).await.0;
        assert_eq!(sent, StatusCode::BAD_REQUEST);
    }
    assert_eq!(
        raw("DELETE", "avatar", &a, vec![]).await.0,
        StatusCode::NO_CONTENT
    );
    eb.pending(); // bob heard of the one that was taken, and of its removal
    assert_eq!(
        raw("GET", "avatars/alice", &b, vec![]).await.0,
        StatusCode::NOT_FOUND,
        "none yet"
    );

    let (code, _, body) = raw("PUT", "avatar", &a, jpeg(1000)).await;
    assert_eq!(code, StatusCode::OK);
    let v1 = serde_json::from_slice::<Value>(&body).unwrap()["avatar"]
        .as_u64()
        .unwrap();
    assert!(v1 > 0);
    let ev = eb.wait("profile").await;
    assert_eq!(
        ev,
        json!({"type": "profile", "username": "alice", "name": "", "avatar": v1})
    );
    assert_eq!(api("GET", "me", &a, Value::Null).await.1["avatar"], v1);
    assert_eq!(
        api("GET", "contacts", &b, Value::Null).await.1[0]["avatar"],
        v1
    );

    // Any signed-in user may fetch it, nobody else; served so it can't be taken for a page.
    assert_eq!(
        raw("GET", "avatars/alice", "", vec![]).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (code, headers, body) = raw("GET", &format!("avatars/alice?v={v1}"), &b, vec![]).await;
    assert_eq!((code, body), (StatusCode::OK, jpeg(1000)));
    assert_eq!(headers["content-type"], "image/jpeg");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert_eq!(
        headers["cache-control"],
        "private, max-age=31536000, immutable"
    );
    assert!(
        headers["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("sandbox")
    );
    assert_eq!(
        raw("GET", "avatars/..%2Fcall-sessions", &b, vec![]).await.0,
        StatusCode::NOT_FOUND
    );

    // A new picture gets a new version; calls and history carry it.
    let (_, _, body) = raw("PUT", "avatar", &a, jpeg(2000)).await;
    let v2 = serde_json::from_slice::<Value>(&body).unwrap()["avatar"]
        .as_u64()
        .unwrap();
    assert!(v2 > v1);
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    assert_eq!(eb.wait("incoming").await["call"]["avatar"], v2);
    assert_eq!(history(&b).await[0]["avatar"], v2);
    api(
        "POST",
        &format!("calls/{}/cancel", call["id"].as_str().unwrap()),
        &a,
        Value::Null,
    )
    .await;

    // Kept across restarts; deleting it removes the file and tells the contacts.
    init(env.data.path(), env._groups.path());
    assert_eq!(raw("GET", "avatars/alice", &b, vec![]).await.2, jpeg(2000));
    let mut eb = listen(&b);
    assert_eq!(
        raw("DELETE", "avatar", &a, vec![]).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(eb.wait("profile").await["avatar"], 0);
    assert_eq!(
        raw("GET", "avatars/alice", &b, vec![]).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(api("GET", "me", &a, Value::Null).await.1["avatar"], 0);

    // A version only once its picture is on disk: one that can't be written gets none.
    let avatars = env.data.path().join("var/calls/avatars");
    fs::remove_dir_all(&avatars).unwrap();
    fs::write(&avatars, "not a directory").unwrap();
    assert_eq!(
        raw("PUT", "avatar", &a, jpeg(100)).await.0,
        StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(api("GET", "me", &a, Value::Null).await.1["avatar"], 0);
    assert!(eb.pending().iter().all(|e| e["type"] != "profile"));
}

// ---------- push ----------

#[derive(Default)]
struct Mock {
    token_requests: Vec<Value>,
    messages: Vec<Value>,
}

/// A local stand-in for Google's token endpoint and FCM.
async fn mock_fcm(seen: Arc<Mutex<Mock>>) -> String {
    use rsa::pkcs8::DecodePrivateKey;
    use rsa::signature::Verifier;
    let public = rsa::PrivateKey::from_pkcs8_pem(TEST_KEY)
        .unwrap()
        .to_public_key();
    let verifier = VerifyingKey::<Sha256>::new(public);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let s1 = seen.clone();
    let app = Router::new()
        .route(
            "/token",
            post(move |body: Bytes| async move {
                let form: HashMap<String, String> = form_urlencoded::parse(&body).into_owned().collect();
                assert_eq!(form["grant_type"], "urn:ietf:params:oauth:grant-type:jwt-bearer");
                let parts: Vec<&str> = form["assertion"].split('.').collect();
                let b64 = |s: &str| URL_SAFE_NO_PAD.decode(s).unwrap();
                let sig = Signature::try_from(b64(parts[2]).as_slice()).unwrap();
                verifier.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).expect("RS256 signature");
                let header: Value = serde_json::from_slice(&b64(parts[0])).unwrap();
                assert_eq!(header["alg"], "RS256");
                let claims: Value = serde_json::from_slice(&b64(parts[1])).unwrap();
                s1.lock().token_requests.push(claims);
                reply(StatusCode::OK, json!({"access_token": "access-1", "expires_in": 3600, "token_type": "Bearer"}))
            }),
        )
        .route(
            "/v1/projects/{project}/messages:send",
            post(move |UrlPath(project): UrlPath<String>, headers: HeaderMap, body: Bytes| async move {
                assert_eq!(project, "test-project");
                assert_eq!(headers["authorization"], "Bearer access-1");
                let m: Value = serde_json::from_slice(&body).unwrap();
                let dead = m["message"]["token"] == "dead-device";
                let slow = m["message"]["token"] == "slow-device";
                seen.lock().messages.push(m);
                if slow {
                    // Holds up the one sender: what comes meanwhile waits in the queue.
                    tokio_time::sleep(Duration::from_millis(500)).await;
                }
                if dead {
                    let details = json!([{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": "UNREGISTERED"}]);
                    return reply(StatusCode::NOT_FOUND, json!({"error": {"code": 404, "status": "NOT_FOUND", "details": details}}));
                }
                reply(StatusCode::OK, json!({"name": "projects/test-project/messages/1"}))
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

async fn until(what: &str, f: impl Fn() -> bool) {
    let t0 = Instant::now();
    while !f() {
        assert!(
            t0.elapsed() < Duration::from_secs(10),
            "timed out waiting for {what}"
        );
        tokio_time::sleep(Duration::from_millis(20)).await;
    }
}

fn tokens_of(user: &str) -> Vec<String> {
    lock()
        .user(user)
        .push
        .iter()
        .map(|p| p.token.clone())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn push_messages() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let seen = Arc::new(Mutex::new(Mock::default()));
    let base = mock_fcm(seen.clone()).await;
    let key = json!({
        "type": "service_account",
        "project_id": "test-project",
        "client_email": "twogether@test-project.iam.gserviceaccount.com",
        "private_key": TEST_KEY,
        "token_uri": format!("{base}/token"),
    });
    fs::write(env.data.path().join("fcm.json"), key.to_string()).unwrap();
    fs::write(env.data.path().join("calls.json"), r#"{"fcm": "fcm.json"}"#).unwrap();
    push::ENDPOINTS.write().fcm = base.clone();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1,
        json!({"registration": false, "push": true})
    );
    // The Firebase app's public IDs, from the console's google-services.json, for the app to set up Firebase.
    let services = |packages: &[&str]| {
        let mut client = vec![
            json!({"client_info": {"mobilesdk_app_id": "1:123456789012:android:other", "android_client_info": {"package_name": "com.example.other"}},
            "api_key": [{"current_key": "AIza-other"}]}),
        ];
        for p in packages {
            let tag = if *p == "you.me.twogether" {
                "play"
            } else {
                "abc"
            };
            client.push(json!({"client_info": {"mobilesdk_app_id": format!("1:123456789012:android:{tag}"), "android_client_info": {"package_name": p}},
                "api_key": [{"current_key": format!("AIza-{tag}")}]}));
        }
        json!({
            "project_info": {"project_number": "123456789012", "project_id": "test-project", "storage_bucket": "test-project.appspot.com"},
            "client": client,
            "configuration_version": "1",
        }).to_string()
    };
    let (apk, play) = (
        json!({"appId": "1:123456789012:android:abc", "apiKey": "AIza-abc"}),
        json!({"appId": "1:123456789012:android:play", "apiKey": "AIza-play"}),
    );
    fs::write(
        env.data.path().join("google-services.json"),
        services(&["app.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"],
        json!({"projectId": "test-project", "senderId": "123456789012", "appId": apk["appId"], "apiKey": apk["apiKey"], "apps": {"app.twogether": apk}})
    );
    // The Play app (you.me.twogether) beside the APK: apps before 1.9 keep the APK's at the top.
    fs::write(
        env.data.path().join("google-services.json"),
        services(&["you.me.twogether", "app.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"],
        json!({"projectId": "test-project", "senderId": "123456789012", "appId": apk["appId"], "apiKey": apk["apiKey"],
            "apps": {"app.twogether": apk, "you.me.twogether": play}})
    );
    fs::write(
        env.data.path().join("google-services.json"),
        services(&["you.me.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"]["appId"],
        play["appId"]
    );
    fs::write(
        env.data.path().join("google-services.json"),
        services(&["com.example.third"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1,
        json!({"registration": false, "push": true})
    );

    let (a, b, b_phone) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("bob", "bob-pw-1").await,
    );
    for (s, t, host) in [
        (&b, "bob-device", "localhost"),
        (&b, "dead-device", "localhost"),
        (&b_phone, "bob-phone", "phone.example:8443"),
    ] {
        let (code, _) = api_via(
            host,
            "POST",
            "push",
            s,
            json!({"token": t, "platform": "android"}),
        )
        .await;
        assert_eq!(code, StatusCode::NO_CONTENT);
    }
    assert_eq!(
        api("POST", "push", &b, json!({"token": ""})).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api(
            "POST",
            "push",
            &b,
            json!({"token": "ab/../x", "platform": "ios"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api(
            "POST",
            "push",
            &b,
            json!({"token": "ab12", "platform": "windows"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(tokens_of("bob"), ["bob-device", "dead-device", "bob-phone"]);

    // The caller reaches the server under yet another address: each device gets its own.
    let (_, call) = api_via(
        "caller.example",
        "POST",
        "calls",
        &a,
        json!({"to": "bob", "video": true}),
    )
    .await;
    let id = call["id"].as_str().unwrap().to_owned();
    until("incoming pushes", || seen.lock().messages.len() == 3).await;
    {
        let m = seen.lock();
        let msg = &m.messages[0]["message"];
        assert_eq!(msg["token"], "bob-device");
        assert_eq!(
            msg["data"],
            json!({"type": "incoming", "id": id, "caller": "alice", "name": "", "avatar": "0", "video": "1", "server": "http://localhost"})
        );
        assert_eq!(msg["android"], json!({"priority": "high", "ttl": "45s"}));
        let phone = m
            .messages
            .iter()
            .find(|m| m["message"]["token"] == "bob-phone")
            .unwrap();
        assert_eq!(
            phone["message"]["data"]["server"],
            "http://phone.example:8443"
        );
        assert_eq!(m.token_requests.len(), 1);
        let claims = &m.token_requests[0];
        assert_eq!(
            (&claims["iss"], &claims["aud"]),
            (
                &json!("twogether@test-project.iam.gserviceaccount.com"),
                &json!(format!("{base}/token"))
            )
        );
        assert_eq!(
            claims["scope"],
            "https://www.googleapis.com/auth/firebase.messaging"
        );
        assert_eq!(
            claims["exp"].as_u64().unwrap() - claims["iat"].as_u64().unwrap(),
            3600
        );
    }
    until("the unregistered token dropped", || {
        !tokens_of("bob").contains(&"dead-device".to_string())
    })
    .await;

    // Answered on the phone: the other device stops ringing, the phone isn't told.
    api("POST", &format!("calls/{id}/accept"), &b_phone, Value::Null).await;
    until("cancelled push", || seen.lock().messages.len() == 4).await;
    {
        let m = seen.lock();
        let msg = &m.messages[3]["message"];
        let data = json!({"type": "cancelled", "id": id, "server": "http://localhost"});
        assert_eq!(
            (&msg["token"], &msg["data"]),
            (&json!("bob-device"), &data),
            "answered elsewhere: not missed"
        );
        assert_eq!(msg["android"], json!({"priority": "high"}));
    }
    api("POST", &format!("calls/{id}/end"), &a, Value::Null).await;

    // Cancelled by the caller: missed on every device, with who called; the access token is reused.
    api("PUT", "name", &a, json!({"name": "Alice Liddell"})).await;
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    until("incoming pushes", || seen.lock().messages.len() == 6).await;
    assert_eq!(seen.lock().messages[4]["message"]["data"]["video"], "0");
    api("POST", &format!("calls/{id}/cancel"), &a, Value::Null).await;
    until("cancelled pushes", || seen.lock().messages.len() == 8).await;
    for m in &seen.lock().messages[6..] {
        let server = if m["message"]["token"] == "bob-phone" {
            "http://phone.example:8443"
        } else {
            "http://localhost"
        };
        let missed = json!({"type": "cancelled", "id": id, "missed": "1", "caller": "alice", "name": "Alice Liddell", "avatar": "0", "video": "0", "server": server});
        assert_eq!(m["message"]["data"], missed);
    }
    assert_eq!(seen.lock().token_requests.len(), 1);

    // Ring status: how bob's phones ring reaches alice, the most audible one kept. Only someone in
    // bob's contacts can have them ring louder: an Android push of the call again, marked loud.
    let mut ea = listen(&a);
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    until("incoming pushes", || seen.lock().messages.len() == 10).await;
    let ring = |s: &str, body: Value| {
        let (s, path) = (s.to_owned(), format!("calls/{id}/ringer"));
        async move { api("POST", &path, &s, body).await.0 }
    };
    assert_eq!(
        ring(&a, json!({"ringer": "sound"})).await,
        StatusCode::CONFLICT,
        "only the callee says"
    );
    assert_eq!(
        ring(&b, json!({"ringer": "deafening"})).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        ring(&b, json!({"ringer": "silent", "dnd": true})).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        ea.wait("ringer").await,
        json!({"type": "ringer", "id": id, "ringer": {"ringer": "silent", "volume": null, "dnd": true}})
    );
    assert_eq!(
        ring(&b_phone, json!({"ringer": "sound", "volume": 250})).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        ea.wait("ringer").await["ringer"],
        json!({"ringer": "sound", "volume": 100, "dnd": false})
    );
    assert_eq!(
        ring(&b, json!({"ringer": "vibrate"})).await,
        StatusCode::NO_CONTENT
    );
    let louder = format!("calls/{id}/louder");
    assert_eq!(
        api("POST", &louder, &b, Value::Null).await.0,
        StatusCode::CONFLICT,
        "only the caller"
    );
    assert_eq!(
        api("POST", &louder, &a, Value::Null).await.0,
        StatusCode::FORBIDDEN,
        "alice isn't in bob's contacts"
    );
    api("PUT", "contacts/alice", &b, Value::Null).await;
    // Not in his night: 23 hours of it from now, or none.
    let hour = jiff::Timestamp::now()
        .in_tz("Asia/Kathmandu")
        .unwrap()
        .hour()
        .unsigned_abs();
    let zone = json!({"timezone": "Asia/Kathmandu"});
    assert_eq!(
        api("PUT", "timezone", &b, zone).await.0,
        StatusCode::NO_CONTENT
    );
    let night = json!({"night": {"from": hour, "to": (hour + 23) % 24}});
    api("PUT", "settings", &b, night).await;
    assert_eq!(
        api("POST", &louder, &a, Value::Null).await,
        (StatusCode::CONFLICT, json!({"error": "night there"}))
    );
    let night = json!({"night": {"from": hour, "to": hour}});
    api("PUT", "settings", &b, night).await;
    assert_eq!(
        api("POST", &louder, &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    until("loud pushes", || seen.lock().messages.len() == 12).await;
    for m in &seen.lock().messages[10..] {
        assert_eq!(m["message"]["data"]["loud"], "1");
        assert_eq!(m["message"]["data"]["type"], "incoming");
    }
    assert!(
        ea.pending().iter().all(|e| e["type"] != "ringer"),
        "vibrate is less than sound: not sent"
    );
    // Once a call: asked again, nothing more is sent (the next push is the answer's).
    for _ in 0..3 {
        assert_eq!(
            api("POST", &louder, &a, Value::Null).await.0,
            StatusCode::NO_CONTENT
        );
    }
    api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    until("cancelled push", || seen.lock().messages.len() == 13).await;
    assert_eq!(
        seen.lock().messages[12]["message"]["data"]["type"],
        "cancelled"
    );
    assert_eq!(
        api("POST", &louder, &a, Value::Null).await.0,
        StatusCode::CONFLICT,
        "answered"
    );
    assert_eq!(
        ring(&b, json!({"ringer": "loud"})).await,
        StatusCode::CONFLICT,
        "answered"
    );
    api("POST", &format!("calls/{id}/end"), &a, Value::Null).await;
    ea.close();

    // A device moves to the account that registers it last; logout drops a session's tokens.
    let c = login("carol", "carol-pw").await;
    assert_eq!(
        api("POST", "push", &c, json!({"token": "bob-phone"}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(tokens_of("bob"), ["bob-device"]);
    assert_eq!(tokens_of("carol"), ["bob-phone"]);
    api("POST", "logout", &c, Value::Null).await;
    assert!(tokens_of("carol").is_empty());
    assert_eq!(
        api("DELETE", "push/bob-device", &b, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert!(tokens_of("bob").is_empty());

    // Declined on one device: the others are told.
    for (s, t) in [(&b, "bob-device"), (&b_phone, "bob-phone")] {
        api("POST", "push", s, json!({"token": t})).await;
    }
    let n = seen.lock().messages.len();
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    until("incoming pushes", || seen.lock().messages.len() == n + 2).await;
    api(
        "POST",
        &format!("calls/{}/decline", call["id"].as_str().unwrap()),
        &b,
        Value::Null,
    )
    .await;
    until("cancelled push", || seen.lock().messages.len() == n + 3).await;
    let msg = seen.lock().messages[n + 2]["message"].clone();
    assert_eq!(msg["token"], "bob-phone");
    assert_eq!(
        msg["data"],
        json!({"type": "cancelled", "id": call["id"], "server": "http://localhost"}),
        "declined: not missed"
    );

    // Not answered in time: missed.
    lock().ring_timeout = Duration::from_millis(300);
    let n = seen.lock().messages.len();
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    until("missed pushes", || seen.lock().messages.len() == n + 4).await;
    let missed = json!({"type": "cancelled", "id": call["id"], "missed": "1", "caller": "alice", "name": "Alice Liddell", "avatar": "0", "video": "1", "server": "http://localhost"});
    assert!(
        seen.lock().messages[n + 2..]
            .iter()
            .all(|m| m["message"]["data"] == missed)
    );

    // Someone added who doesn't answer in time, or still rings when the call ends: missed, from
    // whoever added them.
    let c = login("carol", "carol-pw").await;
    api("POST", "push", &c, json!({"token": "carol-phone"})).await;
    let n = seen.lock().messages.len();
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    api(
        "POST",
        &format!("calls/{id}/add"),
        &b,
        json!({"to": "carol"}),
    )
    .await;
    // Two incoming for bob, one cancelled for his other phone, carol's incoming and missed.
    until("carol's missed push", || {
        seen.lock().messages.len() == n + 5
    })
    .await;
    let from_bob = json!({"type": "cancelled", "id": id, "missed": "1", "caller": "bob", "name": "", "avatar": "0", "video": "1", "server": "http://localhost"});
    let last = || seen.lock().messages.last().unwrap()["message"].clone();
    assert_eq!(
        (last()["token"].clone(), last()["data"].clone()),
        (json!("carol-phone"), from_bob.clone())
    );
    lock().ring_timeout = Duration::from_secs(45);
    api(
        "POST",
        &format!("calls/{id}/add"),
        &b,
        json!({"to": "carol"}),
    )
    .await;
    api("POST", &format!("calls/{id}/end"), &a, Value::Null).await;
    assert!(lock().calls.contains_key(&id), "bob stays for carol");
    api("POST", &format!("calls/{id}/end"), &b, Value::Null).await;
    until("carol's second missed push", || {
        seen.lock().messages.len() == n + 7
    })
    .await;
    assert_eq!(last()["data"], from_bob);

    // A push that waited in the queue past its time isn't sent: its call has stopped ringing.
    let n = seen.lock().messages.len();
    let to = |token: &str| {
        vec![push::Target {
            user: "carol".into(),
            token: token.into(),
            server: "http://localhost".into(),
            platform: Platform::Android,
        }]
    };
    let ring = json!({"type": "incoming", "id": "x"});
    push::send(to("too-late"), ring.clone(), Some(Duration::ZERO));
    push::send(to("in-time"), ring, Some(Duration::from_secs(30)));
    until("the push in time", || seen.lock().messages.len() == n + 1).await;
    let m = last();
    assert_eq!(
        (&m["token"], &m["android"]["ttl"]),
        (&json!("in-time"), &json!("30s"))
    );

    // A call that ends while its pushes still wait in the queue costs neither its incoming nor
    // its cancelled push (a burst of calls would hold up everyone's ringing); a loud ring that
    // waits goes too, but the cancelled push follows a ring that went.
    let n = seen.lock().messages.len();
    let ring = Some(Duration::from_secs(30));
    push::send(
        to("carol-tablet"),
        json!({"type": "incoming", "id": "y"}),
        ring,
    );
    until("the ring", || seen.lock().messages.len() == n + 1).await;
    push::send(
        to("slow-device"),
        json!({"type": "incoming", "id": "z"}),
        ring,
    );
    assert_eq!(tokens_of("bob"), ["bob-device", "bob-phone"]);
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let cancel = format!("calls/{}/cancel", call["id"].as_str().unwrap());
    api("POST", &cancel, &a, Value::Null).await;
    let loud = json!({"type": "incoming", "id": "y", "loud": "1"});
    push::send(to("carol-tablet"), loud, ring);
    push::send(
        to("carol-tablet"),
        json!({"type": "cancelled", "id": "y"}),
        None,
    );
    until("the cancelled push", || seen.lock().messages.len() == n + 3).await;
    tokio_time::sleep(Duration::from_millis(300)).await;
    let sent: Vec<Value> = seen.lock().messages[n..]
        .iter()
        .map(|m| json!([m["message"]["token"], m["message"]["data"]["type"]]))
        .collect();
    assert_eq!(
        sent,
        [
            json!(["carol-tablet", "incoming"]),
            json!(["slow-device", "incoming"]),
            json!(["carol-tablet", "cancelled"])
        ]
    );
}

// ---------- the back office's past calls ----------

/// A back-office request with the admin API's credentials.
async fn admin_get(path: &str) -> (StatusCode, Value) {
    let auth = format!("Basic {}", STANDARD.encode("root:root-pw"));
    let r = HttpRequest::builder()
        .uri(format!("http://localhost/calls-api/v1/admin/{path}"))
        .header("Authorization", auth)
        .body(Body::empty())
        .unwrap();
    let res = web::router().oneshot(r).await.unwrap();
    let code = res.status();
    let body = body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

#[tokio::test]
async fn past_calls() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    assert_eq!(
        api("GET", "admin/history", &b, Value::Null).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(admin_get("history").await, (StatusCode::OK, json!([])));

    // An answered video call, its connections sampled while it goes on.
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let (id, group) = (
        call["id"].as_str().unwrap().to_owned(),
        call["group"].as_str().unwrap().to_owned(),
    );
    let (_, acc) = api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    let (_, da) = join(&group, call["token"].as_str().unwrap()).unwrap();
    let (_, db) = join(&group, acc["token"].as_str().unwrap()).unwrap();
    let conn = |bitrate: f64, loss: f64, rtt: Option<f64>| {
        let mut video =
            json!({"bitrate": bitrate, "loss": loss, "jitter": 4.0, "codec": "video/AV1"});
        if let Some(rtt) = rtt {
            video["rtt"] = json!(rtt);
        }
        json!([{"id": "c1", "tracks": [{"bitrate": 32000.0, "loss": 0.0, "codec": "audio/opus"}, video]}])
    };
    *da.stats.lock() =
        Some(json!({"up": conn(1e6, 0.02, Some(40.0)), "down": conn(5e5, 0.0, Some(60.0))}));
    *db.stats.lock() = Some(json!({"down": conn(1e6, 0.1, None)})); // sends nothing
    admin::sample(&id, &group).await;
    *da.stats.lock() =
        Some(json!({"up": conn(2e6, 0.0, Some(20.0)), "down": conn(5e5, 0.0, None)}));
    admin::sample(&id, &group).await;
    api("POST", &format!("calls/{id}/end"), &a, Value::Null).await;

    // Declined, busy, cancelled, and a group call that ends while someone added still rings.
    let (_, x) = api("POST", "calls", &c, json!({"to": "alice"})).await;
    api(
        "POST",
        &format!("calls/{}/decline", x["id"].as_str().unwrap()),
        &a,
        Value::Null,
    )
    .await;
    let (_, x) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    assert_eq!(
        api("POST", "calls", &c, json!({"to": "bob"})).await.0,
        StatusCode::CONFLICT
    );
    api(
        "POST",
        &format!("calls/{}/cancel", x["id"].as_str().unwrap()),
        &a,
        Value::Null,
    )
    .await;
    let (_, x) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let group_id = x["id"].as_str().unwrap().to_owned();
    api("POST", &format!("calls/{group_id}/accept"), &b, Value::Null).await;
    api(
        "POST",
        &format!("calls/{group_id}/add"),
        &b,
        json!({"to": "carol"}),
    )
    .await;
    api("POST", &format!("calls/{group_id}/end"), &a, Value::Null).await;
    api("POST", &format!("calls/{group_id}/end"), &b, Value::Null).await;

    let (code, list) = admin_get("history").await;
    assert_eq!(code, StatusCode::OK);
    let list = list.as_array().unwrap().clone();
    let who_what = |r: &Value| {
        (
            r["caller"].as_str().unwrap().to_owned(),
            r["callee"].as_str().unwrap().to_owned(),
            r["status"].as_str().unwrap().to_owned(),
        )
    };
    let rows: Vec<_> = list.iter().map(who_what).collect();
    let row = |c: &str, d: &str, s: &str| (c.to_owned(), d.to_owned(), s.to_owned());
    assert_eq!(
        rows,
        [
            row("alice", "bob", "completed"),
            row("alice", "bob", "cancelled"),
            row("carol", "bob", "busy"),
            row("carol", "alice", "declined"),
            row("alice", "bob", "completed")
        ],
        "newest first"
    );
    assert_eq!(
        (&list[0]["id"], &list[0]["added"]),
        (
            &json!(group_id),
            &json!([{"username": "carol", "by": "bob", "state": "missed"}])
        )
    );
    assert!(
        list[0]["quality"].as_array().unwrap().is_empty(),
        "nobody joined its group"
    );
    for r in &list[1..4] {
        assert!(
            r["answered"].is_null() && r["ended"].is_string() && r["quality"] == json!([]),
            "{r}"
        );
    }
    assert_eq!(list[2]["started"], list[2]["ended"], "busy: over at once");

    let first = &list[4];
    assert_eq!(
        (&first["id"], &first["video"], &first["added"]),
        (&json!(id), &json!(true), &json!([]))
    );
    let t = |k: &str| OffsetDateTime::parse(first[k].as_str().unwrap(), &Rfc3339).unwrap();
    assert!(t("started") <= t("answered") && t("answered") <= t("ended"));
    let quality = |u: &str| {
        first["quality"]
            .as_array()
            .unwrap()
            .iter()
            .find(|q| q["username"] == u)
            .cloned()
            .unwrap()
    };
    // Averages over the samples; loss and round-trip time the worse of the two directions.
    assert_eq!(
        quality("alice"),
        json!({"username": "alice", "codecs": ["AV1", "opus"], "loss": 0.01, "maxLoss": 0.02, "rtt": 40.0, "jitter": 4.0, "up": 1_532_000.0, "down": 532_000.0})
    );
    assert_eq!(
        quality("bob"),
        json!({"username": "bob", "codecs": ["AV1", "opus"], "loss": 0.1, "maxLoss": 0.1, "rtt": null, "jitter": 4.0, "up": 0.0, "down": 1_032_000.0})
    );

    assert_eq!(
        admin_get("history?limit=2")
            .await
            .1
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        admin_get("history?limit=lots").await.0,
        StatusCode::BAD_REQUEST
    );

    // Kept across restarts; the latest 1000.
    init(env.data.path(), env._groups.path());
    assert_eq!(admin_get("history").await.1.as_array().unwrap().len(), 5);
    for _ in 0..1100 {
        lock().log_call(json!({"status": "completed"}));
    }
    assert_eq!(
        admin_get("history?limit=5000")
            .await
            .1
            .as_array()
            .unwrap()
            .len(),
        1000
    );
}

/// Makes alice an administrator of the calls group.
fn make_alice_admin() {
    let etag = config::store()
        .user_tag("calls", UserRef::Named("alice"))
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .set_user("calls", UserRef::Named("alice"), &etag, &desc)
        .unwrap();
}

#[tokio::test]
async fn deleted_or_reset_accounts_leave_their_calls() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    make_alice_admin();
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let act = |s: &str, id: &str, what: &str, body: Value| {
        let (s, path) = (s.to_owned(), format!("calls/{id}/{what}"));
        async move { api("POST", &path, &s, body).await }
    };
    // Alice, bob and carol in a call.
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    let group = call["group"].as_str().unwrap().to_owned();
    let (_, tb) = act(&b, &id, "accept", Value::Null).await;
    act(&b, &id, "add", json!({"to": "carol"})).await;
    let (_, tc) = act(&c, &id, "accept", Value::Null).await;
    assert_eq!(lock().calls[&id].joined().len(), 3);

    // Carol's password reset (a lost phone): out of the call, her token gone.
    let (code, _) = api("POST", "admin/invites/carol", &a, json!({"reset": true})).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(lock().calls[&id].joined(), vec!["alice", "bob"]);
    until("her token revoked", || {
        permission(&group, tc["token"].as_str().unwrap()).is_err()
    })
    .await;
    assert!(permission(&group, tb["token"].as_str().unwrap()).is_ok());

    // Bob deleted: alice would be alone, so the call ends, with every token.
    assert_eq!(
        api("DELETE", "admin/accounts/bob", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert!(!lock().calls.contains_key(&id));
    until("the tokens revoked", || {
        permission(&group, call["token"].as_str().unwrap()).is_err()
    })
    .await;

    // A call still ringing for someone deleted ends as declined.
    let (code, call) = api("POST", "calls", &a, json!({"to": "carol"})).await;
    assert_eq!(code, StatusCode::CREATED, "{call}");
    let id = call["id"].as_str().unwrap().to_owned();
    api("DELETE", "admin/accounts/carol", &a, Value::Null).await;
    assert!(!lock().calls.contains_key(&id));
    assert_eq!(history(&a).await[0]["status"], "declined");
}

#[tokio::test]
async fn abuse_limits() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(true);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );

    // Calling someone busy again and again is logged once a minute, not each time.
    api("POST", "calls", &a, json!({"to": "bob"})).await;
    for _ in 0..3 {
        assert_eq!(
            api("POST", "calls", &c, json!({"to": "bob"})).await.0,
            StatusCode::CONFLICT
        );
    }
    let busy = |h: &[Value]| h.iter().filter(|e| e["status"] == "busy").count();
    assert_eq!(busy(&history(&c).await), 1);
    assert_eq!(busy(lock().log.make_contiguous()), 1);

    // A refused push registration changes nobody's devices.
    api("POST", "push", &a, json!({"token": "alice-phone"})).await;
    assert_eq!(
        api(
            "POST",
            "push",
            &b,
            json!({"token": "alice-phone", "platform": "bogus"})
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(lock().user("alice").push.len(), 1);

    // New usernames can't hide characters that would make them look like someone else's.
    for name in ["bob\u{200b}", "\u{202e}bob", " bob", "bo\u{feff}b"] {
        let (code, _) = api(
            "POST",
            "register",
            "",
            json!({"username": name, "password": "a-good-password"}),
        )
        .await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{name:?}");
    }
    assert!(clean_name("Mo\u{200f}m").is_none());
    // A Persian name with its half-space is a name, and compares as the same without it.
    assert_eq!(
        clean_name("علی\u{200c}رضا").as_deref(),
        Some("علی\u{200c}رضا")
    );
    assert_eq!(name_key("علی\u{200c}رضا"), name_key("علیرضا"));

    // Cached Basic credentials (the admin API's) only from this site's pages, or no browser.
    let basic = format!("Basic {}", STANDARD.encode("root:root-pw"));
    let admin = |origin: Option<&str>| {
        let mut r = HttpRequest::builder()
            .method("POST")
            .uri("http://localhost/calls-api/v1/admin/invites/carol")
            .header("Authorization", basic.clone());
        if let Some(o) = origin {
            r = r.header("Origin", o);
        }
        let r = r.body(Body::from(r#"{"reset": true}"#)).unwrap();
        async move { web::router().oneshot(r).await.unwrap().status() }
    };
    assert_eq!(
        admin(Some("https://evil.example")).await,
        StatusCode::FORBIDDEN
    );
    assert_eq!(admin(Some("http://localhost")).await, StatusCode::OK);
    assert_eq!(admin(None).await, StatusCode::OK);
}

#[tokio::test]
async fn password_guessing_waits() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    throttle::enable(); // as the server, from its start
    let login_as = |pw: &'static str| async move {
        api(
            "POST",
            "login",
            "",
            json!({"username": "bob", "password": pw}),
        )
        .await
        .0
    };
    for _ in 0..5 {
        assert_eq!(login_as("guess").await, StatusCode::UNAUTHORIZED);
    }
    // Now even the right password waits, answered as a wrong one; other accounts don't.
    assert_eq!(login_as("bob-pw-1").await, StatusCode::UNAUTHORIZED);
    login("alice", "alice-pw").await;
    throttle::reset();
    login("bob", "bob-pw-1").await;
}

/// A login from `peer`, as the web server sees it: the status and the body.
async fn login_from(peer: &str, user: &str, pw: &str) -> (StatusCode, Value) {
    login_via(web::router(), peer, user, pw).await
}

/// [`login_from`] through `app`, which many can share.
async fn login_via(app: Router, peer: &str, user: &str, pw: &str) -> (StatusCode, Value) {
    let peer = SocketAddr::new(peer.parse().unwrap(), 40000);
    let req = HttpRequest::builder()
        .method("POST")
        .uri("http://localhost/calls-api/v1/login")
        .extension(ConnectInfo(peer))
        .body(Body::from(
            json!({"username": user, "password": pw}).to_string(),
        ))
        .unwrap();
    let res = app.oneshot(req).await.unwrap();
    let code = res.status();
    let body = body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
    (code, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

/// Whether `user` waits for `peer`'s next password.
fn waits(peer: &str, user: &str) -> bool {
    use galene_config::throttle;
    throttle::wait("calls", user, peer.parse().ok()).is_some()
}

#[tokio::test]
async fn a_guesser_waits_alone_and_learns_no_names() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    throttle::enable();
    let (guesser, owner) = ("203.0.113.5", "203.0.113.6");
    let wrong = (
        StatusCode::UNAUTHORIZED,
        json!({"error": "wrong username or password"}),
    );
    for _ in 0..5 {
        assert_eq!(login_from(guesser, "bob", "guess").await, wrong);
        assert_eq!(login_from(guesser, "nobody", "guess").await, wrong);
    }
    // Bob's account waits, and answers even his password as a wrong one: as for a name that isn't
    // an account's, which isn't counted at all.
    assert!(waits(guesser, "bob") && !waits(guesser, "nobody"));
    for user in ["bob", "nobody"] {
        assert_eq!(login_from(guesser, user, "bob-pw-1").await, wrong, "{user}");
    }
    // Bob himself, from elsewhere, isn't kept out by someone else's guesses.
    assert_eq!(login_from(owner, "bob", "bob-pw-1").await.0, StatusCode::OK);
    throttle::reset();
}

/// Wrong Basic credentials for the back office, too, make only their sender wait, though they
/// are checked in a task of their own (in_turn), where Galène can't see the sender.
#[tokio::test]
async fn a_basic_guesser_waits_alone() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    throttle::enable();
    let (guesser, owner) = ("203.0.113.8", "203.0.113.9");
    let basic = |peer: &str, user: &str, pw: &str| {
        let creds = STANDARD.encode(format!("{user}:{pw}"));
        let peer = SocketAddr::new(peer.parse().unwrap(), 40000);
        let req = HttpRequest::builder()
            .uri("http://localhost/calls-api/v1/admin/accounts")
            .header("Authorization", format!("Basic {creds}"))
            .extension(ConnectInfo(peer))
            .body(Body::empty())
            .unwrap();
        async move { web::router().oneshot(req).await.unwrap().status() }
    };
    for _ in 0..5 {
        for user in ["root", "bob"] {
            let code = basic(guesser, user, "guess").await;
            assert_eq!(code, StatusCode::UNAUTHORIZED);
        }
    }
    assert!(waits(guesser, "bob") && !waits(owner, "bob"));
    assert_eq!(
        basic(guesser, "root", "root-pw").await,
        StatusCode::UNAUTHORIZED
    );
    // The global administrator (config.json) and bob, from elsewhere, aren't kept out.
    assert_eq!(basic(owner, "root", "root-pw").await, StatusCode::OK);
    assert_eq!(login_from(owner, "bob", "bob-pw-1").await.0, StatusCode::OK);
    throttle::reset();
}

/// The oracle a wait would be: after a flood of made-up names (which used to push an account's
/// count out of the throttle's table before theirs, or theirs before it), a waiting account still
/// answers as a made-up name does, its own password included; and so do 20 guesses at once.
#[tokio::test(flavor = "multi_thread")]
async fn a_waiting_account_answers_as_a_made_up_name() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    throttle::enable();
    let guesser = "203.0.113.7";
    for _ in 0..5 {
        login_from(guesser, "bob", "guess").await;
    }
    assert!(waits(guesser, "bob"));
    // More than the table holds (10,000) had each counted for its sender and for everyone.
    let (app, mut flood) = (web::router(), JoinSet::new());
    for i in 0..6000 {
        let (app, peer, name) = (
            app.clone(),
            format!("2001:db8:7:{i:x}::1"),
            format!("made-up-{i}"),
        );
        flood.spawn(async move { login_via(app, &peer, &name, "guess").await.0 });
    }
    while let Some(code) = flood.join_next().await {
        assert_eq!(code.unwrap(), StatusCode::UNAUTHORIZED);
    }
    assert!(waits(guesser, "bob"), "still counted");
    let bob = login_from(guesser, "bob", "bob-pw-1").await;
    assert_eq!(bob, login_from(guesser, "nobody", "bob-pw-1").await);
    assert_eq!(bob.0, StatusCode::UNAUTHORIZED);
    // 20 at once, each name from a sender of its own: the same 20 answers.
    let burst = |user: &'static str, peer: &'static str| async move {
        let mut set = JoinSet::new();
        for _ in 0..20 {
            set.spawn(login_from(peer, user, "guess"));
        }
        set.join_all().await
    };
    let (account, made_up) = (
        burst("bob", "198.51.100.71").await,
        burst("nobody-else", "198.51.100.72").await,
    );
    assert_eq!(account, made_up);
    assert!(account.iter().all(|a| *a == bob), "{account:?}");
    throttle::reset();
}

#[tokio::test]
async fn only_a_calls_room_can_be_joined() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let with_password = |group: &str| {
        let d = Arc::new(Dummy {
            id: random(8),
            name: Mutex::new(String::new()),
            stats: Mutex::new(None),
        });
        let creds = ClientCredentials {
            username: Some("alice".into()),
            password: "alice-pw".into(),
            ..creds("")
        };
        group::add_client(group, d, Some(creds)).map(|_| ())
    };
    // The accounts group, with an account's own password: as if it weren't there.
    for group in [settings().group, rooms_group()] {
        assert!(
            matches!(with_password(&group), Err(JoinError::NotFound)),
            "{group}"
        );
    }
    // A call's room is asked for its pass, as before.
    let room = format!("{}/nothing-here", rooms_group());
    assert!(matches!(
        with_password(&room),
        Err(JoinError::NotAuthorised(_))
    ));
}

#[tokio::test]
async fn call_tokens_go_with_a_restart() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap();
    let (_, acc) = api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    let old = make_token("calls/from-before-the-rooms", "alice").unwrap();
    let group = call["group"].as_str().unwrap();
    assert!(permission(group, acc["token"].as_str().unwrap()).is_ok());
    // The server restarts: its calls are gone, and their tokens with them.
    init(env.data.path(), env._groups.path());
    assert!(permission(group, acc["token"].as_str().unwrap()).is_err());
    assert!(config::tokens().token(&old).is_err());
}

/// The rooms group holds a person to so many Galène connections in all their calls together: a
/// new server's file says so, an older one's gets the field with the rest of it kept, and one the
/// owner set stays; as long as the galene in use reads the field. One that doesn't (0.2.1)
/// refuses the file with it, so then it goes, or no call would open.
#[tokio::test]
async fn connections_a_person_has_in_calls() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let groups = env._groups.path();
    let rooms = groups.join("calls-rooms.json");
    let read = || serde_json::from_slice::<Value>(&fs::read(&rooms).unwrap()).unwrap();
    let known = clients_per_person_known();
    let limited = |mut v: Value, n: u32| {
        if known {
            v["max-clients-per-user"] = json!(n);
        }
        v
    };
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    // alice's connections to a call: each let in (None) or what refused it.
    let connections = |n: usize| {
        let (a, b) = (a.clone(), b.clone());
        async move {
            let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
            let id = call["id"].as_str().unwrap();
            api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
            let (group, token) = (
                call["group"].as_str().unwrap(),
                call["token"].as_str().unwrap(),
            );
            let joins: Vec<_> = (0..n).map(|_| join(group, token)).collect();
            let answers: Vec<_> = joins
                .iter()
                .map(|r| r.as_ref().err().map(|e| format!("{e:?}")))
                .collect();
            for (g, d) in joins.into_iter().flatten() {
                group::delete_client(&g, d.as_ref());
            }
            api("POST", &format!("calls/{id}/end"), &a, Value::Null).await;
            answers
        }
    };
    assert_eq!(read(), limited(json!({"auto-subgroups": true}), 4));
    let fifth = known.then(|| r#"User("too many connections")"#.to_owned());
    assert_eq!(connections(5).await, [None, None, None, None, fifth]);
    let old = json!({"comment": "the calls", "auto-subgroups": true, "max-clients": 6});
    fs::write(&rooms, old.to_string()).unwrap();
    let other = r#"{"comment": "not the calls'", "auto-subgroups": true}"#;
    fs::write(groups.join("other.json"), other).unwrap();
    init(env.data.path(), groups);
    assert_eq!(read(), limited(old.clone(), 4));
    assert_eq!(
        fs::read_to_string(groups.join("other.json")).unwrap(),
        other
    );
    let mut owners = old.clone();
    owners["max-clients-per-user"] = json!(8);
    fs::write(&rooms, owners.to_string()).unwrap();
    init(env.data.path(), groups);
    assert_eq!(read(), limited(old, 8));
    assert_eq!(connections(5).await, vec![None; 5]);
}

#[tokio::test]
async fn an_account_keeps_so_many_event_sockets() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let a = login("alice", "alice-pw").await;
    let mut sockets: Vec<Events> = (0..MAX_EVENT_SOCKETS).map(|_| listen(&a)).collect();
    assert!(sockets[0].rx.try_recv().is_err(), "the first is still open");
    // One more: the oldest is asked to close, and the newest gets the events.
    let mut newest = listen(&a);
    assert_eq!(sockets[0].rx.try_recv(), Ok(ToSocket::Close));
    assert_eq!(lock().conns["alice"].len(), MAX_EVENT_SOCKETS);
    api("PUT", "name", &a, json!({"name": "Alice"})).await;
    assert_eq!(newest.wait("profile").await["name"], "Alice");
    assert!(sockets[0].pending().is_empty());
    assert_eq!(sockets[1].wait("profile").await["name"], "Alice");
}

#[tokio::test]
async fn look_alike_names_are_refused() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(true);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    make_alice_admin();
    let named = |n: &str| json!({"name": n});
    let taken = |what: &str| {
        (
            StatusCode::CONFLICT,
            json!({"error": format!("this {what} is taken")}),
        )
    };
    assert_eq!(
        api("PUT", "name", &a, named("Alice Liddell")).await.0,
        StatusCode::NO_CONTENT
    );

    // Nobody else takes her name or her username, however it is spelled.
    for n in [
        "Alice Liddell",
        "alice  LIDDELL",
        "Alice\u{ad}Lid\u{3164}dell",
        "A l i c e",
    ] {
        assert_eq!(
            api("PUT", "name", &b, named(n)).await,
            taken("name"),
            "{n:?}"
        );
    }
    assert_eq!(api("GET", "me", &b, Value::Null).await.1["name"], "");
    // Nor in the back office, for an account or a new one; nor with a new account's username.
    assert_eq!(
        api("PUT", "admin/names/bob", &a, named("alice liddell")).await,
        taken("name")
    );
    assert_eq!(
        api(
            "POST",
            "admin/accounts",
            &a,
            json!({"username": "dave", "name": "Bob"})
        )
        .await,
        taken("name")
    );
    for path in ["admin/accounts", "register"] {
        let new = json!({"username": "Alice Liddell", "password": "a-good-password"});
        assert_eq!(
            api("POST", path, &a, new).await,
            taken("username"),
            "{path}"
        );
    }
    assert!(account("calls", "dave").is_none() && account("calls", "Alice Liddell").is_none());

    // Her own she may save again, and her username is hers to use as a name.
    for n in ["Alice Liddell", "ALICE"] {
        assert_eq!(
            api("PUT", "name", &a, named(n)).await.0,
            StatusCode::NO_CONTENT,
            "{n:?}"
        );
    }
    // A name taken before this rule stays, and can be saved as it is.
    lock().user("bob").name = "Alice".into();
    assert_eq!(
        api("PUT", "name", &b, named("Alice")).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(api("PUT", "name", &b, named("alice")).await, taken("name"));
    drop(env);
}

#[tokio::test]
async fn push_tokens_are_limited() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let a = login("alice", "alice-pw").await;
    let push = |token: String| {
        let a = a.clone();
        async move { api("POST", "push", &a, json!({"token": token})).await.0 }
    };
    for i in 0..10 {
        assert_eq!(
            push(format!("alice-phone-{i}")).await,
            StatusCode::NO_CONTENT
        );
    }
    // The eight that registered last stay.
    let newest: Vec<String> = (2..10).map(|i| format!("alice-phone-{i}")).collect();
    assert_eq!(tokens_of("alice"), newest);
    // Nothing that can't be a token changes them.
    for bad in ["alice phone", "alice\nphone", "alice-phöne"] {
        assert_eq!(push(bad.into()).await, StatusCode::BAD_REQUEST, "{bad:?}");
    }
    assert_eq!(tokens_of("alice"), newest);
}

/// A page, as a browser asks for it at `family.example`.
async fn get_page(path: &str) -> Response {
    let r = HttpRequest::builder()
        .uri(format!("http://family.example{path}"))
        .body(Body::empty())
        .unwrap();
    web::router().oneshot(r).await.unwrap()
}

#[tokio::test]
async fn page_files_lead_to_their_routes() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    for (file, route) in [
        ("/calls.html?u=bob", "/calls/?u=bob"),
        ("/admin/index.html", "/admin/"),
    ] {
        let res = get_page(file).await;
        assert_eq!(
            (res.status(), res.headers()["location"].to_str().unwrap()),
            (StatusCode::PERMANENT_REDIRECT, route),
            "{file}"
        );
    }
}

#[tokio::test]
async fn the_calls_page_knows_its_version() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let res = get_page("/version.js").await;
    assert_eq!(res.headers()["cache-control"], "no-cache");
    assert_eq!(res.headers()["content-type"], "text/javascript");
    let body = body::to_bytes(res.into_body(), 1024).await.unwrap();
    // The same as in GET me, or every page would start again.
    assert_eq!(body, format!("window.COMMIT = '{}';\n", crate::COMMIT));
    let page = crate::Assets::get("calls.html").unwrap().data;
    let page = str::from_utf8(&page).unwrap();
    assert!(page.contains(r#"<script src="/version.js" defer>"#));
}

#[tokio::test]
async fn pages_have_their_own_content_policy() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    for page in ["/calls/", "/admin/"] {
        let res = get_page(page).await;
        let all: Vec<_> = res
            .headers()
            .get_all("content-security-policy")
            .iter()
            .collect();
        assert_eq!(all.len(), 1, "{page}: one policy");
        let csp = all[0].to_str().unwrap();
        assert!(!csp.contains("eval") && !csp.contains(" ws: "), "{csp}");
        for part in [
            "script-src 'self';",
            "connect-src 'self' ws://family.example wss://family.example;",
            "base-uri 'none';",
            "form-action 'self';",
            "object-src 'none';",
            "frame-ancestors 'none'",
        ] {
            assert!(csp.contains(part), "{page}: {part} in {csp}");
        }
    }
}

#[tokio::test]
async fn members_replayed_on_connect() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap();
    api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
    // Carol is added and joins while alice's app is offline.
    let add = json!({"to": "carol"});
    api("POST", &format!("calls/{id}/add"), &b, add).await;
    api("POST", &format!("calls/{id}/accept"), &c, Value::Null).await;
    let mut ea = listen(&a);
    let joined = |u: &str| json!({"username": u, "name": "", "avatar": 0, "state": "joined"});
    assert_eq!(
        ea.pending(),
        vec![
            json!({"type": "members", "id": id, "members": [joined("alice"), joined("bob"), joined("carol")]})
        ]
    );
}

#[tokio::test]
async fn unreadable_files_are_kept() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let dir = env.data.path().join("var/calls");
    fs::create_dir_all(&dir).unwrap();
    // Cut short, as a power cut could leave it.
    let half = r#"{"name": "Alice Lid"#;
    fs::write(dir.join("alice.json"), half).unwrap();
    let a = login("alice", "alice-pw").await;
    // The next save would have been the end of it.
    assert_eq!(
        api("PUT", "name", &a, json!({"name": "Alice"})).await.0,
        StatusCode::NO_CONTENT
    );
    flush();
    let kept: Vec<String> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.contains(".unreadable-"))
        .collect();
    assert_eq!(
        kept.len(),
        1,
        "alice's, and none for a file that isn't there: {kept:?}"
    );
    assert!(kept[0].starts_with("alice.json.unreadable-"), "{kept:?}");
    assert_eq!(fs::read_to_string(dir.join(&kept[0])).unwrap(), half);
}

/// What writes cut short by a crash left (they can hold a deleted account's data) goes at the
/// start; nothing else does.
#[tokio::test]
async fn a_crashs_leftovers_go_at_the_start() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let var = env.data.path().join("var");
    fs::create_dir_all(var.join("calls/avatars")).unwrap();
    let gone = [
        "call-sessions.json.12.tmp",
        "call-log.json.tmp",
        "calls/mallory.json.3.tmp",
        "calls/avatars/mallory.jpg.0.tmp",
    ];
    let kept = [
        "call-server.json",
        "calls/alice.json",
        "calls/alice.json.unreadable-1765615200",
        "calls/bob.json.x1.tmp",
        "calls/bob.json.5.tmp.old",
        "calls/avatars/bob.png.1.tmp",
        "notes.tmp",
        "tokens123",
    ];
    for f in gone.iter().chain(&kept) {
        fs::write(var.join(f), "{}").unwrap();
    }
    fs::create_dir(var.join("calls/carol.json.7.tmp")).unwrap();
    init(env.data.path(), env._groups.path());
    for f in gone {
        assert!(!var.join(f).exists(), "{f}");
    }
    for f in kept.iter().chain(&["calls/carol.json.7.tmp"]) {
        assert!(var.join(f).exists(), "{f}");
    }
}

// ---------- the data files ----------

/// The name in a user's data file, if it has one.
fn name_in_file(env: &Env, user: &str) -> Option<String> {
    let data = fs::read(env.data.path().join(format!("var/calls/{user}.json"))).ok()?;
    let v: Value = serde_json::from_slice(&data).unwrap();
    Some(v["name"].as_str()?.to_owned())
}

/// One thread writes the data files, without the lock, each as it is when it gets to it.
#[tokio::test]
async fn data_files_are_written_by_one_thread() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let file = |user: &str| env.data.path().join(format!("var/calls/{user}.json"));

    // Many changes make one write of each file, with what is there then.
    {
        let mut st = lock();
        for i in 0..100 {
            st.user("alice").name = format!("Alice {i}");
            st.save_user("alice");
            st.save_sessions();
        }
        let files = st.take_changes();
        assert_eq!(files.len(), 2, "alice's and the sessions");
        let (_, alice) = files
            .iter()
            .find(|(p, _)| p.ends_with("alice.json"))
            .unwrap();
        let alice: Value = serde_json::from_slice(alice.as_ref().unwrap()).unwrap();
        assert_eq!(alice["name"], "Alice 99");
        assert!(st.take_changes().is_empty(), "taken");
    }
    // In order: the last change is the one on disk.
    let a = login("alice", "alice-pw").await;
    for i in 0..20 {
        api("PUT", "name", &a, json!({"name": format!("Alice {i}")})).await;
    }
    flush();
    assert_eq!(name_in_file(&env, "alice").as_deref(), Some("Alice 19"));

    // A deleted account is empty at once, though its file is still there; a save just before
    // doesn't bring it back.
    lock().user("bob").name = "Bob".into();
    lock().save_user("bob");
    flush();
    assert_eq!(name_in_file(&env, "bob").as_deref(), Some("Bob"));
    {
        let mut st = lock();
        st.user("bob").name = "Bob B.".into();
        st.save_user("bob");
        st.forget("bob");
        assert!(file("bob").exists(), "the writer waits for the lock");
        assert_eq!(st.user("bob").name, "", "not read back from it");
    }
    flush();
    assert!(!file("bob").exists());
    // Made again (an account with the same username): its new data, not the removal.
    {
        let mut st = lock();
        st.forget("bob");
        st.user("bob").name = "New Bob".into();
        st.save_user("bob");
    }
    flush();
    assert_eq!(name_in_file(&env, "bob").as_deref(), Some("New Bob"));

    // Someone whose file isn't written yet counts as known (push tokens move between accounts).
    {
        let mut st = lock();
        st.user("carol").contacts.push("alice".into());
        st.save_user("carol");
        assert!(!file("carol").exists());
        let on_disk = store::user_files(env.data.path());
        assert!(st.known_users(on_disk).contains(&"carol".to_owned()));
    }
    // A restart writes what is left first.
    lock().user("carol").name = "Carol".into();
    lock().save_user("carol");
    init(env.data.path(), env._groups.path());
    assert_eq!(lock().user("carol").name, "Carol");
}

#[tokio::test]
async fn an_account_keeps_so_many_sessions() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let first = login("alice", "alice-pw").await;
    let mut ev = listen(&first);
    api("POST", "push", &first, json!({"token": "alice-old-phone"})).await;
    let b = login("bob", "bob-pw-1").await;
    // Newer sessions, as logins would make them (faster than bcrypt).
    let s = lock().sessions[&session_hash(&first)].clone();
    for i in 0..MAX_SESSIONS - 2 {
        let later = Session {
            expires: now() + time::Duration::days(SESSION_DAYS),
            ..s.clone()
        };
        lock().sessions.insert(format!("later-{i}"), later);
    }
    let last = login("alice", "alice-pw").await;
    assert_eq!(
        api("GET", "me", &first, Value::Null).await.0,
        StatusCode::OK,
        "32: all kept"
    );
    // One more: the oldest goes, with its push token and event socket.
    let newest = login("alice", "alice-pw").await;
    let closed = tokio_time::timeout(Duration::from_secs(10), ev.rx.recv()).await;
    assert_eq!(closed, Ok(Some(ToSocket::Close)), "socket asked to close");
    ev.close();
    assert_eq!(
        api("GET", "me", &first, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert!(tokens_of("alice").is_empty());
    for s in [&last, &newest, &b] {
        assert_eq!(api("GET", "me", s, Value::Null).await.0, StatusCode::OK);
    }
    let alices = |st: &State| {
        st.sessions
            .values()
            .filter(|s| s.username == "alice")
            .count()
    };
    assert_eq!(alices(&lock()), MAX_SESSIONS);
}

/// A device ID is whatever an app says (another server's app could tell someone's): it replaces
/// only the account's own entries. A token moves to the account that registered it last.
#[tokio::test]
async fn a_device_id_moves_nothing_between_accounts() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, c) = (
        login("alice", "alice-pw").await,
        login("carol", "carol-pw").await,
    );
    let register = |s: &str, token: &str, device: &str| {
        let (s, body) = (s.to_owned(), json!({"token": token, "device": device}));
        async move { api("POST", "push", &s, body).await.0 }
    };
    assert_eq!(
        register(&a, "alice-phone", "dev-1").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        register(&c, "carol-junk", "dev-1").await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(tokens_of("alice"), ["alice-phone"], "still alice's");
    assert_eq!(tokens_of("carol"), ["carol-junk"]);
    // Her own app with a new token on the same device: the older entry goes.
    register(&a, "alice-phone-2", "dev-1").await;
    assert_eq!(tokens_of("alice"), ["alice-phone-2"]);
    // The same token, though, belongs to whoever registered it last.
    register(&c, "alice-phone-2", "dev-2").await;
    assert!(tokens_of("alice").is_empty());
    assert_eq!(tokens_of("carol"), ["carol-junk", "alice-phone-2"]);
}

/// A failed login takes the same time whether the account exists, has a password or not: so
/// alike that a wait after bcrypt, or anything only some of them do, would show. So does a failed
/// check of the back office's Basic credentials.
#[tokio::test]
async fn failed_logins_take_the_same_time() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    // dave has a pending invite: an account without a password, as the back office makes them.
    config::store()
        .set_user(
            "calls",
            UserRef::Named("dave"),
            "",
            &UserDescription::default(),
        )
        .unwrap();
    // bob's password as the server keeps them: bcrypt, which only he needs checked.
    let pw = Password::bcrypt("bob-pw-1", 8).unwrap();
    let check = || {
        let t0 = Instant::now();
        assert!(!pw.matches("a-wrong-password").unwrap());
        t0.elapsed()
    };
    // The fastest of a few each: a busy machine only makes some slower.
    let bcrypt = (0..3).map(|_| check()).min().unwrap();
    config::store()
        .set_password("calls", UserRef::Named("bob"), pw)
        .unwrap();
    let basic = |user: &str| {
        let creds = format!("{user}:a-wrong-password");
        let creds = STANDARD.encode(creds);
        HttpRequest::builder()
            .uri("http://localhost/calls-api/v1/admin/accounts")
            .header("Authorization", format!("Basic {creds}"))
            .body(Body::empty())
            .unwrap()
    };
    let mut fastest = vec![];
    for user in ["nobody", "dave", "bob"] {
        for via in ["login", "Basic"] {
            let mut t = Duration::MAX;
            for _ in 0..3 {
                let t0 = Instant::now();
                let code = if via == "login" {
                    let body = json!({"username": user, "password": "a-wrong-password"});
                    api("POST", "login", "", body).await.0
                } else {
                    web::router().oneshot(basic(user)).await.unwrap().status()
                };
                assert_eq!(code, StatusCode::UNAUTHORIZED, "{user} {via}");
                t = t.min(t0.elapsed());
            }
            assert!(t >= FAILED_CHECK, "{user} {via}: {t:?}");
            fastest.push(t);
        }
    }
    let spread = *fastest.iter().max().unwrap() - *fastest.iter().min().unwrap();
    assert!(
        spread < bcrypt / 2,
        "{fastest:?}, one bcrypt check {bcrypt:?}"
    );
}

/// Many failed logins at once for accounts take no longer than for made-up names, though only
/// the accounts' need bcrypt: they take turns (`CHECKS`), and those whose turn doesn't come in
/// time aren't checked. Bcrypt at cost 9 (~85 ms unoptimised) stands for a slow server.
#[tokio::test(flavor = "multi_thread")]
async fn failed_logins_at_once_take_the_same_time() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let turns = CHECKS.available_permits();
    let pw = Password::bcrypt("a-password", 9).unwrap();
    for i in 0..50 {
        let (store, user) = (config::store(), format!("user-{i}"));
        let default = UserDescription::default();
        store
            .set_user("calls", UserRef::Named(&user), "", &default)
            .unwrap();
        store
            .set_password("calls", UserRef::Named(&user), pw.clone())
            .unwrap();
    }
    // Two at once for each of 50 names: as many as one name may have checked at once.
    let at_once = |prefix: &'static str| async move {
        let mut set = JoinSet::new();
        for i in 0..100 {
            set.spawn(async move {
                let t0 = Instant::now();
                let user = format!("{prefix}-{}", i / 2);
                let body = json!({"username": user, "password": "a-wrong-password"});
                (api("POST", "login", "", body).await.0, t0.elapsed())
            });
        }
        let mut times = vec![];
        for (code, t) in set.join_all().await {
            assert_eq!(code, StatusCode::UNAUTHORIZED, "{prefix}");
            times.push(t);
        }
        times.sort();
        times
    };
    let accounts = at_once("user").await;
    until("their checks", || CHECKS.available_permits() == turns).await;
    let made_up = at_once("nobody").await;
    let late = FAILED_CHECK + Duration::from_millis(100);
    assert!(
        accounts[0] >= FAILED_CHECK && accounts[99] < late && made_up[99] < late,
        "accounts {accounts:?}, made-up names {made_up:?}"
    );
    // The right password still gets in, though its check takes longer than a failure's answer.
    let pw = Password::bcrypt("bob-pw-1", 11).unwrap();
    config::store()
        .set_password("calls", UserRef::Named("bob"), pw)
        .unwrap();
    login("bob", "bob-pw-1").await;
}

/// One account's logins over and over, even with its right password (which nothing limits), don't
/// take another's turn: a name has two checks at once, and more fail as a wrong password.
#[tokio::test(flavor = "multi_thread")]
async fn one_accounts_logins_dont_hold_up_anothers() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let turns = CHECKS.available_permits();
    for (user, pw) in [("alice", "alice-pw"), ("bob", "bob-pw-1")] {
        let pw = Password::bcrypt(pw, 9).unwrap();
        config::store()
            .set_password("calls", UserRef::Named(user), pw)
            .unwrap();
    }
    let stop = Arc::new(AtomicBool::new(false));
    let mut alice = JoinSet::new();
    for _ in 0..8 * turns {
        let stop = stop.clone();
        alice.spawn(async move {
            let mut codes = vec![];
            while !stop.load(Ordering::Relaxed) {
                let body = json!({"username": "alice", "password": "alice-pw"});
                codes.push(api("POST", "login", "", body).await.0);
            }
            codes
        });
    }
    tokio_time::sleep(Duration::from_millis(400)).await;
    for _ in 0..5 {
        login("bob", "bob-pw-1").await;
    }
    stop.store(true, Ordering::Relaxed);
    let codes: Vec<StatusCode> = alice.join_all().await.into_iter().flatten().collect();
    assert!(codes.contains(&StatusCode::OK), "alice too");
    assert!(
        codes
            .iter()
            .all(|c| [StatusCode::OK, StatusCode::UNAUTHORIZED].contains(c))
    );
}

/// An accept whose pass was made (without the lock) as the call stopped ringing: the pass isn't
/// used, and goes again (call_action revokes what act leaves).
#[tokio::test]
async fn an_accept_too_late_uses_no_pass() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    let pass = new_token(call["group"].as_str().unwrap().into(), "bob".into())
        .await
        .unwrap();
    api("POST", &format!("calls/{id}/cancel"), &a, Value::Null).await;
    let bob = session_auth(&b).unwrap();
    let (r, token) = act(
        &id,
        Some(Action::Accept),
        &bob,
        &Bytes::new(),
        Some(pass.clone()),
    );
    assert_eq!(r.unwrap_err().0, StatusCode::NOT_FOUND);
    assert_eq!(token, Some(pass), "left to revoke");
}

/// Accounts change through a store of their own (Galène's flushes the file to disk under the lock
/// every request and join reads accounts through): Galène's still sees each change at once, even
/// one that keeps the file's size and, with a coarse clock, its time.
#[tokio::test]
async fn account_changes_are_seen_at_once() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    let file = env._groups.path().join("calls.json");
    let set = |pw: &'static str| {
        let file = file.clone();
        change_accounts(move |store| {
            let before = fs::metadata(&file)?.modified()?;
            store.set_password("calls", UserRef::Named("alice"), Password::plain(pw))?;
            // Within one tick of a coarse clock: the time it had.
            File::open(&file)?.set_modified(before)?;
            Ok(())
        })
    };
    set("alice-pw").await.unwrap().unwrap(); // written as the store writes it
    assert!(
        account("calls", "alice").is_some(),
        "read, and kept, by Galène's store"
    );
    set("alice-PW").await.unwrap().unwrap(); // the same size
    assert_eq!(
        account("calls", "alice").unwrap().password,
        Password::plain("alice-PW")
    );
    login("alice", "alice-PW").await;
}

/// Pictures are written without the lock: two uploads of one write the same file at the same
/// time, each through a temporary file of its own.
#[test]
fn a_file_written_twice_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("alice.jpg");
    let (start, failed) = (Barrier::new(8), AtomicU64::new(0));
    thread::scope(|s| {
        for i in 0..8u8 {
            let (path, start, failed) = (&path, &start, &failed);
            s.spawn(move || {
                for _ in 0..50 {
                    start.wait();
                    if store::write_file(path, &[i; 100_000]).is_err() {
                        failed.fetch_add(1, Ordering::Relaxed);
                    }
                }
            });
        }
    });
    assert_eq!(failed.into_inner(), 0, "writes failed");
    let left: Vec<_> = fs::read_dir(dir.path()).unwrap().collect();
    assert_eq!(left.len(), 1, "no temporary file left");
    let data = fs::read(&path).unwrap();
    assert!(
        data.len() == 100_000 && data.iter().all(|b| *b == data[0]),
        "one whole write"
    );
}

/// What the server reads by hand (a call's action, a ringer, a language, a platform) is refused
/// with the same answer, checked in the same order, as when it compared strings.
#[tokio::test]
async fn values_read_by_hand_keep_their_answers() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b, c) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
        login("carol", "carol-pw").await,
    );
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    let answer = |s: &str, method: &'static str, path: String, body: Value| {
        let s = s.to_owned();
        async move {
            let (code, v) = api(method, &path, &s, body).await;
            (code, v["error"].as_str().unwrap_or_default().to_owned())
        }
    };
    let refused = |code: StatusCode, why: &str| (code, why.to_owned());
    let action = |s: &str, call: &str, action: &str| {
        answer(s, "POST", format!("calls/{call}/{action}"), Value::Null)
    };
    // The call first, then the action.
    let no_call = refused(StatusCode::NOT_FOUND, "no such call");
    let no_action = refused(StatusCode::NOT_FOUND, "no such action");
    assert_eq!(action(&a, "nope", "fly").await, no_call);
    assert_eq!(action(&c, &id, "fly").await, no_call, "not carol's call");
    assert_eq!(action(&a, &id, "fly").await, no_action);
    assert_eq!(action(&b, &id, "Accept").await, no_action);
    assert_eq!(
        action(&a, &id, "accept").await,
        refused(StatusCode::CONFLICT, "only the callee can do that")
    );
    let ringer = |ringer: &str| {
        let body = json!({"ringer": ringer});
        answer(&b, "POST", format!("calls/{id}/ringer"), body)
    };
    assert_eq!(
        ringer("deafening").await,
        refused(StatusCode::BAD_REQUEST, "unknown ringer")
    );
    assert_eq!(ringer("loud").await, refused(StatusCode::NO_CONTENT, ""));
    for lang in ["de", "", "EN"] {
        let body = json!({"lang": lang});
        assert_eq!(
            answer(&a, "PUT", "settings".into(), body).await,
            refused(StatusCode::BAD_REQUEST, "unknown language"),
            "{lang:?}"
        );
    }
    let push = |body: Value| answer(&a, "POST", "push".into(), body);
    let bad = |why: &str| refused(StatusCode::BAD_REQUEST, why);
    assert_eq!(
        push(json!({"token": "ab12", "platform": "windows"})).await,
        bad("bad token")
    );
    assert_eq!(
        push(json!({"token": "xyz", "platform": "ios-sandbox"})).await,
        bad("bad token"),
        "an APNs token is hex"
    );
    // The token's version and device are checked before its platform.
    assert_eq!(
        push(json!({"token": "ab12", "platform": "windows", "version": "1\u{1}2"})).await,
        bad("bad version")
    );
    assert_eq!(
        push(json!({"token": "ab12", "platform": "windows", "device": "a b"})).await,
        bad("bad device")
    );
    for platform in ["", "android", "ios", "ios-sandbox"] {
        let body = json!({"token": "ab12", "platform": platform});
        assert_eq!(
            push(body).await,
            refused(StatusCode::NO_CONTENT, ""),
            "{platform:?}"
        );
    }
}

/// An account starts so many calls at once, then one every so often: each rings phones and
/// makes a pass to revoke.
#[tokio::test]
async fn calls_at_once() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let (a, b) = (
        login("alice", "alice-pw").await,
        login("bob", "bob-pw-1").await,
    );
    let call = |s: &str| {
        let s = s.to_owned();
        async move {
            let (code, v) = api("POST", "calls", &s, json!({"to": "carol"})).await;
            if code == StatusCode::CREATED {
                let cancel = format!("calls/{}/cancel", v["id"].as_str().unwrap());
                api("POST", &cancel, &s, Value::Null).await;
            }
            (code, v)
        }
    };
    for _ in 0..CALLS_AT_ONCE as usize {
        assert_eq!(call(&a).await.0, StatusCode::CREATED);
    }
    let (code, v) = call(&a).await;
    assert_eq!(
        (code, v["error"].as_str()),
        (
            StatusCode::TOO_MANY_REQUESTS,
            Some("Too many calls. Try again in a minute.")
        )
    );
    assert_eq!(call(&b).await.0, StatusCode::CREATED, "only alice's");
    // A while later, one more.
    {
        let mut st = lock();
        let at = &mut st.call_credit.get_mut("alice").unwrap().at;
        *at = at.checked_sub(CALL_EVERY).unwrap();
    }
    assert_eq!(call(&a).await.0, StatusCode::CREATED);
    assert_eq!(call(&a).await.0, StatusCode::TOO_MANY_REQUESTS);
}

/// An account deleted, or made, is on disk before the answer: after a crash, an account made
/// with a deleted one's username would otherwise find its data.
#[tokio::test]
#[allow(
    clippy::await_holding_lock,
    reason = "the writer held up, as by a slow disk"
)]
async fn account_changes_are_on_disk_before_the_answer() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    make_alice_admin();
    let a = login("alice", "alice-pw").await;
    lock().user("bob").name = "Old Bob".into();
    lock().save_user("bob");
    flush();
    let held = |a: &str, method: &'static str, path: &'static str, body: Value| {
        let a = a.to_owned();
        let slow = store::WRITING.lock();
        let req = tokio::spawn(async move { api(method, path, &a, body).await.0 });
        async move {
            tokio_time::sleep(Duration::from_millis(300)).await;
            assert!(!req.is_finished(), "{method} {path} waits for the disk");
            drop(slow);
            req.await.unwrap()
        }
    };
    let gone = held(&a, "DELETE", "admin/accounts/bob", Value::Null).await;
    assert_eq!(gone, StatusCode::NO_CONTENT);
    assert_eq!(name_in_file(&env, "bob"), None);
    let body = json!({"username": "bob", "name": "New Bob"});
    assert_eq!(
        held(&a, "POST", "admin/accounts", body).await,
        StatusCode::CREATED
    );
    assert_eq!(name_in_file(&env, "bob").as_deref(), Some("New Bob"));
}

/// An invite or sign-in link that is used, or that a password the back office sets ends, is gone
/// from the disk before the password is set or the session's token goes out: after a crash it
/// would sign in without the password (an invite's code does, once the account has one). So is a
/// link that a reset or a new link replaces, before the password goes or the answer.
#[tokio::test]
#[allow(
    clippy::await_holding_lock,
    reason = "the writer held up, as by a slow disk"
)]
async fn a_used_link_is_gone_from_the_disk_first() {
    let _serial = galene::SERIAL.lock().await;
    let env = setup(false);
    make_alice_admin();
    let a = login("alice", "alice-pw").await;
    let (_, dave) = api("POST", "admin/accounts", &a, json!({"username": "dave"})).await;
    let (_, bob) = api("POST", "admin/sign-ins/bob", &a, Value::Null).await;
    let (_, carol) = api("POST", "admin/sign-ins/carol", &a, Value::Null).await;
    let (_, alice) = api("POST", "admin/sign-ins/alice", &a, Value::Null).await;
    api("POST", "admin/accounts", &a, json!({"username": "eve"})).await;
    flush();
    // The code on the disk of the account's invite or link (null: none).
    let on_disk = |user: &str| {
        let data = fs::read(env.data.path().join("var/call-invites.json")).unwrap();
        serde_json::from_slice::<Value>(&data).unwrap()[user]["code"].clone()
    };
    for (user, link) in [
        ("dave", &dave),
        ("bob", &bob),
        ("carol", &carol),
        ("alice", &alice),
    ] {
        assert_eq!(on_disk(user), link["code"], "{user}");
    }
    assert!(!on_disk("eve").is_null());
    let password = |user: &str| account("calls", user).unwrap().password;
    let (bobs, carols, eves) = (password("bob"), password("carol"), password("eve"));
    let slow = store::WRITING.lock();
    let body = json!({"username": "dave", "code": dave["code"], "password": "dave-password"});
    let claim = tokio::spawn(api("POST", "claim", "", body));
    let body = json!({"username": "bob", "code": bob["code"]});
    let sign_in = tokio::spawn(api("POST", "sign-in", "", body));
    let admin = |method: &'static str, path: &'static str, body: Value| {
        let a = a.clone();
        tokio::spawn(async move { api(method, path, &a, body).await })
    };
    let set = admin(
        "PUT",
        "admin/passwords/eve",
        json!({"password": "eve-password"}),
    );
    let reset = admin("POST", "admin/invites/carol", json!({"reset": true}));
    let new_link = admin("POST", "admin/sign-ins/alice", Value::Null);
    tokio_time::sleep(Duration::from_millis(300)).await;
    for r in [&claim, &sign_in, &set, &reset, &new_link] {
        assert!(!r.is_finished(), "waits for the disk");
    }
    assert!(password("dave").kind.is_empty());
    assert!(password("eve") == eves && password("carol") == carols);
    drop(slow);
    assert_eq!(claim.await.unwrap().0, StatusCode::OK);
    assert_eq!(sign_in.await.unwrap().0, StatusCode::OK);
    assert_eq!(set.await.unwrap().0, StatusCode::NO_CONTENT);
    let (code, carols_invite) = reset.await.unwrap();
    assert_eq!(code, StatusCode::OK);
    let (code, alices_link) = new_link.await.unwrap();
    assert_eq!(code, StatusCode::OK);
    for user in ["dave", "bob", "eve"] {
        assert!(on_disk(user).is_null(), "{user}");
    }
    assert_eq!(on_disk("carol"), carols_invite["code"]);
    assert_eq!(on_disk("alice"), alices_link["code"]);
    assert!(password("eve") != eves && password("bob") == bobs);
    assert!(password("carol").kind.is_empty());
    let bobs_sessions = lock()
        .sessions
        .values()
        .filter(|s| s.username == "bob")
        .count();
    assert_eq!(bobs_sessions, 1);
    // carol's old link can't choose her password.
    let body = json!({"username": "carol", "code": carol["code"], "password": "mallory-pw"});
    assert_eq!(api("POST", "claim", "", body).await.0, StatusCode::GONE);
}

/// A request dropped while it waits for the disk (its client gave up) doesn't stop halfway: the
/// invite it used still sets the password chosen, the link it used has made its session, and the
/// password the back office set is set, its account's phones still signed in.
#[tokio::test]
#[allow(
    clippy::await_holding_lock,
    reason = "the writer held up, as by a slow disk"
)]
async fn a_dropped_request_doesnt_stop_halfway() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    make_alice_admin();
    let a = login("alice", "alice-pw").await;
    let (_, dave) = api("POST", "admin/accounts", &a, json!({"username": "dave"})).await;
    api("POST", "admin/accounts", &a, json!({"username": "eve"})).await;
    let (_, bob) = api("POST", "admin/sign-ins/bob", &a, Value::Null).await;
    let c = login("carol", "carol-pw").await;
    flush();
    let slow = store::WRITING.lock();
    let body = json!({"username": "dave", "code": dave["code"], "password": "dave-password"});
    let claim = tokio::spawn(api("POST", "claim", "", body));
    let body = json!({"username": "bob", "code": bob["code"]});
    let sign_in = tokio::spawn(api("POST", "sign-in", "", body));
    let set = |user: &str, pw: &str| {
        let (path, body, a) = (
            format!("admin/passwords/{user}"),
            json!({"password": pw}),
            a.clone(),
        );
        tokio::spawn(async move { api("PUT", &path, &a, body).await })
    };
    let (eves, carols) = (set("eve", "eve-password"), set("carol", "carol-password"));
    tokio_time::sleep(Duration::from_millis(300)).await;
    // Dropped, as the web server drops a request whose client closed the connection.
    for r in [&claim, &sign_in, &eves, &carols] {
        assert!(!r.is_finished(), "waits for the disk");
        r.abort();
    }
    drop(slow);
    let changed = |user: &str, pw: &str| {
        account("calls", user)
            .unwrap()
            .password
            .matches(pw)
            .unwrap_or(false)
    };
    until("dave's password", || changed("dave", "dave-password")).await;
    until("eve's password", || changed("eve", "eve-password")).await;
    until("carol's password", || changed("carol", "carol-password")).await;
    login("dave", "dave-password").await;
    login("eve", "eve-password").await;
    let me = api("GET", "me", &c, Value::Null).await.0;
    assert_eq!(me, StatusCode::OK, "carol's phone still signed in");
    let bobs_sessions = lock()
        .sessions
        .values()
        .filter(|s| s.username == "bob")
        .count();
    assert_eq!(bobs_sessions, 1, "the link's");
}
