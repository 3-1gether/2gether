//! Apple Push Notification service: VoIP pushes (PushKit) for the iOS app, which rings with
//! CallKit. HTTP/2 to Apple, authorised with a provider token: an ES256 JWT signed with the
//! team's APNs key (`.p8`). The same data as FCM (push.rs), from one worker thread, so the
//! messages about one call keep their order.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use bytes::Bytes;
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use serde::Deserialize;
use serde_json::{Value, json};

use super::push::Target;

/// `apns` in `data/calls.json`.
#[derive(Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// The APNs key file (`AuthKey_<keyId>.p8`), relative to the data directory.
    pub key: String,
    pub key_id: String,
    pub team_id: String,
    /// The app's bundle id, plus `.voip`.
    #[serde(default = "default_topic")]
    pub topic: String,
}

fn default_topic() -> String {
    "app.twogether.voip".into()
}

const TIMEOUT: Duration = Duration::from_secs(15);

/// Apple's server for a token: apps run from Xcode (platform `ios-sandbox`) get development
/// tokens. `TWOGETHER_APNS_URL` overrides both (tests: `http://` is HTTP/2 without TLS).
fn endpoint(platform: &str, over: Option<&str>) -> String {
    match over {
        Some(url) => url.trim_end_matches('/').to_owned(),
        None if platform == "ios-sandbox" => "https://api.sandbox.push.apple.com".into(),
        None => "https://api.push.apple.com".into(),
    }
}

struct Key {
    file: PathBuf,
    mtime: SystemTime,
    settings: Settings,
    pair: EcdsaKeyPair,
    jwt: Option<(String, Instant)>,
}

impl Key {
    fn new(settings: Settings, file: PathBuf, mtime: SystemTime, pem: &str) -> Result<Key, String> {
        let b64: String = pem
            .lines()
            .filter(|l| !l.starts_with("-----"))
            .map(str::trim)
            .collect();
        let der = STANDARD
            .decode(b64)
            .map_err(|e| format!("{}: {e}", file.display()))?;
        let pair =
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &SystemRandom::new())
                .map_err(|e| format!("{}: {e}", file.display()))?;
        Ok(Key {
            file,
            mtime,
            settings,
            pair,
            jwt: None,
        })
    }

    /// The provider token. Apple refuses one older than an hour, and new ones more often than
    /// every 20 minutes.
    fn token(&mut self) -> Result<String, String> {
        if let Some((t, _)) = self
            .jwt
            .as_ref()
            .filter(|(_, made)| made.elapsed() < Duration::from_secs(40 * 60))
        {
            return Ok(t.clone());
        }
        let header = json!({"alg": "ES256", "kid": self.settings.key_id});
        let claims = json!({"iss": self.settings.team_id, "iat": unix_now()});
        let input = format!(
            "{}.{}",
            URL_SAFE_NO_PAD.encode(header.to_string()),
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        let sig = self
            .pair
            .sign(&SystemRandom::new(), input.as_bytes())
            .map_err(|e| format!("signing: {e}"))?;
        let t = format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig.as_ref()));
        self.jwt = Some((t.clone(), Instant::now()));
        Ok(t)
    }
}

static KEY: Mutex<Option<Key>> = Mutex::new(None);

/// Runs `f` on the APNs key, reloaded when its file or the settings change.
fn with_key<T>(f: impl FnOnce(&mut Key) -> T) -> Result<T, String> {
    let s = super::settings().apns.ok_or("APNs is not configured")?;
    let file = super::data_dir().join(&s.key);
    let mtime = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .map_err(|e| format!("{}: {e}", file.display()))?;
    let mut key = KEY.lock().unwrap();
    if !key
        .as_ref()
        .is_some_and(|k| k.file == file && k.mtime == mtime && k.settings == s)
    {
        let pem = std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
        *key = Some(Key::new(s, file, mtime, &pem)?);
    }
    Ok(f(key.as_mut().expect("set above")))
}

