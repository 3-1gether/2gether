//! twogether: 2gether's server. Galène (the galene crate), plus one-to-one calls (src/calls/,
//! docs/calls-api.md) and the web UI built into the binary (web/: the calls app and the back
//! office).

mod calls;

use axum::Router;
use axum::extract::Request;
use axum::http::{HeaderValue, header};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use galene::web;
use rust_embed::RustEmbed;

#[derive(RustEmbed)]
#[folder = "web/"]
struct Assets;

fn app() -> galene::App {
    galene::App {
        name: "twogether",
        asset: Assets::get,
        routes,
        // 2gether has no start page: the site is the calls app.
        home: Some("/calls/"),
        codecs,
        init: |s| {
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
        .route("/invite/{username}", get(calls::invite))
}

/// The calls app.
async fn calls_page(req: Request) -> Response {
    page("calls.html", req).await
}

/// The back office.
async fn admin_page(req: Request) -> Response {
    page("admin/index.html", req).await
}

/// An app page: Galène's CSP, and no other site may frame it or keep a handle on its window
/// (to post messages to it or change its address: the calls page acts on its fragment).
async fn page(asset: &str, req: Request) -> Response {
    if let Some(r) = web::canonical_redirect(req.headers(), req.uri().path()) {
        return r;
    }
    let mut res = web::serve_asset(asset, req).await;
    let h = res.headers_mut();
    web::csp(h, "");
    h.append(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("frame-ancestors 'none'"),
    );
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
}
