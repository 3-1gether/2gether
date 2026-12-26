//! The real server, as the people around it use it: who sets it up and runs it, who has an account
//! on it, and somebody with an iPhone (with a stand-in for Apple). The web pages and the Android
//! app have their own tests (`*-e2e.mjs`).
#![allow(clippy::unwrap_used, reason = "test helpers")]

use std::fs;
use std::net::{SocketAddr, TcpListener};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use bytes::Bytes;
use h2::server;
use http::Response;
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::{TcpListener as AsyncListener, TcpStream};
use tokio::runtime;

/// How long anybody waits before calling it broken.
const PATIENCE: Duration = Duration::from_secs(20);

fn wait_for<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(start.elapsed() < PATIENCE, "waited for {what}");
        thread::sleep(Duration::from_millis(50));
    }
}

/// The folder a server keeps everything in.
struct Folder(TempDir);

impl Folder {
    fn new() -> Self {
        let folder = Self(tempfile::tempdir().unwrap());
        for name in ["data", "groups"] {
            fs::create_dir(folder.path(name)).unwrap();
        }
        folder
    }
    /// With Alice, who runs the server, and Bob.
    fn with_people() -> Self {
        let folder = Self::new();
        let people = json!({"users": {
            "alice": {"password": "wonderland", "permissions": ["admin"]},
            "bob": {"password": "builder-bob"},
        }});
        folder.write("groups/calls.json", &people.to_string());
        folder
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }
    fn write(&self, name: &str, text: &str) {
        fs::write(self.path(name), text).unwrap();
    }
}

struct Server {
    process: Child,
    url: String,
    log: PathBuf,
}

impl Server {
    fn start(folder: &Folder, environment: &[(&str, &str)]) -> Self {
        let port = TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .unwrap()
            .port();
        let log = folder.path("log");
        let process = Command::new(env!("CARGO_BIN_EXE_twogether"))
            .args(["-insecure", "-turn", "", "-http"])
            .arg(format!("127.0.0.1:{port}"))
            .arg("-data")
            .arg(folder.path("data"))
            .arg("-groups")
            .arg(folder.path("groups"))
            .envs(environment.iter().copied())
            .stdout(Stdio::null())
            .stderr(fs::File::create(&log).unwrap())
            .spawn()
            .unwrap();
        let server = Self {
            process,
            url: format!("http://127.0.0.1:{port}"),
            log,
        };
        wait_for("the server to start", || {
            ureq::get(format!("{}/calls/", server.url)).call().ok()
        });
        server
    }

    /// As systemd and Docker stop it.
    fn stop(mut self) {
        self.asks_to_stop();
        let end = wait_for("the server to stop", || self.process.try_wait().unwrap());
        assert!(end.success(), "{end}");
    }

    fn asks_to_stop(&self) {
        let pid = self.process.id().to_string();
        let asked = Command::new("kill").args(["-TERM", &pid]).status().unwrap();
        assert!(asked.success());
    }

    fn log(&self) -> String {
        fs::read_to_string(&self.log).unwrap()
    }

    /// The code of the first administrator's link, if the log has one.
    fn first_link(&self) -> Option<String> {
        let log = self.log();
        let (_, after) = log.split_once("/invite/admin?code=")?;
        Some(after.split_whitespace().next()?.to_owned())
    }

    /// What the calls app and the back office ask, and the answer.
    fn ask(&self, method: &str, path: &str, session: &str, body: &Value) -> (u16, Value) {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into();
        let request = http::Request::builder()
            .method(method)
            .uri(format!("{}/calls-api/v1/{path}", self.url))
            .header("Authorization", format!("Bearer {session}"))
            .body(if body.is_null() {
                String::new()
            } else {
                body.to_string()
            })
            .unwrap();
        let mut answer = agent.run(request).unwrap();
        let text = answer.body_mut().read_to_string().unwrap();
        (
            answer.status().as_u16(),
            serde_json::from_str(&text).unwrap_or(Value::Null),
        )
    }

    fn signs_in(&self, username: &str, password: &str) -> String {
        let who = json!({"username": username, "password": password});
        let (status, answer) = self.ask("POST", "login", "", &who);
        assert_eq!(status, 200, "{answer}");
        answer["session"].as_str().unwrap().to_owned()
    }

    /// Opens an invite link and chooses a password.
    fn accepts_invite(&self, username: &str, code: &str, password: &str) -> String {
        let answer = json!({"username": username, "code": code, "password": password});
        let (status, answer) = self.ask("POST", "claim", "", &answer);
        assert_eq!(status, 200, "{answer}");
        answer["session"].as_str().unwrap().to_owned()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        // Not killed: `make coverage` counts what a server ran once it has ended by itself.
        if matches!(self.process.try_wait(), Ok(None)) {
            self.asks_to_stop();
            let _ = self.process.wait();
        }
    }
}

