//! Tests of the calls API: through the router (as the browser and the app use it), with
//! event sockets attached directly (connect/disconnect), Galène joins through the group
//! registry, and FCM against a local mock.

use std::sync::{Arc, Mutex as StdMutex};

use axum::body::Body;
use axum::http::Request as HttpRequest;
use galene_config::ClientCredentials;
use serde_json::Map;
use tokio::sync::mpsc::UnboundedReceiver;
use tower::ServiceExt;

use galene::group::Client;

use super::*;

/// A throwaway key for the FCM mock test; it signs nothing anywhere else.
const TEST_KEY: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDKZI/zstBvcz2F\nOZBvewO5NgLtL+KaxoKdRX4i/uVEjihhk08WqWRCq5PBMLmY2rahF6sl+i0KUPRJ\n0pVf6sAxbi0HXOTIijeFl46asA/6X4uh3S81ilfe1fX9WRlNkIUVbRKTbc0jlrAC\nyITFbZlpkHSJ/+DTJKJlaukTeuJNmaQabFf6fhjsIh1SbaB2Lb68Cg03RSDA6U5j\n4sT0NTShoWjksCpCimI1FETIQ97S7b/ecsNLk4e/9IzTKJXC5ELgWxE/w2pnqRRu\nPZcNI7dkGpGMdbYdD5SMTFZzjfsD6fDR1bv0Rie6fhFV7Qj2rEx9h1QyEgD4yJRH\nbCGce2gNAgMBAAECggEAHt2AMIeMDvsRnkAdnUqy0iuA/cAIPFdasvZWmqqpty9A\nzESlUozpq9szsMon+74bDO0pniSNet3Gq31wZ0zLG560QkOx5j1h4z8uMbv469Nn\nXXt4SB99cA/MMGNGnxQTn6VfKFmd57gCxqHi0aL5uuYbR7JcjIaxN2s6+UwLuA6Z\nAGqMOi7f9ZLOYiyn4682pq8amJRGjuKZgMIfH9jrMNlm+dvTn2euQUlvZ/eq48y0\neRPBKsAlftOaF8PDsp9UmDJpPeeuPIXyHH26glPpTYzNlKLdUe3YhhfQC6bqzeNu\nCA4xOTSRC78xMV0m8HhJSH0uFDuCOzdjBvW6sL+y1wKBgQD6Z8136tEwSkhU7Vc7\naVcXbZ5tUB/rrMIwQa92iPA9NMZ3EPwakY96t7KXRwH3r+dXYHx+g1/ttW7hcLTW\nEklr0wKmAesn2q0l7aeIsiu/EwOMPRXiV351ynJapUSc0UD0ToiSuBxUSN4L4dnK\nxTfnv/Jj+weacHaPNcwZpeoVWwKBgQDO6iaTM0N6PKE9pNO+x8fAFzCdiq6Io/wT\ne1WRc6654WjnAtnkzrKNnFtfKq4P4Hop/86I9CxFESqgUp0NbnfytvLstnNgENP1\nGXsSVj6v6B7ky2YuPvkw/vvUPummND3/lkNOKQw/gGyGld03DnkMfjNfXpy1iIxC\njzRVM/estwKBgFlrNgFLljYDYL8LHip2HIaeO4PXp/5168Zlvm26yudgcDrWkuA9\n+Jme/aRt0/MKGremGe7npRryvky8/aawUw2xBXIYn0vVGB3CNyBmV57dAFhU+/qe\nuecAS0O5Xr4NL3/Oh5C1NFCY0Mo3dZmmQad9cOZpHzb0UDIlyOOjzuqfAoGAXBO+\nzsqFQKQybKgowkFNFqI7NCA+wveWeWTtEykTnAw/Dm4qYLPKqVHnJ1Zq1w3hz0bS\ntgdSm/mjqmyZDx0Vq6DWQZh/h0R1ziBksChJBSaaeN46vmGvqqoNjsngV+HvpQlN\nMj76AFg58zpFkvaRz4lpewszWWVGZWgsta3GjckCgYEApHzQHVBvfnxY04UuMPl+\nTcO6T8Xz6c5wJqg+X0dmpq4XLWDvO9VWeLjowNx42S3+hk0LyUo6m1XGGTI45ATu\n0kcrneaM83+u7vDpMKRRkMSnjegHWYGyGzkKzehukWBtTzhYqQw/Ne5b+VcYDBTw\ni5OMpqgxzemqLm3GIpwjPsY=\n-----END PRIVATE KEY-----\n";

