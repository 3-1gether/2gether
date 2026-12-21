//! Firebase Cloud Messaging, HTTP v1 API: data-only messages, authorised with an OAuth 2
//! access token obtained with an RS256 JWT signed by the service-account key.
//!
//! Messages go through one worker thread: sending never blocks the async runtime or a
//! call, and the messages about one call keep their order (`incoming` before `cancelled`).

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Once;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use parking_lot::{Condvar, Mutex, RwLock};
use rsa::pkcs8::DecodePrivateKey;
use rsa::signature::{SignatureEncoding, Signer};
use serde::Deserialize;
use serde_json::{Value, json};

use super::store::Platform;

/// Where to send; the environment overrides them (tests against a local mock).
pub struct Endpoints {
    /// `TWOGETHER_FCM_URL`, default `https://fcm.googleapis.com`.
    pub fcm: String,
    /// `TWOGETHER_FCM_TOKEN_URL`, default: the key file's `token_uri`.
    pub token: Option<String>,
}

pub static ENDPOINTS: RwLock<Endpoints> = RwLock::new(Endpoints {
    fcm: String::new(),
    token: None,
});

pub fn init() {
    *ENDPOINTS.write() = Endpoints {
        fcm: std::env::var("TWOGETHER_FCM_URL")
            .unwrap_or_else(|_| "https://fcm.googleapis.com".into()),
        token: std::env::var("TWOGETHER_FCM_TOKEN_URL").ok(),
    };
    start();
}

#[derive(Deserialize)]
struct KeyFile {
    project_id: String,
    client_email: String,
    private_key: String,
    #[serde(default)]
    token_uri: String,
}

struct Key {
    file: PathBuf,
    mtime: SystemTime,
    project_id: String,
    client_email: String,
    token_uri: String,
    signer: rsa::pkcs1v15::SigningKey<sha2::Sha256>,
    access: Option<(String, Instant)>,
}

static KEY: Mutex<Option<Key>> = Mutex::new(None);

fn key_path() -> Option<PathBuf> {
    super::settings().fcm.map(|f| super::data_dir().join(f))
}

/// Runs `f` on the service-account key, reloaded when its file changes.
fn with_key<T>(f: impl FnOnce(&mut Key) -> T) -> Result<T, String> {
    let file = key_path().ok_or("push is not configured")?;
    let mtime = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .map_err(|e| format!("{}: {e}", file.display()))?;
    let mut key = KEY.lock();
    let key = match &mut *key {
        Some(k) if k.file == file && k.mtime == mtime => k,
        stale => {
            let data = std::fs::read(&file).map_err(|e| e.to_string())?;
            let k: KeyFile =
                serde_json::from_slice(&data).map_err(|e| format!("{}: {e}", file.display()))?;
            let pk = rsa::PrivateKey::from_pkcs8_pem(&k.private_key)
                .map_err(|e| format!("{}: private_key: {e}", file.display()))?;
            stale.insert(Key {
                file,
                mtime,
                project_id: k.project_id,
                client_email: k.client_email,
                token_uri: if k.token_uri.is_empty() {
                    "https://oauth2.googleapis.com/token".into()
                } else {
                    k.token_uri
                },
                signer: rsa::pkcs1v15::SigningKey::new(pk),
                access: None,
            })
        }
    };
    Ok(f(key))
}

/// The Android app's packages: the server's APK, and the Play app (app.twogether looks like the
/// domain twogether.app, which isn't ours).
const PACKAGES: [&str; 2] = ["app.twogether", "you.me.twogether"];

/// The Firebase app's public IDs for each Android package registered in the project, from the
/// `google-services.json` the Firebase console gives, in the data directory. The app sets up
/// Firebase with its own, so one published app rings through each server's own project.
pub fn app_ids() -> Option<Value> {
    let file = super::data_dir().join("google-services.json");
    let data = std::fs::read(&file).ok()?;
    let ids = serde_json::from_slice::<Value>(&data).ok().and_then(|v| {
        let mut apps = serde_json::Map::new();
        for c in v["client"].as_array()? {
            let package = c["client_info"]["android_client_info"]["package_name"]
                .as_str()
                .unwrap_or_default();
            if let (true, Some(id), Some(key)) = (
                PACKAGES.contains(&package),
                c["client_info"]["mobilesdk_app_id"].as_str(),
                c["api_key"][0]["current_key"].as_str(),
            ) {
                apps.insert(package.into(), json!({"appId": id, "apiKey": key}));
            }
        }
        // Apps before 1.9 read the top-level IDs: the APK's, else the Play app's.
        let first = PACKAGES.iter().find_map(|p| apps.get(*p))?.clone();
        Some(json!({
            "projectId": v["project_info"]["project_id"].as_str()?,
            "senderId": v["project_info"]["project_number"].as_str()?,
            "appId": first["appId"],
            "apiKey": first["apiKey"],
            "apps": apps,
        }))
    });
    if ids.is_none() {
        log::info!(
            "{}: no Android app {} in it",
            file.display(),
            PACKAGES.join(" or ")
        );
    }
    ids
}

