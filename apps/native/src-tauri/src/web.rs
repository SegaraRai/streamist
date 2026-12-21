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

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use axum::{
    Router,
    body::{Body, Bytes},
    extract::{Path, Request, State},
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
    routing::any,
};
use fetchlet::{HostServices, OriginRouter};
use fetchlet_http::{Server, Webview, WebviewScheme, router_transport};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::{
    auth::{
        AuthError,
        accounts::{Accounts, Scope},
        sign_out,
    },
    offline::Offline,
};

/// Pages load from `http://streamist.localhost` on Windows (WebView2) and Android.
pub const SCHEME: WebviewScheme = WebviewScheme::new("streamist");

/// The origin that names the API forwarder for server-side JavaScript. It resolves nowhere on the
/// network; the fetch policy routes it to the forwarder in-process and admits no other origin.
const HOST_API_ORIGIN: &str = "https://streamist.internal";

/// The largest response the window receives whole, such as a large library snapshot.
const RESPONSE_BODY_BYTES: usize = 64 * 1024 * 1024;

/// The largest request body forwarded to the API.
const REQUEST_BODY_BYTES: usize = 16 * 1024 * 1024;

static WEBVIEW: OnceLock<Webview> = OnceLock::new();

/// Marks an answer the host gave because the server could not be reached. `createApiTransport`
/// and the page renderer look for it.
const OFFLINE_HEADER: HeaderName = HeaderName::from_static("x-streamist-offline");

/// How long reads are answered as offline once a server could not be reached. A page makes
/// several at once, and each would otherwise wait for its own connection to fail.
const UNREACHABLE_FOR: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct Host {
    accounts: Accounts,
    offline: Offline,
    /// When the server of an account last could not be reached.
    unreachable: Arc<Mutex<HashMap<String, Instant>>>,
}

impl Host {
    fn new(accounts: Accounts, offline: Offline) -> Self {
        Self {
            accounts,
            offline,
            unreachable: Arc::default(),
        }
    }

    fn is_unreachable(&self, account: &str) -> bool {
        self.unreachable
            .lock()
            .expect("no holder panics")
            .get(account)
            .is_some_and(|since| since.elapsed() < UNREACHABLE_FOR)
    }

    fn found(&self, account: &str, reachable: bool) {
        let mut unreachable = self.unreachable.lock().expect("no holder panics");
        if reachable {
            unreachable.remove(account);
        } else {
            unreachable.insert(account.to_owned(), Instant::now());
        }
    }
}

/// The API forwarder, shared by the window and by server rendering.
/// Every page and API path names its account and profile; nothing answers for a current account.
fn api_router(host: Host) -> Router {
    Router::new()
        .route("/", any(open_last_account))
        .route("/a/{account}/p/{profile}/api/{*path}", any(forward_api))
        .with_state(host)
}

async fn open_last_account(State(host): State<Host>) -> Redirect {
    Redirect::temporary(&host.accounts.start_path())
}