/// Whether a usable key is configured.
pub fn configured() -> bool {
    with_key(|_| ())
        .inspect_err(|e| {
            if super::settings().apns.is_some() {
                log::info!("APNs: {e}")
            }
        })
        .is_ok()
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

struct Job {
    targets: Vec<Target>,
    data: Value,
    /// Until when Apple keeps trying (as push.rs: from when it was queued); none: now or never.
    deadline: Option<Instant>,
}

/// Queues a VoIP push (the FCM data, as JSON) to the given iOS devices.
pub fn send(targets: Vec<Target>, data: Value, deadline: Option<Instant>) {
    static TX: OnceLock<Mutex<mpsc::Sender<Job>>> = OnceLock::new();
    if targets.is_empty() || super::settings().apns.is_none() {
        return;
    }
    let tx = TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("a runtime for APNs");
            for job in rx {
                let (jwt, topic) =
                    match with_key(|k| k.token().map(|t| (t, k.settings.topic.clone()))) {
                        Ok(Ok(t)) => t,
                        Ok(Err(e)) | Err(e) => {
                            log::info!("APNs: {e}");
                            continue;
                        }
                    };
                let over = std::env::var("TWOGETHER_APNS_URL").ok();
                let (dead, refused) = rt.block_on(deliver(job, &jwt, &topic, over.as_deref()));
                for (user, token) in dead {
                    super::drop_push_token(&user, &token);
                }
                if refused {
                    let _ = with_key(|k| k.jwt = None);
                }
            }
        });
        Mutex::new(tx)
    });
    let _ = tx.lock().unwrap().send(Job {
        targets,
        data,
        deadline,
    });
}

/// Sends `job`. Returns the devices Apple will never deliver to again (user, token), and
/// whether it refused the provider token.
async fn deliver(
    job: Job,
    jwt: &str,
    topic: &str,
    over: Option<&str>,
) -> (Vec<(String, String)>, bool) {
    let mut conns: Vec<(String, h2::client::SendRequest<Bytes>)> = Vec::new();
    let (mut dead, mut refused) = (Vec::new(), false);
    for Target {
        user,
        token,
        server,
        platform,
    } in job.targets
    {
        let expiration = match job.deadline.map(super::push::ttl_left) {
            None => 0,
            Some(Some(left)) => unix_now() + left,
            Some(None) => continue, // over while it waited
        };
        let base = endpoint(&platform, over);
        let conn = match conns.iter().find(|(b, _)| *b == base) {
            Some((_, c)) => c.clone(),
            None => match tokio::time::timeout(TIMEOUT, connect(&base)).await {
                Ok(Ok(c)) => {
                    conns.push((base.clone(), c.clone()));
                    c
                }
                Ok(Err(e)) => {
                    log::info!("APNs: {base}: {e}");
                    continue;
                }
                Err(_) => {
                    log::info!("APNs: {base}: timed out");
                    continue;
                }
            },
        };
        let mut data = job.data.clone();
        data["server"] = json!(server);
        let req = http::Request::post(format!("{base}/3/device/{token}"))
            .header("authorization", format!("bearer {jwt}"))
            .header("apns-push-type", "voip")
            .header("apns-topic", topic)
            .header("apns-priority", "10")
            .header("apns-expiration", expiration.to_string())
            .body(());
        let Ok(req) = req else { continue };
        match tokio::time::timeout(TIMEOUT, request(conn, req, data.to_string())).await {
            Ok(Ok((200, _))) => {}
            Ok(Ok((status, body))) => {
                let reason = serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|v| v["reason"].as_str().map(str::to_owned))
                    .unwrap_or_default();
                // 410: the app was uninstalled or its token replaced.
                if status == 410
                    || matches!(reason.as_str(), "BadDeviceToken" | "DeviceTokenNotForTopic")
                {
                    log::info!("APNs: dropping a device's token ({reason})");
                    dead.push((user, token));
                } else {
                    log::info!("APNs: {status} {reason}");
                    refused |= status == 403;
                }
            }
            Ok(Err(e)) => log::info!("APNs: {e}"),
            Err(_) => log::info!("APNs: timed out"),
        }
    }
    (dead, refused)
}

