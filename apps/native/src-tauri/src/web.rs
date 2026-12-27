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
use tauri::{Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::{
    auth::{
        AuthError,
        accounts::{Accounts, Scope},
        sign_out,
    },
    media_store::MediaStore,
    offline::{Kept, Offline},
    playback,
};

/// Pages load from `http://streamist.localhost` on Windows (WebView2) and Android.
pub const SCHEME: WebviewScheme = WebviewScheme::new("streamist");

/// Synthetic origin for the in-process API forwarder used by server-side JS. Does not resolve on
/// the network; fetchlet's `OriginRouter` routes it in-process and denies all other origins.
pub const HOST_API_ORIGIN: &str = "https://streamist.internal";

/// Maximum buffered HTTP response body size delivered to the webview (e.g. large library snapshots).
const RESPONSE_BODY_BYTES: usize = 64 * 1024 * 1024;

/// Maximum HTTP request body size forwarded to the API.
const REQUEST_BODY_BYTES: usize = 16 * 1024 * 1024;

static WEBVIEW: OnceLock<Webview> = OnceLock::new();

/// Response header marking an offline fallback response synthesized by the host (checked by
/// `createApiTransport` and the SSR renderer).
const OFFLINE_HEADER: HeaderName = HeaderName::from_static("x-streamist-offline");

/// Request header passing the UTF-8 percent-encoded OS device name to SSR (`platform/native/server.ts`).
const DEVICE_NAME_HEADER: HeaderName = HeaderName::from_static("x-streamist-device-name");

/// Request header informing SSR that the page renders a custom title bar (`platform/native/server.ts`).
#[cfg(target_os = "windows")]
const TITLE_BAR_HEADER: HeaderName = HeaderName::from_static("x-streamist-title-bar");

/// Cooldown window during which GET requests serve offline fallbacks immediately after a network
/// failure, avoiding repeated connection timeouts across concurrent page requests.
const UNREACHABLE_FOR: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct Host {
    accounts: Accounts,
    offline: Offline,
    media: MediaStore,
    /// Timestamp of the most recent network failure per account.
    unreachable: Arc<Mutex<HashMap<String, Instant>>>,
}

impl Host {
    fn new(accounts: Accounts, offline: Offline, media: MediaStore) -> Self {
        Self {
            accounts,
            offline,
            media,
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

/// Builds the in-process API forwarder router shared by the webview and SSR.
/// Every route carries its own account and profile scope; there is no global active account.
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

    // Intercept logout so local host credentials, offline data, and cached media are cleared too.
    if parts.method == http::Method::POST && path == "auth/logout" {
        return match sign_out(&host.accounts, &host.offline, &host.media, &account).await {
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
                    // Cached library revision fell behind the page's sync delta; refresh full snapshot.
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
        // Return 401 when no valid local credential exists, matching the server's unauthenticated response.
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

/// Synthesizes an offline response from the cached library when available, or returns HTTP 502.
async fn offline_answer(
    offline: Offline,
    account: String,
    profile: String,
    path_and_query: &str,
    message: &str,
) -> Response {
    let saved = if path_and_query == LIBRARY_PATH {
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

const PROFILE_HEADER: &str = "x-streamist-profile-id";
/// Full and partial library bootstrap API paths.
const LIBRARY_PATH: &str = "/api/bootstrap";
const PAGE_LIBRARY_PREFIX: &str = "/api/bootstrap?";
const SYNC_PREFIX: &str = "/api/library/sync?after=";

/// Fetches a full `/api/bootstrap` snapshot in the background to resync the offline cache.
async fn read_library(offline: Offline, scope: Scope, account: String, profile: String) {
    let answer = scope
        .api_response(
            &http::Method::GET,
            LIBRARY_PATH,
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
            LIBRARY_PATH.to_owned(),
            &headers,
            body,
        )
        .await;
    }
}

/// Updates the offline library cache from a bootstrap or sync response. Returns the original body
/// and `false` if a sync delta did not match the cached revision (signaling a full refetch).
async fn keep_library(
    offline: Offline,
    account: String,
    profile: String,
    path_and_query: String,
    _headers: &http::HeaderMap,
    body: Vec<u8>,
) -> (Vec<u8>, bool) {
    let after = path_and_query
        .strip_prefix(SYNC_PREFIX)
        .and_then(|after| after.parse::<i64>().ok());
    let aggregate =
        path_and_query == LIBRARY_PATH || path_and_query.starts_with(PAGE_LIBRARY_PREFIX);
    if !aggregate && after.is_none() {
        return (body, true);
    }
    // Wait for the DB write before returning the response so subsequent sync requests see the new revision.
    let body = Bytes::from(body);
    let answer = body.clone();
    let kept = tauri::async_runtime::spawn_blocking(move || {
        let database = &offline.database;
        let kept = if aggregate {
            database.save_aggregate(&account, &profile, &answer)
        } else {
            match after {
                Some(after) => database.save_changes(&account, &profile, after, &answer),
                None => Ok(Kept::Unchanged),
            }
        };
        if matches!(kept, Ok(Kept::Changed)) {
            playback::library_changed(&account, &profile);
        }
        kept
    })
    .await;
    let kept = match kept {
        Ok(Ok(kept)) => kept != Kept::Missed,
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
    if !saved.session.starts_with('{') {
        return None;
    }
    let fields = saved.session.strip_suffix('}')?;
    let library = saved.body.strip_prefix(r#"{"ok":true,"data":"#)?;
    let body = format!(r#"{{"ok":true,"data":{fields},"playback":null,"library":{library}}}"#);
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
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

/// Constructs the in-process API router for all signed-in accounts, shared with embedded JS runtimes.
pub fn api(accounts: Accounts, offline: Offline, media: MediaStore) -> Router {
    api_router(Host::new(accounts, offline, media))
}

/// Starts the embedded SvelteKit webview server; requests arriving before startup finishes return 503.
pub async fn start(forwarder: Router) -> Result<Webview, String> {
    let routes = forwarder.clone();
    let webview = server()
        .host_services(move || {
            let api = OriginRouter::new()
                .internal(HOST_API_ORIGIN, router_transport(forwarder.clone()))?
                .into_service();
            Ok(HostServices::new()
                .outbound(api)
                // SvelteKit reports server errors with console.error.
                .console(|message| {
                    eprintln!("[web {:?}] {}", message.level(), message.text());
                }))
        })
        .routes(move |_| routes.clone())
        .webview(SCHEME, RESPONSE_BODY_BYTES)
        .await
        .map_err(|error| format!("the web application could not start: {error}"))?;
    let _ = WEBVIEW.set(webview.clone());
    Ok(webview)
}

/// Routing decision for a webview navigation request.
#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    /// Internal app page; allow navigation in the webview.
    Allow,
    /// External HTTP/HTTPS URL; open in the system browser instead of the webview.
    OpenExternally,
    /// Disallowed scheme or URL; block navigation.
    Deny,
}

/// Classifies a webview navigation target. Only the app's own scheme/host may load in the
/// IPC-privileged webview; external HTTP(S) links open in the system browser. Scheme and host are
/// compared directly because custom URI schemes have opaque origins.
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

/// The `streamist` URI scheme protocol.
pub fn handle<R: Runtime>(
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
    #[cfg(target_os = "android")]
    let navigates = accepts_html(&request);
    let mut request = with_device_name(request, crate::device_name::get());
    crate::device_languages::ask_for(request.headers_mut());
    #[cfg(target_os = "windows")]
    request
        .headers_mut()
        .insert(TITLE_BAR_HEADER, HeaderValue::from_static("1"));
    tauri::async_runtime::spawn(async move {
        #[cfg_attr(not(target_os = "android"), allow(unused_mut))]
        let mut response = webview.respond(request).await;
        #[cfg(target_os = "android")]
        if navigates {
            follow_redirect_in_page(&mut response);
        }
        responder.respond(response);
    });
}

fn with_device_name(
    mut request: http::Request<Vec<u8>>,
    name: Option<String>,
) -> http::Request<Vec<u8>> {
    let encoded = name.and_then(|name| {
        // `form_urlencoded` encodes spaces as `+`, which `decodeURIComponent` does not decode.
        let name: String = url::form_urlencoded::byte_serialize(name.as_bytes()).collect();
        HeaderValue::from_str(&name.replace('+', "%20")).ok()
    });
    let headers = request.headers_mut();
    match encoded {
        Some(name) => headers.insert(DEVICE_NAME_HEADER, name),
        None => headers.remove(DEVICE_NAME_HEADER),
    };
    request
}

/// Returns `true` if the request `Accept` header expects HTML (document navigation vs. data fetch).
#[cfg(target_os = "android")]
fn accepts_html(request: &http::Request<Vec<u8>>) -> bool {
    request
        .headers()
        .get(header::ACCEPT)
        .and_then(|accept| accept.to_str().ok())
        .is_some_and(|accept| accept.contains("text/html"))
}

/// Replaces HTTP redirect responses with a `<meta http-equiv="refresh">` HTML page on Android,
/// because Android WebView ignores redirects from intercepted responses (and wry drops them,
/// causing WebView to fall back to the network).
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
    let body = format!("<!doctype html><meta http-equiv=\"refresh\" content=\"0;url={location}\">");
    let mut page = http::Response::new(body.into_bytes());
    page.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    page.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    for cookie in response.headers().get_all(header::SET_COOKIE) {
        page.headers_mut()
            .append(header::SET_COOKIE, cookie.clone());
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
    use crate::media_store;

    fn header_of(response: &http::Response<Vec<u8>>, name: &str) -> Option<String> {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    }

    #[test]
    fn tells_the_pages_the_name_of_the_device() {
        let told = |name: Option<&str>| {
            let request = http::Request::builder()
                .header(DEVICE_NAME_HEADER, "from the page")
                .body(Vec::new())
                .unwrap();
            with_device_name(request, name.map(str::to_owned))
                .headers()
                .get(DEVICE_NAME_HEADER)
                .map(|value| value.to_str().unwrap().to_owned())
        };
        assert_eq!(
            told(Some("居間 PC+1")).as_deref(),
            Some("%E5%B1%85%E9%96%93%20PC%2B1")
        );
        assert_eq!(told(None), None);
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
            let media =
                media_store::start(directory.join("media"), accounts.clone(), offline.clone())
                    .unwrap();
            let host = Host::new(accounts, offline, media);
            host.found(&account, false);
            let get = async |path: &str| {
                forward_api(
                    State(host.clone()),
                    Path((account.clone(), "owner".into(), path.into())),
                    Request::new(Body::empty()),
                )
                .await
            };

            // Before any library is cached, offline fallback returns HTTP 502.
            let response = get("bootstrap").await;
            assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
            assert!(response.headers().contains_key(OFFLINE_HEADER));

            let aggregate = serde_json::json!({"ok":true,"data":{
                "session":{"revision":3}, "profiles":{"activeProfileId":"owner","profiles":[]},
                "playback":null,"library":{"revision":3,"entities":[]}
            }});
            keep_library(
                host.offline.clone(),
                account.clone(),
                "owner".into(),
                LIBRARY_PATH.into(),
                &http::HeaderMap::new(),
                serde_json::to_vec(&aggregate).unwrap(),
            )
            .await;
            let response = get("bootstrap").await;
            assert_eq!(response.status(), StatusCode::OK);
            assert!(response.headers().contains_key(OFFLINE_HEADER));
            let body = axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                aggregate
            );
            let response =
                saved_library(host.offline.clone(), account.clone(), "owner".into(), true)
                    .await
                    .unwrap();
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
    #[cfg_attr(
        streamist_web_stub,
        ignore = "serves the web build, which the stub replaces"
    )]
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
                            // Audio imports hash files using WebAssembly, which requires `wasm-unsafe-eval`.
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
