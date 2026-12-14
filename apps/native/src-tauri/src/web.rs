//! The SvelteKit application, rendered in this process by fetchlet and shown in the window over
//! the `streamist` URI scheme. No TCP port is opened.
//!
//! ```text
//! window ── streamist URI scheme ─┬─ /        redirect to the last opened account
//!                                 ├─ /a/{account}/p/{profile}/api/*
//!                                 │           API forwarder for that account and profile
//!                                 ├─ assets   embedded asset archive
//!                                 └─ the rest SvelteKit (fetchlet / QuickJS)
//!                                               └─ fetch("https://streamist.internal/a/…/api/…")
//!                                                    → the same API forwarder, in-process
//! ```

use std::sync::OnceLock;

use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
    routing::any,
};
use fetchlet::{HostServices, OriginRouter};
use fetchlet_http::{Server, Webview, WebviewScheme, router_transport};
use tauri::{Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::auth::{
    AuthError,
    accounts::{Accounts, Scope},
};

/// Pages load from `http://streamist.localhost` on Windows (WebView2) and Android.
pub(crate) const SCHEME: WebviewScheme = WebviewScheme::new("streamist");

/// The origin that names the API forwarder for server-side JavaScript. It resolves nowhere on the
/// network; the fetch policy routes it to the forwarder in-process and admits no other origin.
const HOST_API_ORIGIN: &str = "https://streamist.internal";

/// The largest response the window receives whole, such as a large library snapshot.
const RESPONSE_BODY_BYTES: usize = 64 * 1024 * 1024;

/// The largest request body forwarded to the API.
const REQUEST_BODY_BYTES: usize = 16 * 1024 * 1024;

static WEBVIEW: OnceLock<Webview> = OnceLock::new();

/// The API forwarder, shared by the window and by server rendering.
/// Every page and API path names its account and profile; nothing answers for a current account.
fn api_router(accounts: Accounts) -> Router {
    Router::new()
        .route("/", any(open_last_account))
        .route("/a/{account}/p/{profile}/api/{*path}", any(forward_api))
        .with_state(accounts)
}

async fn open_last_account(State(accounts): State<Accounts>) -> Redirect {
    Redirect::temporary(&accounts.start_path())
}

async fn forward_api(
    State(accounts): State<Accounts>,
    Path((account, profile, path)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    let scope: Scope = match accounts.scope(&account, &profile) {
        Ok(scope) => scope,
        Err(AuthError::InvalidResponse(message)) => {
            return api_error(StatusCode::BAD_REQUEST, &message);
        }
        Err(_) => return api_error(StatusCode::UNAUTHORIZED, "Authentication required"),
    };
    let (parts, body) = request.into_parts();
    let path_and_query = match parts.uri.query() {
        Some(query) => format!("/api/{path}?{query}"),
        None => format!("/api/{path}"),
    };
    let body: Bytes = match axum::body::to_bytes(body, REQUEST_BODY_BYTES).await {
        Ok(body) => body,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };

    // Signing out also forgets the credentials that only this process holds.
    if parts.method == http::Method::POST && path == "auth/logout" {
        return match accounts.logout(&account).await {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(error) => api_error(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        };
    }

    match scope
        .api_response(
            &parts.method,
            &path_and_query,
            &parts.headers,
            body.to_vec(),
        )
        .await
    {
        Ok((status, headers, body)) => {
            let mut response = Response::new(Body::from(body));
            *response.status_mut() = status;
            *response.headers_mut() = headers;
            let headers = response.headers_mut();
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            // API responses share the pages' origin; none may render as a document there,
            // whatever the instance sends.
            headers.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            headers.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("sandbox; default-src 'none'"),
            );
            response
        }
        // Without a usable credential the page sees the API's own unauthenticated answer.
        Err(AuthError::Credential(_) | AuthError::Cancelled) => {
            api_error(StatusCode::UNAUTHORIZED, "Authentication required")
        }
        Err(AuthError::InvalidResponse(message)) => api_error(StatusCode::BAD_REQUEST, &message),
        Err(error) => api_error(StatusCode::BAD_GATEWAY, &error.to_string()),
    }
}

fn api_error(status: StatusCode, message: &str) -> Response {
    let body = serde_json::json!({ "error": { "message": message, "status": status.as_u16() } });
    let mut response = Response::new(Body::from(body.to_string()));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    response
}

/// The embedded SvelteKit build (`vp run --filter @streamist/web build:native`).
fn server() -> Server {
    let server = Server::from_artifact(
        fetchlet_http::include_artifact!(env!("STREAMIST_WEB_ARTIFACT"))
            .expect("the embedded web artifact must be valid"),
    );
    // With the `dev` feature, each new build in the directory replaces the embedded one.
    server.dev_directory(env!("STREAMIST_WEB_ARTIFACT"))
}

/// Starts the application. Requests that arrive before it is ready are refused.
pub(crate) async fn start(auth: Accounts) -> Result<Webview, String> {
    let forwarder = api_router(auth);
    let routes = forwarder.clone();
    let webview = server()
        .host_services(move || {
            let api = OriginRouter::new()
                .internal(HOST_API_ORIGIN, router_transport(forwarder.clone()))?
                .into_service();
            Ok(HostServices::new()
                .outbound(api)
                // SvelteKit reports server errors with console.error.
                .console(|level, message| eprintln!("[web {level:?}] {message}")))
        })
        .routes(move |_| routes.clone())
        .webview(SCHEME, RESPONSE_BODY_BYTES)
        .await
        .map_err(|error| format!("the web application could not start: {error}"))?;
    let _ = WEBVIEW.set(webview.clone());
    Ok(webview)
}

/// Where a navigation of the window may go.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Navigation {
    /// A page of the app itself.
    Allow,
    /// A web page, which opens in the system browser instead of the window.
    OpenExternally,
    /// Anything else, which goes nowhere.
    Deny,
}

/// Decides a navigation of the window. Only the app's own pages load in it: another origin
/// would run in the window that holds the app's IPC, so web links open in the system browser.
/// Scheme and host are compared directly, since a custom scheme has an opaque origin.
pub(crate) fn navigation(url: &url::Url) -> Navigation {
    let start = url::Url::parse(&SCHEME.start_url()).expect("the start URL is valid");
    if url.scheme() == start.scheme()
        && url.host_str() == start.host_str()
        && url.port_or_known_default() == start.port_or_known_default()
        && url.username().is_empty()
        && url.password().is_none()
    {
        return Navigation::Allow;
    }
    if matches!(url.scheme(), "https" | "http") && url.host_str().is_some() {
        return Navigation::OpenExternally;
    }
    Navigation::Deny
}

/// The `streamist` URI scheme protocol.
pub(crate) fn handle<R: Runtime>(
    _context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let Some(webview) = WEBVIEW.get().cloned() else {
        responder.respond(
            http::Response::builder()
                .status(http::StatusCode::SERVICE_UNAVAILABLE)
                .body(Vec::new())
                .expect("static response must be valid"),
        );
        return;
    };
    tauri::async_runtime::spawn(async move {
        responder.respond(webview.respond(request).await);
    });
}

/// Shuts the application down when the app exits.
pub(crate) fn shutdown() {
    if let Some(webview) = WEBVIEW.get().cloned()
        && let Err(error) = tauri::async_runtime::block_on(webview.shutdown())
    {
        eprintln!("the web application did not shut down cleanly: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header_of(response: &http::Response<Vec<u8>>, name: &str) -> Option<String> {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    }

    #[test]
    fn keeps_the_window_on_the_app_pages() {
        let page = |path: &str| {
            url::Url::parse(&format!(
                "{}{}",
                SCHEME.start_url().trim_end_matches('/'),
                path
            ))
            .unwrap()
        };
        assert_eq!(navigation(&page("/a/x/p/owner/albums")), Navigation::Allow);
        let parse = |url: &str| url::Url::parse(url).unwrap();
        assert_eq!(
            navigation(&parse("https://github.com/SegaraRai/streamist")),
            Navigation::OpenExternally
        );
        assert_eq!(
            navigation(&parse(
                "http://streamist-media.localhost/a/x/p/owner/media/image/1"
            )),
            Navigation::OpenExternally
        );
        assert_eq!(
            navigation(&parse(
                "streamist-media://localhost/a/x/p/owner/media/image/1"
            )),
            Navigation::Deny
        );
        assert_eq!(
            navigation(&parse("file:///C:/Windows/win.ini")),
            Navigation::Deny
        );
        assert_eq!(navigation(&parse("javascript:alert(1)")), Navigation::Deny);
        assert_eq!(navigation(&parse("data:text/html,x")), Navigation::Deny);
    }

    /// Every page, error pages included, carries the CSP of the native build: scripts only from
    /// the app itself and hashed inline code (with `'unsafe-hashes'` for Svelte's event replay
    /// handler), and no framing or plugins.
    #[test]
    fn pages_carry_the_native_content_security_policy() {
        tauri::async_runtime::block_on(async {
            let webview = server()
                .host_services(|| Ok(HostServices::new()))
                .webview(SCHEME, RESPONSE_BODY_BYTES)
                .await
                .expect("the web application starts");
            for path in ["/login", "/a/test/p/owner/no-such-page"] {
                let request = http::Request::builder()
                    .uri(format!(
                        "{}{}",
                        SCHEME.start_url().trim_end_matches('/'),
                        path
                    ))
                    .body(Vec::new())
                    .unwrap();
                let response = webview.respond(request).await;
                assert_eq!(
                    header_of(&response, "content-type").as_deref(),
                    Some("text/html")
                );
                let csp = header_of(&response, "content-security-policy")
                    .unwrap_or_else(|| panic!("{path} has no CSP"));
                let directives: Vec<&str> = csp.split(';').map(str::trim).collect();
                let script = directives
                    .iter()
                    .find(|directive| directive.starts_with("script-src "))
                    .unwrap_or_else(|| panic!("{path} has no script-src"));
                assert!(script.starts_with("script-src 'self'"), "{path}: {script}");
                assert!(
                    script
                        .split_whitespace()
                        .skip(2)
                        .all(|source| source == "'unsafe-hashes'"
                            || source.starts_with("'sha256-")),
                    "{path}: {script}"
                );
                for required in [
                    "object-src 'none'",
                    "base-uri 'none'",
                    "frame-ancestors 'none'",
                    "frame-src 'none'",
                ] {
                    assert!(directives.contains(&required), "{path} lacks {required}");
                }
            }
            webview.shutdown().await.unwrap();
        });
    }
}