async fn request(
    conn: h2::client::SendRequest<Bytes>,
    req: http::Request<()>,
    body: String,
) -> Result<(u16, String), h2::Error> {
    let mut conn = conn.ready().await?;
    let (response, mut stream) = conn.send_request(req, false)?;
    stream.send_data(Bytes::from(body), true)?;
    let (head, mut body) = response.await?.into_parts();
    let mut out = Vec::new();
    while let Some(chunk) = body.data().await {
        let chunk = chunk?;
        let _ = body.flow_control().release_capacity(chunk.len());
        out.extend_from_slice(&chunk);
    }
    Ok((
        head.status.as_u16(),
        String::from_utf8_lossy(&out).into_owned(),
    ))
}

// shortcut: a new connection per batch of pushes (a few a day); keep one open if calls get frequent, as Apple asks.
async fn connect(base: &str) -> Result<h2::client::SendRequest<Bytes>, String> {
    let url = url::Url::parse(base).map_err(|e| e.to_string())?;
    let host = url.host_str().ok_or("no host")?.to_owned();
    let port = url.port_or_known_default().ok_or("no port")?;
    let tcp = tokio::net::TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|e| e.to_string())?;
    if url.scheme() == "http" {
        return handshake(tcp).await;
    }
    static TLS: OnceLock<tokio_rustls::TlsConnector> = OnceLock::new();
    let tls = TLS.get_or_init(|| {
        let roots = rustls::RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        #[allow(deprecated)] // as in main: the non-deprecated provider needs aws-lc
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut c = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .expect("ring supports the default TLS versions")
            .with_root_certificates(roots)
            .with_no_client_auth();
        c.alpn_protocols = vec![b"h2".to_vec()];
        Arc::new(c).into()
    });
    let name = rustls::pki_types::ServerName::try_from(host).map_err(|e| e.to_string())?;
    handshake(tls.connect(name, tcp).await.map_err(|e| e.to_string())?).await
}

