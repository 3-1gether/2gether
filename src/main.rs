//! twogether: 2gether's server. Galène (the galene crate), plus one-to-one calls (src/calls/,
//! docs/calls-api.md) and the web UI built into the binary (web/: the calls app and the back
//! office).

mod calls;

use std::time::Duration;

use axum::Router;
use axum::extract::{RawQuery, Request};
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use galene::web;
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "web/"]
struct Assets;

/// The commit this server was built from (build.rs). The apps keep a page open for days: it has the
/// commit it came with from `/version.js`, gets the server's from `GET me`, and starts again when
/// they differ.
const COMMIT: &str = env!("TWOGETHER_COMMIT");

/// The version and the commit, for the log and the back office.
const VERSION: &str = concat!(
    env!("CARGO_PKG_VERSION"),
    " (",
    env!("TWOGETHER_COMMIT"),
    ")"
);

fn app() -> galene::App {
    galene::App {
        name: "twogether",
        asset: Assets::get,
        routes,
        // 2gether has no start page: the site is the calls app.
        home: Some("/calls/"),
        codecs,
        // Only a call's room: the accounts group holds passwords to try, and nothing to join.
        joinable: calls::is_call_group,
        init: |s| {
            log::info!("2gether {VERSION}");
            calls::init(&s.data_dir, &s.groups_dir);
            calls::first_run(&s.data_dir);
        },
    }
}

fn routes() -> Router {
    Router::new()
        .nest("/calls-api/v1", calls::router())
        .route("/calls", get(|| async { Redirect::permanent("/calls/") }))
        .route("/calls/", get(calls_page))
        .route("/admin/", get(admin_page))
        .route("/version.js", get(version))
        .route(
            "/calls.html",
            get(|q: RawQuery| async { to_page("/calls/", q) }),
        )
        .route(
            "/admin/index.html",
            get(|q: RawQuery| async { to_page("/admin/", q) }),
        )
        .route("/invite/{username}", get(calls::invite))
}

/// The calls app.
async fn calls_page(req: Request) -> Response {
    page("calls.html", req).await
}

/// The commit ([`COMMIT`]), for the page that loads it.
async fn version() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/javascript"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        format!("window.COMMIT = '{COMMIT}';\n"),
    )
}

/// The back office.
async fn admin_page(req: Request) -> Response {
    page("admin/index.html", req).await
}

/// A page's file name leads to its route: as a static file it would go without page()'s headers.
fn to_page(page: &str, RawQuery(q): RawQuery) -> Redirect {
    Redirect::permanent(&q.map_or(page.to_owned(), |q| format!("{page}?{q}")))
}

/// An app page: its own CSP (no eval, sockets only to this server), and no other site may frame it
/// or keep a handle on its window (to post messages to it or change its address: the calls page
/// acts on its fragment).
async fn page(asset: &str, req: Request) -> Response {
    if let Some(r) = web::canonical_redirect(req.headers(), req.uri().path()) {
        return r;
    }
    // Spelled out, both schemes (a proxy may do the TLS): not every web view takes 'self' for sockets.
    let ws = web::request_base_url(req.headers())
        .filter(|b| {
            !b.host.is_empty()
                && b.host
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-:[]".contains(&c))
        })
        .map(|b| format!(" ws://{0} wss://{0}", b.host))
        .unwrap_or_default();
    let policy = format!(
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; \
         connect-src 'self'{ws}; base-uri 'none'; form-action 'self'; object-src 'none'; \
         frame-ancestors 'none'"
    );
    let mut res = web::serve_asset(asset, req).await;
    let h = res.headers_mut();
    web::csp(h, ""); // for its other headers: the policy is replaced
    if let Ok(v) = HeaderValue::from_str(&policy) {
        h.insert(header::CONTENT_SECURITY_POLICY, v);
    }
    h.insert(
        "cross-origin-opener-policy",
        HeaderValue::from_static("same-origin"),
    );
    res.into_response()
}

/// Calls (docs/calls-api.md): better video codecs and audio redundancy (for lossy links). The web
/// app offers them best first; the answer keeps the offer's order.
fn codecs(group: &str) -> Vec<String> {
    if calls::is_call_group(group) {
        ["av1", "vp9", "vp8", "red", "opus"]
            .map(String::from)
            .to_vec()
    } else {
        vec![]
    }
}

fn main() {
    galene::main(app());
    // Stopped (SIGINT or SIGTERM): what the last requests changed goes to disk before the end,
    // within Docker's 10 s before it kills.
    if !calls::flush(Duration::from_secs(5)) {
        log::warn!("Calls: the last changes may not all be on disk");
    }
}