/// Nothing is prepared: the log says how to begin, and what people did is there after a restart.
#[test]
fn a_new_server_and_its_first_people() {
    let folder = Folder::new();
    let server = Server::start(&folder, &[]);
    let code = wait_for("the first link", || server.first_link());
    let admin = server.accepts_invite("admin", &code, "correct horse");
    let grandma = json!({"username": "grandma", "name": "Grandma"});
    let (status, invite) = server.ask("POST", "admin/accounts", &admin, &grandma);
    assert_eq!(status, 201, "{invite}");
    server.accepts_invite(
        "grandma",
        invite["code"].as_str().unwrap(),
        "battery staple",
    );
    server.stop();

    let server = Server::start(&folder, &[]);
    assert_eq!(server.first_link(), None, "there is an administrator");
    let session = server.signs_in("grandma", "battery staple");
    let (_, me) = server.ask("GET", "me", &session, &Value::Null);
    assert_eq!(me["name"], "Grandma");
    // The administrator's session goes on as well: nobody has to sign in again after an update.
    let (status, people) = server.ask("GET", "admin/accounts", &admin, &Value::Null);
    assert_eq!(status, 200);
    let names: Vec<_> = people
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["username"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(names, ["admin", "grandma"]);
    server.stop();
}

/// Its owner manages the accounts in the file, not in the back office: people can call, and who
/// tries to add or change somebody is told why not.
#[test]
fn a_server_whose_accounts_cant_be_changed() {
    let folder = Folder::with_people();
    folder.write("data/config.json", r#"{"writableGroups": false}"#);
    folder.write("data/calls.json", r#"{"registration": true}"#);
    let server = Server::start(&folder, &[]);
    let alice = server.signs_in("alice", "wonderland");
    let (_, link) = server.ask("POST", "admin/sign-ins/bob", &alice, &Value::Null);
    let change = json!({"username": "carol", "password": "carols-own-1", "reset": true});
    for (method, path, who) in [
        ("POST", "admin/accounts", alice.as_str()),
        ("DELETE", "admin/accounts/bob", &alice),
        ("POST", "admin/invites/bob", &alice),
        ("POST", "register", ""),
    ] {
        let (status, answer) = server.ask(method, path, who, &change);
        assert_eq!(status, 403, "{path}: {answer}");
        let why = answer["error"].as_str().unwrap();
        assert!(
            why.contains("can't be changed") || why.contains("closed"),
            "{path}: {why}"
        );
    }
    // Nothing changed for Bob: the link sent to him earlier still signs him in.
    let link = json!({"username": "bob", "code": link["code"]});
    let (status, answer) = server.ask("POST", "sign-in", "", &link);
    assert_eq!(status, 200, "{answer}");
    let (status, _) = server.ask(
        "POST",
        "calls",
        &alice,
        &json!({"to": "bob", "video": true}),
    );
    assert_eq!(status, 201);
}

/// A slip in the settings file: the log says so, and the family can still call.
#[test]
fn a_mistake_in_the_settings() {
    let folder = Folder::with_people();
    folder.write("data/calls.json", r#"{"registration": true"#);
    let server = Server::start(&folder, &[]);
    assert!(server.log().contains("calls.json"), "{}", server.log());
    server.signs_in("bob", "builder-bob");
    server.stop();
}

/// What Apple is asked: whose iPhone, with which key's signature, and what for.
struct Push {
    device: String,
    signature: String,
    message: Value,
}

/// Stands in for Apple: answers for each device as `answer` says.
fn apple(listener: TcpListener, answer: fn(&str) -> (u16, &'static str)) -> Receiver<Push> {
    let (tx, rx) = mpsc::channel();
    listener.set_nonblocking(true).unwrap();
    thread::spawn(move || {
        runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async move {
                let listener = AsyncListener::from_std(listener).unwrap();
                while let Ok((socket, _)) = listener.accept().await {
                    serve_apple(server::handshake(socket).await.unwrap(), &tx, answer).await;
                }
            });
    });
    rx
}

async fn serve_apple(
    mut connection: server::Connection<TcpStream, Bytes>,
    seen: &Sender<Push>,
    answer: fn(&str) -> (u16, &'static str),
) {
    while let Some(Ok((request, mut respond))) = connection.accept().await {
        let (head, mut body) = request.into_parts();
        let mut message = Vec::new();
        while let Some(Ok(part)) = body.data().await {
            message.extend_from_slice(&part);
        }
        let device = head.uri.path().trim_start_matches("/3/device/").to_owned();
        let (status, reason) = answer(&device);
        let response = Response::builder().status(status).body(()).unwrap();
        let mut stream = respond.send_response(response, false).unwrap();
        let reason = json!({"reason": reason}).to_string();
        stream.send_data(reason.into(), true).unwrap();
        let _ = seen.send(Push {
            device,
            signature: head.headers["authorization"].to_str().unwrap().to_owned(),
            message: serde_json::from_slice(&message).unwrap(),
        });
    }
}

/// A server with a key from Apple, and Bob signed in on iPhones with these tokens.
fn with_iphones(folder: &Folder, apple: SocketAddr, tokens: &[&str]) -> (Server, String) {
    let key = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new());
    let key = STANDARD.encode(key.unwrap().as_ref());
    folder.write(
        "data/AuthKey_ABC.p8",
        &format!("-----BEGIN PRIVATE KEY-----\n{key}\n-----END PRIVATE KEY-----\n"),
    );
    let settings = json!({"apns": {"key": "AuthKey_ABC.p8", "keyId": "ABC", "teamId": "TEAM"}});
    folder.write("data/calls.json", &settings.to_string());
    let server = Server::start(
        folder,
        &[("TWOGETHER_APNS_URL", &format!("http://{apple}"))],
    );
    for token in tokens {
        let bob = server.signs_in("bob", "builder-bob"); // a phone each
        let phone = json!({"token": token, "platform": "ios", "device": token});
        let (status, answer) = server.ask("POST", "push", &bob, &phone);
        assert_eq!(status, 204, "{answer}");
    }
    let alice = server.signs_in("alice", "wonderland");
    (server, alice)
}

/// Alice calls Bob and gives up.
fn calls_bob(server: &Server, alice: &str) {
    let (status, call) = server.ask("POST", "calls", alice, &json!({"to": "bob", "video": true}));
    assert_eq!(status, 201, "{call}");
    let id = call["id"].as_str().unwrap();
    let (status, _) = server.ask("POST", &format!("calls/{id}/cancel"), alice, &Value::Null);
    assert_eq!(status, 204);
}

/// Bob's iPhone rings and stops when Alice gives up; the one he sold is forgotten.
#[test]
fn an_iphone_rings() {
    let folder = Folder::with_people();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let pushes = apple(listener, |device| match device {
        "50d1" => (410, "Unregistered"),
        "bad0" => (400, "BadDeviceToken"),
        _ => (200, ""),
    });
    let (server, alice) = with_iphones(&folder, at, &["ab12", "50d1", "bad0"]);
    calls_bob(&server, &alice);
    let mut rings: Vec<_> = (0..3)
        .map(|_| pushes.recv_timeout(PATIENCE).unwrap())
        .collect();
    rings.sort_by(|a, b| a.device.cmp(&b.device));
    let devices: Vec<_> = rings.iter().map(|r| r.device.as_str()).collect();
    assert_eq!(devices, ["50d1", "ab12", "bad0"]);
    assert_eq!(rings[1].message["type"], "incoming");
    assert_eq!(rings[1].message["caller"], "alice");

    // The back office shows the phones that get his calls: only the one he has.
    wait_for("the old phones to go", || {
        let (_, people) = server.ask("GET", "admin/accounts", &alice, &Value::Null);
        let bob = people.as_array()?.iter().find(|p| p["username"] == "bob")?;
        (bob["devices"].as_array()?.len() == 1).then_some(())
    });
    let over = wait_for("the end of the ringing", || {
        pushes
            .recv_timeout(PATIENCE)
            .ok()
            .filter(|p| p.device == "ab12")
    });
    assert_eq!(over.message["type"], "cancelled");
    assert_eq!(over.message["id"], rings[1].message["id"]);
}

/// Apple can't be reached, or refuses the signature: the next call rings all the same.
#[test]
fn an_iphone_rings_again_after_trouble_with_apple() {
    let folder = Folder::with_people();
    // Nobody answers there yet.
    let at = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let (server, alice) = with_iphones(&folder, at, &["ab12"]);
    calls_bob(&server, &alice);
    wait_for("the log to say so", || {
        server.log().contains("APNs: http").then_some(())
    });

    let pushes = apple(TcpListener::bind(at).unwrap(), |_| {
        (403, "ExpiredProviderToken")
    });
    calls_bob(&server, &alice);
    let first = pushes.recv_timeout(PATIENCE).unwrap();
    wait_for("another signature", || {
        calls_bob(&server, &alice);
        let next = pushes.recv_timeout(PATIENCE).unwrap();
        (next.signature != first.signature).then_some(())
    });
}

/// Started twice by mistake: the second one says why it can't, and the first goes on.
#[test]
fn a_port_in_use() {
    let folder = Folder::with_people();
    let server = Server::start(&folder, &[]);
    let other = Folder::new();
    let second = Command::new(env!("CARGO_BIN_EXE_twogether"))
        .args(["-insecure", "-turn", "", "-http"])
        .arg(server.url.trim_start_matches("http://"))
        .arg("-data")
        .arg(other.path("data"))
        .arg("-groups")
        .arg(other.path("groups"))
        .output()
        .unwrap();
    let says = String::from_utf8_lossy(&second.stderr).into_owned();
    assert!(says.contains("in use"), "{says}");
    assert!(!second.status.success());
    server.signs_in("bob", "builder-bob");
}