async fn handshake<S>(io: S) -> Result<h2::client::SendRequest<Bytes>, String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (send, conn) = h2::client::handshake(io).await.map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    Ok(send)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{ECDSA_P256_SHA256_FIXED, KeyPair, UnparsedPublicKey};

    fn settings() -> Settings {
        Settings {
            key: "k.p8".into(),
            key_id: "KEY123".into(),
            team_id: "TEAM456".into(),
            topic: default_topic(),
        }
    }

    #[test]
    fn provider_token() {
        let pkcs8 =
            EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
                .unwrap();
        let pem = format!(
            "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
            STANDARD.encode(pkcs8.as_ref())
        );
        let mut k = Key::new(settings(), "k.p8".into(), SystemTime::now(), &pem).unwrap();
        let t = k.token().unwrap();
        assert_eq!(k.token().unwrap(), t, "reused, not signed again");
        let (input, sig) = t.rsplit_once('.').unwrap();
        let part = |i: usize| {
            serde_json::from_slice::<Value>(
                &URL_SAFE_NO_PAD
                    .decode(input.split('.').nth(i).unwrap())
                    .unwrap(),
            )
            .unwrap()
        };
        assert_eq!(part(0), json!({"alg": "ES256", "kid": "KEY123"}));
        assert_eq!(part(1)["iss"], "TEAM456");
        let public = UnparsedPublicKey::new(
            &ECDSA_P256_SHA256_FIXED,
            k.pair.public_key().as_ref().to_vec(),
        );
        public
            .verify(input.as_bytes(), &URL_SAFE_NO_PAD.decode(sig).unwrap())
            .expect("a valid ES256 signature");
        assert!(Key::new(settings(), "k.p8".into(), SystemTime::now(), "not a key").is_err());
    }

    #[test]
    fn voip_pushes_and_dead_tokens() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            // Apple's server, over HTTP/2 without TLS (a connection per batch): every token but
            // "gone" is accepted.
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let apple = tokio::spawn(async move {
                let mut seen = Vec::new();
                for _ in 0..2 {
                    let (socket, _) = listener.accept().await.unwrap();
                    let mut conn = h2::server::handshake(socket).await.unwrap();
                    while let Some(r) = conn.accept().await {
                        let (req, mut respond) = r.unwrap();
                        let (head, mut body) = req.into_parts();
                        let mut data = Vec::new();
                        while let Some(c) = body.data().await {
                            data.extend_from_slice(&c.unwrap());
                        }
                        let gone = head.uri.path().ends_with("/gone");
                        let res = http::Response::builder().status(if gone { 410 } else { 200 }).body(()).unwrap();
                        let mut s = respond.send_response(res, !gone).unwrap();
                        if gone {
                            s.send_data(Bytes::from(r#"{"reason":"Unregistered"}"#), true).unwrap();
                        }
                        seen.push((head, serde_json::from_slice::<Value>(&data).unwrap()));
                    }
                }
                seen
            });
            let target = |user: &str, token: &str, platform: &str| Target {
                user: user.into(),
                token: token.into(),
                server: "https://calls.example:8443".into(),
                platform: platform.into(),
            };
            let job = Job {
                targets: vec![target("bob", "ab12", "ios"), target("bob", "gone", "ios-sandbox")],
                data: json!({"type": "incoming", "id": "c1", "caller": "alice", "video": "1"}),
                deadline: Some(Instant::now() + Duration::from_secs(45)),
            };
            let (dead, refused) = deliver(job, "the-jwt", "app.twogether.voip", Some(&base)).await;
            assert_eq!(dead, [("bob".to_owned(), "gone".to_owned())]);
            assert!(!refused);
            // One that waited past its time isn't sent (nor is a connection made for it).
            let job = Job { targets: vec![target("bob", "ab12", "ios")], data: json!({"type": "incoming", "id": "c0"}), deadline: Some(Instant::now()) };
            assert_eq!(deliver(job, "the-jwt", "app.twogether.voip", Some(&base)).await, (vec![], false));
            // Every push type says which server it's from.
            let job = Job { targets: vec![target("bob", "ab12", "ios")], data: json!({"type": "cancelled", "id": "c1"}), deadline: None };
            deliver(job, "the-jwt", "app.twogether.voip", Some(&base)).await;

            let seen = apple.await.unwrap();
            assert_eq!(seen.len(), 3, "one connection for both of the first batch");
            let (head, body) = &seen[2];
            assert_eq!(head.headers["apns-expiration"], "0", "now or never");
            assert_eq!(body, &json!({"type": "cancelled", "id": "c1", "server": "https://calls.example:8443"}));
            let (head, body) = &seen[0];
            assert_eq!(head.method, "POST");
            assert_eq!(head.uri.path(), "/3/device/ab12");
            let h = |name: &str| head.headers[name].to_str().unwrap().to_owned();
            assert_eq!(h("authorization"), "bearer the-jwt");
            assert_eq!(h("apns-push-type"), "voip");
            assert_eq!(h("apns-topic"), "app.twogether.voip");
            assert_eq!(h("apns-priority"), "10");
            assert!(h("apns-expiration").parse::<u64>().unwrap() >= unix_now() + 40);
            assert_eq!(body, &json!({"type": "incoming", "id": "c1", "caller": "alice", "video": "1", "server": "https://calls.example:8443"}));
        });
    }

    #[test]
    fn endpoints() {
        assert_eq!(endpoint("ios", None), "https://api.push.apple.com");
        assert_eq!(
            endpoint("ios-sandbox", None),
            "https://api.sandbox.push.apple.com"
        );
        assert_eq!(
            endpoint("ios", Some("http://127.0.0.1:9/")),
            "http://127.0.0.1:9"
        );
    }
}
