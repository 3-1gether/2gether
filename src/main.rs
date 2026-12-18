//! twogether: 2gether's server. Galène (the galene crate), plus one-to-one calls (src/calls/,
//! docs/calls-api.md) and the web UI built into the binary (web/: the calls app and the back
//! office).

mod calls;

use axum::Router;
use axum::extract::Request;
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
        .route("/invite/{username}", get(calls::invite))
}

/// The one-to-one calls app.
async fn calls_page(req: Request) -> Response {
    if let Some(r) = web::canonical_redirect(req.headers(), req.uri().path()) {
        return r;
    }
    let mut res = web::serve_asset("calls.html", req).await;
    web::csp(res.headers_mut(), "");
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
