//! Connection statistics served at /galene-api/v0/.stats (stats/stats.go).

use std::time::Duration;

use serde_json::{Value, json};

use crate::group;
use crate::media::{DownConn, UpConn};

/// Jitter in milliseconds from RTP timestamp units.
fn jitter_ms(jitter: u32, clock_rate: u32) -> f64 {
    if clock_rate == 0 { 0.0 } else { f64::from(jitter) * 1000.0 / f64::from(clock_rate) }
}

pub fn up(c: &UpConn) -> Value {
    let tracks: Vec<Value> = c
        .tracks()
        .iter()
        .map(|t| {
            // What the server last reported to the publisher (its receiver reports).
            let (loss, jitter) = c.reports.lock().unwrap().get(&t.ssrc).copied().unwrap_or_default();
            let mut v = json!({
                "bitrate": t.rate.estimate() * 8,
                "maxBitrate": t.max_up_bitrate(),
                "loss": f64::from(loss) / 256.0,
                "codec": t.codec.mime_type,
            });
            let j = jitter_ms(jitter, t.codec.clock_rate);
            if j > 0.0 {
                v["jitter"] = j.into();
            }
            v
        })
        .collect();
    json!({ "id": c.id, "tracks": tracks })
}

pub fn down(c: &DownConn) -> Value {
    let tracks: Vec<Value> = c
        .tracks
        .iter()
        .map(|t| {
            let (loss, jitter) = *t.stats.loss.lock().unwrap();
            let mut v = json!({
                "bitrate": t.stats.rate.estimate() * 8,
                "maxBitrate": t.stats.get_max_bitrate().0,
                "loss": f64::from(loss) / 256.0,
                "codec": t.remote.codec.mime_type,
            });
            let j = jitter_ms(jitter, t.remote.codec.clock_rate);
            if j > 0.0 {
                v["jitter"] = j.into();
            }
            v
        })
        .collect();
    json!({ "id": c.id, "tracks": tracks })
}

/// stats.GetGroups: every group, sorted by name, with its clients' connections.
pub async fn groups() -> Value {
    let mut names = group::get_names();
    names.sort();
    let mut out = vec![];
    for g in names.iter().filter_map(|n| group::get(n)) {
        let mut clients = vec![];
        for c in g.get_clients(None) {
            let Some(rx) = c.stats() else { continue };
            if let Ok(Ok(v)) = tokio::time::timeout(Duration::from_secs(2), rx).await {
                clients.push(v);
            }
        }
        clients.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        let mut v = json!({ "name": g.name });
        if !clients.is_empty() {
            v["clients"] = clients.into();
        }
        out.push(v);
    }
    Value::Array(out)
}