struct Env {
    _groups: tempfile::TempDir,
    data: tempfile::TempDir,
}

/// A clean server: accounts alice, bob and carol in the calls group.
fn setup(registration: bool) -> Env {
    galene::set_app(crate::app()); // its routes in galene::web::router()
    galene::init_test_server(true, &std::env::temp_dir());
    let (groups, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let config = r#"{"writableGroups": true, "users": {"root": {"password": "root-pw", "permissions": "admin"}}}"#;
    std::fs::write(data.path().join("config.json"), config).unwrap();
    std::fs::write(
        data.path().join("calls.json"),
        json!({"registration": registration}).to_string(),
    )
    .unwrap();
    let users = r#"{"auto-subgroups": true, "users": {
        "alice": {"password": "alice-pw"}, "bob": {"password": "bob-pw-1"}, "carol": {"password": "carol-pw"}}}"#;
    std::fs::write(groups.path().join("calls.json"), users).unwrap();
    galene::config::init(groups.path(), data.path());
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
    let res = galene::web::router()
        .oneshot(r.body(body).unwrap())
        .await
        .unwrap();
    let code = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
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
    rx: UnboundedReceiver<Option<String>>,
    user: String,
    id: u64,
}

fn listen(session: &str) -> Events {
    let a = session_auth(session).unwrap();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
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
        while let Ok(Some(m)) = self.rx.try_recv() {
            v.push(serde_json::from_str(&m).unwrap());
        }
        v
    }

    async fn wait(&mut self, kind: &str) -> Value {
        let found = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let m = self.rx.recv().await.flatten().expect("socket closed");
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
            json!({"username": "alice", "name": "", "avatar": 0, "settings": {"simple": false, "lang": "", "voice": false}, "server": ""})
        )
    );
    let (code, _) = api("GET", "me", "", Value::Null).await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);
    let (code, _) = api("GET", "me", "garbage", Value::Null).await;
    assert_eq!(code, StatusCode::UNAUTHORIZED);

    // Stored hashed.
    let file = std::fs::read_to_string(env.data.path().join("var/call-sessions.json")).unwrap();
    assert!(!file.contains(&s) && file.contains(&session_hash(&s)));

    // Logout ends this session only, and closes its event sockets.
    let s2 = login("alice", "alice-pw").await;
    let mut ev = listen(&s);
    let (code, _) = api("POST", "logout", &s, Value::Null).await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    assert_eq!(ev.rx.recv().await, Some(None), "socket asked to close");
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
    let desc = config::store().get_description("calls").unwrap();
    assert_eq!(
        desc.users.as_ref().unwrap()["alice"].password.kind,
        "bcrypt"
    );

    // A password changed or an account deleted by the admin revokes the sessions too.
    let b = login("bob", "bob-pw-1").await;
    config::store()
        .set_user_password("calls", "bob", false, Password::plain("other-pw"))
        .unwrap();
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let c = login("carol", "carol-pw").await;
    let etag = config::store()
        .get_user_tag("calls", "carol", false)
        .unwrap();
    config::store()
        .delete_user("calls", "carol", false, &etag)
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

    std::fs::write(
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
    let desc = config::store().get_description("calls").unwrap();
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
    std::fs::write(env.data.path().join("config.json"), "{}").unwrap();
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
        .get_user_tag("calls", "carol", false)
        .unwrap();
    config::store()
        .delete_user("calls", "carol", false, &etag)
        .unwrap();
    assert_eq!(api("GET", "contacts", &a, Value::Null).await.1, json!([]));
    // An account made by the admin, not yet joined (no password).
    config::store()
        .update_user("calls", "dave", false, "", &UserDescription::default())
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

fn permission(group: &str, token: &str) -> Result<(String, Vec<String>), galene::group::JoinError> {
    let desc = config::read_desc(group)?;
    config::get_permission(&desc, group, &creds(token))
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
    let (user, mut perms) = permission(group, ta).unwrap();
    perms.sort();
    assert_eq!(
        (user.as_str(), perms),
        ("alice", vec!["message".to_string(), "present".to_string()])
    );
    assert_eq!(permission(group, tb).unwrap().0, "bob");
    assert!(permission("calls-rooms/someothercall", ta).is_err());
    assert!(permission(group, "made-up").is_err());
    // Only the call's tokens let anyone in, not an account's password: the rooms group has no
    // users, and the accounts group no longer has subgroups (calls were, which took its users).
    let password = |u: &str, p: &str| {
        let desc = config::read_desc(group).unwrap();
        let c = ClientCredentials {
            username: Some(u.into()),
            password: p.into(),
            ..Default::default()
        };
        config::get_permission(&desc, group, &c)
    };
    assert!(password("carol", "carol-pw").is_err());
    assert!(password("alice", "alice-pw").is_err());
    assert!(
        !config::store()
            .get_description("calls")
            .unwrap()
            .auto_subgroups
    );
    assert!(config::read_desc(&format!("calls/{id}")).is_err());
    let (s, t) = (
        config::tokens().get(ta).unwrap().0,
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
    assert!(
        config::tokens().get(ta).is_err() && config::tokens().get(tb).is_err(),
        "tokens revoked"
    );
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
    assert!(config::tokens().get(&token).is_err());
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
    name: StdMutex<String>,
    stats: StdMutex<Option<Value>>,
}

impl galene::group::Client for Dummy {
    fn id(&self) -> String {
        self.id.clone()
    }
    fn username(&self) -> String {
        self.name.lock().unwrap().clone()
    }
    fn permissions(&self) -> Vec<String> {
        vec![]
    }
    fn data(&self) -> Map<String, Value> {
        Map::new()
    }
    fn init(&self, username: String, _: Vec<String>) {
        *self.name.lock().unwrap() = username;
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
        _: &Arc<galene::group::Group>,
        _: &str,
        _: Option<Arc<galene::media::UpConn>>,
        _: Vec<Arc<galene::media::UpTrack>>,
        _: &str,
    ) {
    }
    fn request_conns(
        &self,
        _: Arc<dyn galene::group::Client>,
        _: &Arc<galene::group::Group>,
        _: &str,
    ) {
    }
    fn joined(&self, _: &str, _: &str) {}
    fn kick(&self, _: &str, _: Option<&str>, _: &str) {}
    fn stats(&self) -> Option<tokio::sync::oneshot::Receiver<Value>> {
        let v = self.stats.lock().unwrap().clone()?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let _ = tx.send(v);
        Some(rx)
    }
}

fn join(
    group: &str,
    token: &str,
) -> Result<(Arc<galene::group::Group>, Arc<Dummy>), galene::group::JoinError> {
    let d = Arc::new(Dummy {
        id: random(8),
        name: StdMutex::new(String::new()),
        stats: StdMutex::new(None),
    });
    let g = galene::group::add_client(group, d.clone(), Some(creds(token)))?;
    Ok((g, d))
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
    galene::group::del_client(&g, da.as_ref());
    tokio::time::sleep(Duration::from_millis(2000)).await;
    assert!(lock().calls.contains_key(id));
    let (_, da) = join(group, call["token"].as_str().unwrap()).unwrap();
    galene::group::del_client(&g, da.as_ref());
    galene::group::del_client(&g, db.as_ref());
    let t0 = Instant::now();
    assert_eq!(ea.wait("ended").await, json!({"type": "ended", "id": id}));
    assert!(t0.elapsed() >= Duration::from_millis(1000));
    assert_eq!(history(&a).await[0]["status"], "completed");
    assert!(
        join(group, call["token"].as_str().unwrap()).is_err(),
        "token revoked"
    );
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
    let basic = |u: &str, p: &str| {
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("{u}:{p}"))
        )
    };
    let call = |method: &str, path: &str, auth: String, body: &str| {
        let r = HttpRequest::builder()
            .method(method)
            .uri(format!("http://localhost/calls-api/v1/admin/{path}"))
            .header("Authorization", auth)
            .body(Body::from(body.to_owned()))
            .unwrap();
        async move {
            let res = galene::web::router().oneshot(r).await.unwrap();
            let code = res.status();
            let body = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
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
            .update_user(&group, u, false, "", &UserDescription::default())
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
                format!(
                    "Basic {}",
                    base64::engine::general_purpose::STANDARD.encode("root:root-pw")
                ),
            )
            .body(Body::empty())
            .unwrap();
        async move {
            let res = galene::web::router().oneshot(r).await.unwrap();
            let code = res.status();
            let body = axum::body::to_bytes(res.into_body(), usize::MAX)
                .await
                .unwrap();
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
    let expires = OffsetDateTime::parse(
        inv["expires"].as_str().unwrap(),
        &time::format_description::well_known::Rfc3339,
    )
    .unwrap();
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
    let with = json!([{"username": "alice", "name": ""}]);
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
    let (_, perms) = permission(
        acc["group"].as_str().unwrap(),
        acc["token"].as_str().unwrap(),
    )
    .unwrap();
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
        json!([{"username": "carol", "name": ""}])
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
    assert!(permission(group, call["token"].as_str().unwrap()).is_err());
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

    // Not answered in time: missed for her, the call goes on.
    lock().ring_timeout = Duration::from_millis(300);
    act(&c, &id, "add", json!({"to": "alice"})).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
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
        .update_user(&group, "dave", false, "", &UserDescription::default())
        .unwrap();
    config::store()
        .set_user_password(&group, "dave", false, Password::plain("dave-pw-1"))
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
            .update_user(&group, &u, false, "", &UserDescription::default())
            .unwrap();
        let pw = Password {
            kind: "plain".into(),
            key: Some(format!("{u}-password")),
            ..Default::default()
        };
        config::store()
            .set_user_password(&group, &u, false, pw)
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
        .get_user_tag(&group, "alice", false)
        .unwrap();
    config::store()
        .update_user(&group, "alice", false, &etag, &desc)
        .unwrap();
    let a = login("alice", "alice-pw").await;
    assert_eq!(
        api("PUT", "admin/roles/alice", &a, json!({"admin": true}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let etag = config::store()
        .get_user_tag(&group, "alice", false)
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["present".into(), "admin".into()]),
        ..Default::default()
    };
    config::store()
        .update_user(&group, "alice", false, &etag, &desc)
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
        .get_user_tag(&group, "alice", false)
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .update_user(&group, "alice", false, &etag, &desc)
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
        .set_user_password(
            &group,
            "bob",
            false,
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
        .get_user_tag(&group, "alice", false)
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .update_user(&group, "alice", false, &etag, &desc)
        .unwrap();
    let mut eb = listen(&b);

    // None yet: the back office asks for one; the apps show none.
    assert_eq!(
        api("GET", "admin/server", &a, Value::Null).await,
        (StatusCode::OK, json!({"name": ""}))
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
        json!({"name": "Home server"})
    );
    // Kept across a restart.
    init(env.data.path(), env._groups.path());
    assert_eq!(
        api("GET", "admin/server", &a, Value::Null).await.1,
        json!({"name": "Home server"})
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
        .get_user_tag(&group, "alice", false)
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .update_user(&group, "alice", false, &etag, &desc)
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
        json!({"simple": false, "lang": "", "voice": false})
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
    assert_eq!(
        api("PUT", "admin/settings/bob", &a, json!({"lang": "de"}))
            .await
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api(
            "PUT",
            "admin/settings/bob",
            &a,
            json!({"simple": true, "lang": "fa", "voice": true})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        eb.wait("settings").await["settings"],
        json!({"simple": true, "lang": "fa", "voice": true})
    );
    assert_eq!(
        api("GET", "me", &b, Value::Null).await.1["settings"],
        json!({"simple": true, "lang": "fa", "voice": true})
    );
    // The user changes one; the other stays.
    assert_eq!(
        api("PUT", "settings", &b, json!({"simple": false})).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        eb.wait("settings").await["settings"],
        json!({"simple": false, "lang": "fa", "voice": true})
    );
    assert_eq!(
        row(api("GET", "admin/accounts", &a, Value::Null).await.1)["settings"],
        json!({"simple": false, "lang": "fa", "voice": true})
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
            let res = galene::web::router().oneshot(r).await.unwrap();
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
    std::fs::write(env.data.path().join("config.json"), config).unwrap();
    galene::config::init(env._groups.path(), env.data.path());
    assert_eq!(
        go("/invite/bob", desktop).await.1,
        "https://calls.example:8443/calls/#u=bob"
    );
    assert_eq!(
        go("/invite/bob", in_app).await.1,
        "https://calls.example:8443/calls/#u=bob",
        "a web view can't open apps"
    );
    let fallback = "https%3A%2F%2Fcalls.example%3A8443%2Fcalls%2F%23u%3Dbob";
    let want = format!(
        "intent://calls.example:8443/calls/?u=bob#Intent;scheme=twogether;S.browser_fallback_url={fallback};end"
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
}

#[tokio::test]
async fn first_administrator() {
    let _serial = galene::SERIAL.lock().await;
    galene::set_app(crate::app());
    galene::init_test_server(true, &std::env::temp_dir());
    let (groups, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    galene::config::init(groups.path(), data.path());
    init(data.path(), groups.path());

    // A new server: the back office may add accounts, and the account admin comes with an invite.
    let code = first_run(data.path()).expect("an invite for admin");
    assert_eq!(
        std::fs::read_to_string(data.path().join("config.json")).unwrap(),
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
    std::fs::write(data.path().join("config.json"), "{}").unwrap();
    assert_eq!(first_run(data.path()), None);
    assert_eq!(
        std::fs::read_to_string(data.path().join("config.json")).unwrap(),
        "{}"
    );
}

/// A raw request (the picture endpoints don't take JSON): status, headers and body.
async fn raw(
    method: &str,
    path: &str,
    session: &str,
    body: Vec<u8>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut r = HttpRequest::builder()
        .method(method)
        .uri(format!("http://localhost/calls-api/v1/{path}"));
    if !session.is_empty() {
        r = r.header("Authorization", format!("Bearer {session}"));
    }
    let res = galene::web::router()
        .oneshot(r.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    let (parts, body) = res.into_parts();
    (
        parts.status,
        parts.headers,
        axum::body::to_bytes(body, usize::MAX)
            .await
            .unwrap()
            .to_vec(),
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
}

// ---------- push ----------

#[derive(Default)]
struct Mock {
    token_requests: Vec<Value>,
    messages: Vec<Value>,
}

/// A local stand-in for Google's token endpoint and FCM.
async fn mock_fcm(seen: Arc<StdMutex<Mock>>) -> String {
    use rsa::pkcs8::DecodePrivateKey;
    use rsa::signature::Verifier;
    let public = rsa::PrivateKey::from_pkcs8_pem(TEST_KEY)
        .unwrap()
        .to_public_key();
    let verifier = rsa::pkcs1v15::VerifyingKey::<Sha256>::new(public);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let s1 = seen.clone();
    let app = Router::new()
        .route(
            "/token",
            post(move |body: Bytes| async move {
                let form: std::collections::HashMap<String, String> = url::form_urlencoded::parse(&body).into_owned().collect();
                assert_eq!(form["grant_type"], "urn:ietf:params:oauth:grant-type:jwt-bearer");
                let parts: Vec<&str> = form["assertion"].split('.').collect();
                let b64 = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).unwrap();
                let sig = rsa::pkcs1v15::Signature::try_from(b64(parts[2]).as_slice()).unwrap();
                verifier.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig).expect("RS256 signature");
                let header: Value = serde_json::from_slice(&b64(parts[0])).unwrap();
                assert_eq!(header["alg"], "RS256");
                let claims: Value = serde_json::from_slice(&b64(parts[1])).unwrap();
                s1.lock().unwrap().token_requests.push(claims);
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
                seen.lock().unwrap().messages.push(m);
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
        tokio::time::sleep(Duration::from_millis(20)).await;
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
    let seen = Arc::new(StdMutex::new(Mock::default()));
    let base = mock_fcm(seen.clone()).await;
    let key = json!({
        "type": "service_account",
        "project_id": "test-project",
        "client_email": "twogether@test-project.iam.gserviceaccount.com",
        "private_key": TEST_KEY,
        "token_uri": format!("{base}/token"),
    });
    std::fs::write(env.data.path().join("fcm.json"), key.to_string()).unwrap();
    std::fs::write(env.data.path().join("calls.json"), r#"{"fcm": "fcm.json"}"#).unwrap();
    push::ENDPOINTS.write().unwrap().fcm = base.clone();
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
    std::fs::write(
        env.data.path().join("google-services.json"),
        services(&["app.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"],
        json!({"projectId": "test-project", "senderId": "123456789012", "appId": apk["appId"], "apiKey": apk["apiKey"], "apps": {"app.twogether": apk}})
    );
    // The Play app (you.me.twogether) beside the APK: apps before 1.9 keep the APK's at the top.
    std::fs::write(
        env.data.path().join("google-services.json"),
        services(&["you.me.twogether", "app.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"],
        json!({"projectId": "test-project", "senderId": "123456789012", "appId": apk["appId"], "apiKey": apk["apiKey"],
            "apps": {"app.twogether": apk, "you.me.twogether": play}})
    );
    std::fs::write(
        env.data.path().join("google-services.json"),
        services(&["you.me.twogether"]),
    )
    .unwrap();
    assert_eq!(
        api("GET", "config", "", Value::Null).await.1["firebase"]["appId"],
        play["appId"]
    );
    std::fs::write(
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
    until("incoming pushes", || {
        seen.lock().unwrap().messages.len() == 3
    })
    .await;
    {
        let m = seen.lock().unwrap();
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
    until("cancelled push", || {
        seen.lock().unwrap().messages.len() == 4
    })
    .await;
    {
        let m = seen.lock().unwrap();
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
    until("incoming pushes", || {
        seen.lock().unwrap().messages.len() == 6
    })
    .await;
    assert_eq!(
        seen.lock().unwrap().messages[4]["message"]["data"]["video"],
        "0"
    );
    api("POST", &format!("calls/{id}/cancel"), &a, Value::Null).await;
    until("cancelled pushes", || {
        seen.lock().unwrap().messages.len() == 8
    })
    .await;
    for m in &seen.lock().unwrap().messages[6..] {
        let server = if m["message"]["token"] == "bob-phone" {
            "http://phone.example:8443"
        } else {
            "http://localhost"
        };
        let missed = json!({"type": "cancelled", "id": id, "missed": "1", "caller": "alice", "name": "Alice Liddell", "avatar": "0", "video": "0", "server": server});
        assert_eq!(m["message"]["data"], missed);
    }
    assert_eq!(seen.lock().unwrap().token_requests.len(), 1);

    // Ring status: how bob's phones ring reaches alice, the most audible one kept. Only someone in
    // bob's contacts can have them ring louder: an Android push of the call again, marked loud.
    let mut ea = listen(&a);
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    let id = call["id"].as_str().unwrap().to_owned();
    until("incoming pushes", || {
        seen.lock().unwrap().messages.len() == 10
    })
    .await;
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
    assert_eq!(
        api("POST", &louder, &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    until("loud pushes", || seen.lock().unwrap().messages.len() == 12).await;
    for m in &seen.lock().unwrap().messages[10..] {
        assert_eq!(m["message"]["data"]["loud"], "1");
        assert_eq!(m["message"]["data"]["type"], "incoming");
    }
    assert!(
        ea.pending().iter().all(|e| e["type"] != "ringer"),
        "vibrate is less than sound: not sent"
    );
    api("POST", &format!("calls/{id}/accept"), &b, Value::Null).await;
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
    let n = seen.lock().unwrap().messages.len();
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob"})).await;
    until("incoming pushes", || {
        seen.lock().unwrap().messages.len() == n + 2
    })
    .await;
    api(
        "POST",
        &format!("calls/{}/decline", call["id"].as_str().unwrap()),
        &b,
        Value::Null,
    )
    .await;
    until("cancelled push", || {
        seen.lock().unwrap().messages.len() == n + 3
    })
    .await;
    let msg = seen.lock().unwrap().messages[n + 2]["message"].clone();
    assert_eq!(msg["token"], "bob-phone");
    assert_eq!(
        msg["data"],
        json!({"type": "cancelled", "id": call["id"], "server": "http://localhost"}),
        "declined: not missed"
    );

    // Not answered in time: missed.
    lock().ring_timeout = Duration::from_millis(300);
    let n = seen.lock().unwrap().messages.len();
    let (_, call) = api("POST", "calls", &a, json!({"to": "bob", "video": true})).await;
    until("missed pushes", || {
        seen.lock().unwrap().messages.len() == n + 4
    })
    .await;
    let missed = json!({"type": "cancelled", "id": call["id"], "missed": "1", "caller": "alice", "name": "Alice Liddell", "avatar": "0", "video": "1", "server": "http://localhost"});
    assert!(
        seen.lock().unwrap().messages[n + 2..]
            .iter()
            .all(|m| m["message"]["data"] == missed)
    );

    // Someone added who doesn't answer in time, or still rings when the call ends: missed, from
    // whoever added them.
    let c = login("carol", "carol-pw").await;
    api("POST", "push", &c, json!({"token": "carol-phone"})).await;
    let n = seen.lock().unwrap().messages.len();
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
        seen.lock().unwrap().messages.len() == n + 5
    })
    .await;
    let from_bob = json!({"type": "cancelled", "id": id, "missed": "1", "caller": "bob", "name": "", "avatar": "0", "video": "1", "server": "http://localhost"});
    let last = || seen.lock().unwrap().messages.last().unwrap()["message"].clone();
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
        seen.lock().unwrap().messages.len() == n + 7
    })
    .await;
    assert_eq!(last()["data"], from_bob);
}

// ---------- the back office's past calls ----------

/// A back-office request with the admin API's credentials.
async fn admin_get(path: &str) -> (StatusCode, Value) {
    let auth = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("root:root-pw")
    );
    let r = HttpRequest::builder()
        .uri(format!("http://localhost/calls-api/v1/admin/{path}"))
        .header("Authorization", auth)
        .body(Body::empty())
        .unwrap();
    let res = galene::web::router().oneshot(r).await.unwrap();
    let code = res.status();
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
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
    *da.stats.lock().unwrap() =
        Some(json!({"up": conn(1e6, 0.02, Some(40.0)), "down": conn(5e5, 0.0, Some(60.0))}));
    *db.stats.lock().unwrap() = Some(json!({"down": conn(1e6, 0.1, None)})); // sends nothing
    admin::sample(&id, &group).await;
    *da.stats.lock().unwrap() =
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
    let t = |k: &str| {
        OffsetDateTime::parse(
            first[k].as_str().unwrap(),
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap()
    };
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
        .get_user_tag("calls", "alice", false)
        .unwrap();
    let desc = UserDescription {
        permissions: galene_config::Permissions::List(vec!["admin".into()]),
        ..Default::default()
    };
    config::store()
        .update_user("calls", "alice", false, &etag, &desc)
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
    assert!(permission(&group, tc["token"].as_str().unwrap()).is_err());
    assert!(permission(&group, tb["token"].as_str().unwrap()).is_ok());

    // Bob deleted: alice would be alone, so the call ends, with every token.
    assert_eq!(
        api("DELETE", "admin/accounts/bob", &a, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert!(!lock().calls.contains_key(&id));
    assert!(permission(&group, call["token"].as_str().unwrap()).is_err());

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
    assert_eq!(busy(&lock().log), 1);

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
    let basic = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("root:root-pw")
    );
    let admin = |origin: Option<&str>| {
        let mut r = HttpRequest::builder()
            .method("POST")
            .uri("http://localhost/calls-api/v1/admin/invites/carol")
            .header("Authorization", basic.clone());
        if let Some(o) = origin {
            r = r.header("Origin", o);
        }
        let r = r.body(Body::from(r#"{"reset": true}"#)).unwrap();
        async move { galene::web::router().oneshot(r).await.unwrap().status() }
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
    galene_config::throttle::enable(true); // as the server, from its start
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
    // Now even the right password waits; other accounts don't.
    assert_eq!(login_as("bob-pw-1").await, StatusCode::TOO_MANY_REQUESTS);
    login("alice", "alice-pw").await;
    galene_config::throttle::reset();
    login("bob", "bob-pw-1").await;
}

/// A login from `peer`, as the web server sees it.
async fn login_from(peer: &str, user: &str, pw: &str) -> StatusCode {
    let peer: std::net::SocketAddr = format!("{peer}:40000").parse().unwrap();
    let req = HttpRequest::builder()
        .method("POST")
        .uri("http://localhost/calls-api/v1/login")
        .extension(axum::extract::ConnectInfo(peer))
        .body(Body::from(
            json!({"username": user, "password": pw}).to_string(),
        ))
        .unwrap();
    galene::web::router().oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn a_guesser_waits_alone_and_learns_no_names() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    galene_config::throttle::enable(true);
    let (guesser, owner) = ("203.0.113.5", "203.0.113.6");
    for _ in 0..5 {
        assert_eq!(
            login_from(guesser, "bob", "guess").await,
            StatusCode::UNAUTHORIZED
        );
        // A name that isn't an account's counts the same: the wait doesn't tell which exist.
        assert_eq!(
            login_from(guesser, "nobody", "guess").await,
            StatusCode::UNAUTHORIZED
        );
    }
    for user in ["bob", "nobody"] {
        assert_eq!(
            login_from(guesser, user, "bob-pw-1").await,
            StatusCode::TOO_MANY_REQUESTS,
            "{user}"
        );
    }
    // Bob himself, from elsewhere, isn't kept out by someone else's guesses.
    assert_eq!(login_from(owner, "bob", "bob-pw-1").await, StatusCode::OK);
    galene_config::throttle::reset();
}

#[tokio::test]
async fn only_a_calls_room_can_be_joined() {
    let _serial = galene::SERIAL.lock().await;
    let _env = setup(false);
    let with_password = |group: &str| {
        let d = Arc::new(Dummy {
            id: random(8),
            name: StdMutex::new(String::new()),
            stats: StdMutex::new(None),
        });
        let creds = ClientCredentials {
            username: Some("alice".into()),
            password: "alice-pw".into(),
            ..creds("")
        };
        galene::group::add_client(group, d, Some(creds)).map(|_| ())
    };
    // The accounts group, with an account's own password: as if it weren't there.
    for group in [settings().group, rooms_group()] {
        assert!(
            matches!(
                with_password(&group),
                Err(galene::group::JoinError::NotFound)
            ),
            "{group}"
        );
    }
    // A call's room is asked for its pass, as before.
    let room = format!("{}/nothing-here", rooms_group());
    assert!(matches!(
        with_password(&room),
        Err(galene::group::JoinError::NotAuthorised(_))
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
    assert!(config::tokens().get(&old).is_err());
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
    assert_eq!(sockets[0].rx.try_recv(), Ok(None));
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
    galene::web::router().oneshot(r).await.unwrap()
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
    std::fs::create_dir_all(&dir).unwrap();
    // Cut short, as a power cut could leave it.
    let half = r#"{"name": "Alice Lid"#;
    std::fs::write(dir.join("alice.json"), half).unwrap();
    let a = login("alice", "alice-pw").await;
    // The next save would have been the end of it.
    assert_eq!(
        api("PUT", "name", &a, json!({"name": "Alice"})).await.0,
        StatusCode::NO_CONTENT
    );
    let kept: Vec<String> = std::fs::read_dir(&dir)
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
    assert_eq!(std::fs::read_to_string(dir.join(&kept[0])).unwrap(), half);
}