async fn forward_api(
    State(host): State<Host>,
    Path((account, profile, path)): Path<(String, String, String)>,
    request: Request,
) -> Response {
    let scope: Scope = match host.accounts.scope(&account, &profile) {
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
        return match sign_out(&host.accounts, &host.offline, &account).await {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(error) => api_error(StatusCode::INTERNAL_SERVER_ERROR, &error.to_string()),
        };
    }

    if parts.method == http::Method::GET && host.is_unreachable(&account) {
        let message = "the server could not be reached a moment ago";
        return offline_answer(host.offline, account, profile, &path_and_query, message).await;
    }
    let answer = scope
        .api_response(
            &parts.method,
            &path_and_query,
            &parts.headers,
            body.to_vec(),
        )
        .await;
    host.found(&account, !matches!(answer, Err(AuthError::Network(_))));
    match answer {
        Ok((status, headers, body)) => {
            let body = if status.is_success() && parts.method == http::Method::GET {
                let (body, kept) = keep_library(
                    host.offline.clone(),
                    account.clone(),
                    profile.clone(),
                    path_and_query,
                    &headers,
                    body,
                )
                .await;
                if !kept {
                    // The page has the rest of the library and only asks for changes.
                    tauri::async_runtime::spawn(read_library(
                        host.offline,
                        scope,
                        account,
                        profile,
                    ));
                }
                body
            } else {
                body
            };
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
        Err(error) => {
            offline_answer(
                host.offline,
                account,
                profile,
                &path_and_query,
                &error.to_string(),
            )
            .await
        }
    }
}

/// Answers without the server: with the library as it was last kept, or with an error.
async fn offline_answer(
    offline: Offline,
    account: String,
    profile: String,
    path_and_query: &str,
    message: &str,
) -> Response {
    let saved = if matches!(path_and_query, LIBRARY_PATH | AGGREGATE_PATH) {
        saved_library(offline, account, profile, false).await
    } else if path_and_query.starts_with(PAGE_LIBRARY_PREFIX) {
        saved_library(offline, account, profile, true).await
    } else {
        None
    };
    let mut response = saved.unwrap_or_else(|| api_error(StatusCode::BAD_GATEWAY, message));
    response
        .headers_mut()
        .insert(OFFLINE_HEADER, HeaderValue::from_static("1"));
    response
}

const SESSION_HEADER: &str = "x-streamist-session";
const PROFILE_HEADER: &str = "x-streamist-profile-id";
/// The whole library, and as much of it as one page shows.
const LIBRARY_PATH: &str = "/api/bootstrap";
const AGGREGATE_PATH: &str = "/api/bootstrap?format=aggregate";
const PAGE_LIBRARY_PREFIX: &str = "/api/bootstrap?";
const SYNC_PREFIX: &str = "/api/library/sync?after=";

/// Reads the whole library once more, to keep it.
async fn read_library(offline: Offline, scope: Scope, account: String, profile: String) {
    let answer = scope
        .api_response(
            &http::Method::GET,
            AGGREGATE_PATH,
            &http::HeaderMap::new(),
            Vec::new(),
        )
        .await;
    if let Ok((status, headers, body)) = answer
        && status.is_success()
    {
        keep_library(
            offline,
            account,
            profile,
            AGGREGATE_PATH.to_owned(),
            &headers,
            body,
        )
        .await;
    }
}

/// Keeps the library an answer brings, for a start without a connection. Returns the answer, and
/// false if it has changes to a library that is not the one kept.
async fn keep_library(
    offline: Offline,
    account: String,
    profile: String,
    path_and_query: String,
    headers: &http::HeaderMap,
    body: Vec<u8>,
) -> (Vec<u8>, bool) {
    let header = |name| {
        headers
            .get(name)
            .and_then(|value: &HeaderValue| value.to_str().ok())
            .map(str::to_owned)
    };
    let session = header(SESSION_HEADER);
    let profile_id = header(PROFILE_HEADER);
    let after = path_and_query
        .strip_prefix(SYNC_PREFIX)
        .and_then(|after| after.parse::<i64>().ok());
    let aggregate = session.is_none()
        && (path_and_query == AGGREGATE_PATH
            || path_and_query.starts_with("/api/bootstrap?format=aggregate&view="));
    let bootstrap =
        session.filter(|_| matches!(path_and_query.as_str(), LIBRARY_PATH | AGGREGATE_PATH));
    if !aggregate && bootstrap.is_none() && after.is_none() {
        return (body, true);
    }
    // Finished before the page sees the answer, so that its next one finds this one applied.
    let body = Bytes::from(body);
    let answer = body.clone();
    let kept = tauri::async_runtime::spawn_blocking(move || {
        let database = &offline.database;
        if aggregate {
            return database
                .save_aggregate(&account, &profile, &answer)
                .map(|()| true);
        }
        match (bootstrap, after) {
            (Some(session), _) => database
                .save_bootstrap(&account, &profile, &session, profile_id.as_deref(), &answer)
                .map(|()| true),
            (None, Some(after)) => database.save_changes(&account, &profile, after, &answer),
            (None, None) => Ok(true),
        }
    })
    .await;
    let kept = match kept {
        Ok(Ok(kept)) => kept,
        Ok(Err(error)) => {
            eprintln!("could not keep the library for offline use: {error}");
            true
        }
        Err(_) => true,
    };
    (body.into(), kept)
}

async fn saved_library(
    offline: Offline,
    account: String,
    profile: String,
    rendering: bool,
) -> Option<Response> {
    let saved = tauri::async_runtime::spawn_blocking(move || {
        offline
            .database
            .saved_bootstrap(&account, &profile, rendering)
    })
    .await
    .ok()?
    .inspect_err(|error| eprintln!("could not read the library kept for offline use: {error}"))
    .ok()??;
    // Session and profiles are stored separately from the library entities. Offline playback state
    // always comes from the device's own IndexedDB cache, never from a stale live session.
    let aggregate = saved.session.starts_with('{');
    let body = if aggregate {
        let fields = saved.session.strip_suffix('}')?;
        let library = saved.body.strip_prefix(r#"{"ok":true,"data":"#)?;
        format!(r#"{{"ok":true,"data":{fields},"playback":null,"library":{library}}}"#)
    } else {
        saved.body
    };
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    if !aggregate {
        headers.insert(SESSION_HEADER, saved.session.parse().ok()?);
    }
    if let Some(profile_id) = saved.profile_id {
        headers.insert(PROFILE_HEADER, profile_id.parse().ok()?);
    }
    Some(response)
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
pub async fn start(accounts: Accounts, offline: Offline) -> Result<Webview, String> {
    let forwarder = api_router(Host::new(accounts, offline));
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
pub enum Navigation {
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
pub fn navigation(url: &url::Url) -> Navigation {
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

/// The WebSocket source of the server whose account the page at `path` names, as
/// `wss://host[:port]`.
fn socket_source(accounts: &Accounts, path: &str) -> Option<String> {
    let account = path.strip_prefix("/a/")?.split('/').next()?;
    let origin = accounts.origin(account).ok()?.ascii_serialization();
    Some(format!("wss://{}", origin.strip_prefix("https://")?))
}

/// Lets a page open the playback connection to its own account's server, which no build can name:
/// the WebSocket is the one request a page makes to the server without the forwarder.
fn allow_socket(response: &mut http::Response<Vec<u8>>, source: &str) {
    let Some(policy) = response
        .headers()
        .get(header::CONTENT_SECURITY_POLICY)
        .and_then(|value| value.to_str().ok())
    else {
        return;
    };
    let policy = policy
        .split(';')
        .map(str::trim)
        .map(|directive| {
            if directive.starts_with("connect-src ") {
                format!("{directive} {source}")
            } else {
                directive.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("; ");
    if let Ok(policy) = HeaderValue::from_str(&policy) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, policy);
    }
}

/// The `streamist` URI scheme protocol.
pub fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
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
    let source = context
        .app_handle()
        .try_state::<Accounts>()
        .and_then(|accounts| socket_source(&accounts, request.uri().path()));
    #[cfg(target_os = "android")]
    let navigates = accepts_html(&request);
    tauri::async_runtime::spawn(async move {
        let mut response = webview.respond(request).await;
        #[cfg(target_os = "android")]
        if navigates {
            follow_redirect_in_page(&mut response);
        }
        if let Some(source) = source {
            allow_socket(&mut response, &source);
        }
        responder.respond(response);
    });
}

/// Whether a request is for a page rather than data.
#[cfg(target_os = "android")]
fn accepts_html(request: &http::Request<Vec<u8>>) -> bool {
    request
        .headers()
        .get(header::ACCEPT)
        .and_then(|accept| accept.to_str().ok())
        .is_some_and(|accept| accept.contains("text/html"))
}

/// Android's WebView takes no redirect from an intercepted response, and wry drops one, so the
/// WebView would fetch the page from the network instead. A page that moves to the target replaces
/// the redirect.
#[cfg(target_os = "android")]
fn follow_redirect_in_page(response: &mut http::Response<Vec<u8>>) {
    if !response.status().is_redirection() {
        return;
    }
    let Some(location) = response
        .headers()
        .get(header::LOCATION)
        .and_then(|location| location.to_str().ok())
    else {
        return;
    };
    let location = location
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let body = format!(
        "<!doctype html><meta http-equiv=\"refresh\" content=\"0;url={location}\">"
    );
    let mut page = http::Response::new(body.into_bytes());
    page.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    page.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    for cookie in response.headers().get_all(header::SET_COOKIE) {
        page.headers_mut().append(header::SET_COOKIE, cookie.clone());
    }
    *response = page;
}

/// Shuts the application down when the app exits.
pub fn shutdown() {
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
    fn answers_for_a_server_that_cannot_be_reached() {
        tauri::async_runtime::block_on(async {
            let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            let account = crate::auth::accounts::account_id("https://streamist.example", "u");
            let registry = serde_json::json!({ "accounts": [{
                "id": account, "origin": "https://streamist.example", "userId": "u",
                "displayName": "U", "username": "u",
            }], "lastOpened": account });
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join("accounts.json"), registry.to_string()).unwrap();
            let accounts =
                Accounts::open(crate::profile::NativeProfile::test(), directory.clone()).unwrap();
            let offline = Offline::open(&directory, accounts.clone(), |_, _, _| {}).unwrap();
            let host = Host::new(accounts, offline);
            host.found(&account, false);
            let get = async |path: &str| {
                forward_api(
                    State(host.clone()),
                    Path((account.clone(), "owner".into(), path.into())),
                    Request::new(Body::empty()),
                )
                .await
            };

            // Nothing is kept yet, so there is only the error.
            let response = get("bootstrap").await;
            assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
            assert!(response.headers().contains_key(OFFLINE_HEADER));

            let mut headers = http::HeaderMap::new();
            headers.insert(SESSION_HEADER, HeaderValue::from_static("session"));
            let library = r#"{"ok":true,"data":{"revision":3,"entities":[]}}"#;
            keep_library(
                host.offline.clone(),
                account.clone(),
                "owner".into(),
                "/api/bootstrap".into(),
                &headers,
                library.into(),
            )
            .await;
            let response = get("bootstrap").await;
            assert_eq!(response.status(), StatusCode::OK);
            assert!(response.headers().contains_key(OFFLINE_HEADER));
            assert_eq!(response.headers()[SESSION_HEADER], "session");
            let body = axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap();
            assert_eq!(body, library);

            let aggregate = serde_json::json!({"ok":true,"data":{
                "session":{"revision":3}, "profiles":{"activeProfileId":"owner","profiles":[]},
                "playback":null,"library":{"revision":3,"entities":[]}
            }});
            keep_library(
                host.offline.clone(),
                account.clone(),
                "owner".into(),
                AGGREGATE_PATH.into(),
                &http::HeaderMap::new(),
                serde_json::to_vec(&aggregate).unwrap(),
            )
            .await;
            let response =
                saved_library(host.offline.clone(), account.clone(), "owner".into(), true)
                    .await
                    .unwrap();
            assert!(!response.headers().contains_key(SESSION_HEADER));
            let body = axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                aggregate
            );

            let response = get("library/jobs").await;
            assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
            assert!(response.headers().contains_key(OFFLINE_HEADER));

            drop(host);
            let _ = std::fs::remove_dir_all(directory);
        });
    }

    #[test]
    fn lets_a_page_connect_only_to_the_server_of_its_account() {
        let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        let account = crate::auth::accounts::account_id("https://streamist.example:8443", "u");
        let registry = serde_json::json!({ "accounts": [{
            "id": account, "origin": "https://streamist.example:8443", "userId": "u",
            "displayName": "U", "username": "u",
        }], "lastOpened": account });
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(directory.join("accounts.json"), registry.to_string()).unwrap();
        let accounts =
            Accounts::open(crate::profile::NativeProfile::test(), directory.clone()).unwrap();

        let source = socket_source(&accounts, &format!("/a/{account}/p/owner/albums")).unwrap();
        assert_eq!(source, "wss://streamist.example:8443");
        assert_eq!(socket_source(&accounts, "/login"), None);
        let unknown = format!("/a/{}/p/owner/", "0".repeat(64));
        assert_eq!(socket_source(&accounts, &unknown), None);

        let mut page = http::Response::builder()
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'self'; connect-src 'self' ipc:; img-src 'self'",
            )
            .body(Vec::new())
            .unwrap();
        allow_socket(&mut page, &source);
        assert_eq!(
            page.headers()[header::CONTENT_SECURITY_POLICY],
            "default-src 'self'; connect-src 'self' ipc: wss://streamist.example:8443; img-src 'self'"
        );

        // API answers are sandboxed and stay so.
        let mut answer = http::Response::builder()
            .header(
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'",
            )
            .body(Vec::new())
            .unwrap();
        allow_socket(&mut answer, &source);
        assert_eq!(
            answer.headers()[header::CONTENT_SECURITY_POLICY],
            "sandbox; default-src 'none'"
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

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
                            // Imports hash their files with WebAssembly, which is not script.
                            || source == "'wasm-unsafe-eval'"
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