/// Whether a usable key is configured.
pub fn configured() -> bool {
    with_key(|_| ())
        .inspect_err(|e| {
            if key_path().is_some() {
                log::info!("FCM: {e}")
            }
        })
        .is_ok()
}

fn jwt(k: &Key, aud: &str) -> String {
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let claims = json!({
        "iss": k.client_email,
        "scope": "https://www.googleapis.com/auth/firebase.messaging",
        "aud": aud,
        "iat": now,
        "exp": now + 3600,
    });
    let input = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","typ":"JWT"}"#),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    );
    let sig = k.signer.sign(input.as_bytes());
    format!("{input}.{}", URL_SAFE_NO_PAD.encode(sig.to_bytes()))
}

/// What FCM's requests need.
struct Bearer {
    /// An OAuth 2 access token.
    token: String,
    project: String,
}

/// A cached access token, or a new one; and the project id.
fn access_token(agent: &ureq::Agent) -> Result<Bearer, String> {
    let token_url = ENDPOINTS.read().token.clone();
    let (cached, assertion, url, project) = with_key(|k| {
        let url = token_url.unwrap_or_else(|| k.token_uri.clone());
        let cached = k
            .access
            .as_ref()
            .filter(|(_, exp)| *exp > Instant::now() + Duration::from_secs(60))
            .map(|(t, _)| t.clone());
        let assertion = if cached.is_none() {
            jwt(k, &url)
        } else {
            String::new()
        };
        (cached, assertion, url, k.project_id.clone())
    })?;
    if let Some(token) = cached {
        return Ok(Bearer { token, project });
    }
    let body: String = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer")
        .append_pair("assertion", &assertion)
        .finish();
    let mut res = agent
        .post(&url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(body)
        .map_err(|e| format!("token: {e}"))?;
    let text = res
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("token: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("token: {} {text}", res.status()));
    }
    #[derive(Deserialize)]
    struct Access {
        access_token: String,
        #[serde(default)]
        expires_in: u64,
    }
    let a: Access = serde_json::from_str(&text).map_err(|e| format!("token: {e}"))?;
    let exp = Instant::now() + Duration::from_secs(a.expires_in.max(60));
    let _ = with_key(|k| k.access = Some((a.access_token.clone(), exp)));
    Ok(Bearer {
        token: a.access_token,
        project,
    })
}

/// A device: its user, push token, the server URL it registered through, and its platform.
pub struct Target {
    pub user: String,
    pub token: String,
    pub server: String,
    pub platform: Platform,
}

struct Job {
    targets: Vec<Target>,
    data: Value,
    /// When its ttl is over, counted from when it was queued.
    deadline: Option<Instant>,
}

/// What is left of a push's time to live, in whole seconds rounded up; None once it's over: a push
/// that waited that long in the queue is about a call that has stopped ringing.
pub fn ttl_left(deadline: Instant) -> Option<u64> {
    let left = deadline.checked_duration_since(Instant::now())?;
    (!left.is_zero()).then(|| left.as_secs_f64().ceil() as u64)
}

/// Why FCM will never deliver to a token again, from its error reply: the app was
/// uninstalled (`UNREGISTERED`), or the token is of another Firebase project
/// (`SENDER_ID_MISMATCH`, e.g. from before the server's key changed).
fn dead_token(reply: &Value) -> Option<String> {
    let codes = reply["error"]["details"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|d| d["errorCode"].as_str());
    codes
        .into_iter()
        .find(|c| matches!(*c, "UNREGISTERED" | "SENDER_ID_MISMATCH"))
        .map(str::to_owned)
}

/// The FCM messages waiting to go, in order: one thread sends them all ([`send`]).
static QUEUE: Mutex<VecDeque<Job>> = Mutex::new(VecDeque::new());
static QUEUED: Condvar = Condvar::new();

/// Queues a data message (all values strings) to the given devices: FCM, or APNs for iOS. With a
/// `ttl`, it goes only within that time from now: one thread sends them all, so one may wait.
/// A device whose `incoming` push for a call is still waiting when the call's `cancelled` one
/// comes gets neither: one account's burst of calls would hold up everyone's ringing.
pub fn send(targets: Vec<Target>, data: Value, ttl: Option<Duration>) {
    let deadline = ttl.map(|t| Instant::now() + t);
    let (ios, mut targets): (Vec<Target>, Vec<Target>) =
        targets.into_iter().partition(|t| t.platform.is_ios());
    super::apns::send(ios, data.clone(), deadline);
    if targets.is_empty() || key_path().is_none() {
        return;
    }
    start();
    let mut q = QUEUE.lock();
    if data["type"] == "cancelled" {
        targets.retain(|t| !unsent(&mut q, &data["id"], &t.token));
        if targets.is_empty() {
            return;
        }
    }
    q.push_back(Job {
        targets,
        data,
        deadline,
    });
    QUEUED.notify_one();
}

/// Starts the thread that sends the queued messages (`init` does).
fn start() {
    static WORKER: Once = Once::new();
    WORKER.call_once(|| {
        std::thread::spawn(|| {
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .http_status_as_error(false)
                .timeout_global(Some(Duration::from_secs(15)))
                .build()
                .into();
            loop {
                let job = {
                    let mut q = QUEUE.lock();
                    QUEUED.wait_while(&mut q, |q| q.is_empty());
                    q.pop_front()
                };
                if let Some(job) = job {
                    deliver(&agent, job);
                }
            }
        });
    });
}

/// Takes `token` out of the `incoming` pushes for call `id` still in the queue: whether the
/// first was one of them (a loud one comes after it), so that the device hasn't heard of the call.
fn unsent(q: &mut VecDeque<Job>, id: &Value, token: &str) -> bool {
    let mut first = false;
    for job in q
        .iter_mut()
        .filter(|j| j.data["type"] == "incoming" && j.data["id"] == *id)
    {
        let n = job.targets.len();
        job.targets.retain(|t| t.token != token);
        first |= job.targets.len() < n && job.data["loud"].is_null();
    }
    q.retain(|j| !j.targets.is_empty());
    first
}

fn deliver(agent: &ureq::Agent, job: Job) {
    let Bearer {
        token: access,
        project,
    } = match access_token(agent) {
        Ok(t) => t,
        Err(e) => {
            log::info!("FCM: {e}");
            return;
        }
    };
    let url = format!(
        "{}/v1/projects/{project}/messages:send",
        ENDPOINTS.read().fcm.trim_end_matches('/')
    );
    for Target {
        user,
        token,
        server,
        ..
    } in job.targets
    {
        let mut android = json!({"priority": "high"});
        if let Some(deadline) = job.deadline {
            let Some(ttl) = ttl_left(deadline) else {
                continue;
            };
            android["ttl"] = json!(format!("{ttl}s"));
        }
        let mut data = job.data.clone();
        data["server"] = json!(server);
        let body = json!({"message": {"token": token, "data": data, "android": android}});
        let res = agent
            .post(&url)
            .header("Authorization", &format!("Bearer {access}"))
            .header("Content-Type", "application/json")
            .send(body.to_string());
        let mut res = match res {
            Ok(r) => r,
            Err(e) => {
                log::info!("FCM: {e}");
                continue;
            }
        };
        if res.status().is_success() {
            continue;
        }
        let text = res.body_mut().read_to_string().unwrap_or_default();
        let v: Value = serde_json::from_str(&text).unwrap_or_default();
        if let Some(why) = dead_token(&v) {
            log::info!("FCM: dropping a device's token ({why})");
            super::drop_push_token(&user, &token);
        } else {
            // Not the reply's text: it can quote the message, and so the caller's name.
            let why = v["error"]["status"].as_str().unwrap_or_default();
            log::info!("FCM: {} {why}", res.status());
            if res.status() == 401 {
                let _ = with_key(|k| k.access = None);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use std::time::{Duration, Instant};

    #[test]
    fn what_is_left_of_a_queued_push() {
        let now = Instant::now();
        let ttl = |ms| super::ttl_left(now + Duration::from_millis(ms));
        assert_eq!(ttl(45_000), Some(45), "sent at once: all of it");
        assert_eq!(ttl(30_500), Some(31), "rounded up");
        assert_eq!(ttl(200), Some(1));
        assert_eq!(super::ttl_left(now), None, "over: not sent");
    }

    #[test]
    fn dead_tokens() {
        let reply = |status: &str, code: &str| {
            let details = json!([{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": code}]);
            json!({"error": {"code": 403, "status": status, "details": details}})
        };
        assert_eq!(
            super::dead_token(&reply("NOT_FOUND", "UNREGISTERED")).as_deref(),
            Some("UNREGISTERED")
        );
        assert_eq!(
            super::dead_token(&reply("PERMISSION_DENIED", "SENDER_ID_MISMATCH")).as_deref(),
            Some("SENDER_ID_MISMATCH")
        );
        assert_eq!(
            super::dead_token(&reply("UNAVAILABLE", "UNAVAILABLE")),
            None,
            "try again later"
        );
        assert_eq!(
            super::dead_token(&reply("INVALID_ARGUMENT", "INVALID_ARGUMENT")),
            None
        );
        assert_eq!(super::dead_token(&json!({"error": {"code": 500}})), None);
    }
}
