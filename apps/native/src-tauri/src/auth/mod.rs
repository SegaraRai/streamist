use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
#[cfg(target_os = "windows")]
use std::{
    io::{Read, Write},
    net::TcpListener,
};

use keyring_core::Entry;
#[cfg(any(target_os = "windows", target_os = "android", test))]
use oauth2::{AuthUrl, ClientId, CsrfToken, PkceCodeChallenge, RedirectUrl, basic::BasicClient};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
#[cfg(target_os = "android")]
use tauri::{Emitter, Manager};
#[cfg(any(target_os = "windows", target_os = "android"))]
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;
use url::Url;

use crate::{offline::Offline, profile::NativeProfile};

pub mod accounts;

use accounts::{Account, Accounts, account_id};

const KEYRING_USER: &str = "oauth-refresh-token";

/// Request headers a page may send to the API. Credentials, cookies, and hop-by-hop headers are
/// never forwarded: the host authenticates every request itself.
const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "accept-language",
    "content-type",
    "if-match",
    "if-none-match",
];

/// The response body is returned decoded and whole.
const DROPPED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "content-encoding",
    "content-length",
    "keep-alive",
    "set-cookie",
    "transfer-encoding",
];

#[cfg(target_os = "android")]
const KEYRING_PENDING_USER: &str = "oauth-pending-authorization";

/// A rate-limited media request is tried again at most this many times.
const MAX_RATE_LIMIT_RETRIES: u32 = 2;

/// How long a 429 response asks to wait, when it is a minute or less; a longer wait is the
/// daily ceiling, which a retry cannot outlast.
fn rate_limit_wait(response: &reqwest::Response) -> Option<Duration> {
    if response.status() != StatusCode::TOO_MANY_REQUESTS {
        return None;
    }
    let seconds = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()?;
    (seconds <= 60).then(|| Duration::from_secs(seconds.max(1)))
}

fn network_error(error: impl std::error::Error) -> AuthError {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    AuthError::Network(message)
}

#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    #[error("native authentication is only supported on Windows and Android")]
    Unsupported,
    #[error("secure credential storage is unavailable: {0}")]
    Credential(String),
    #[error("authentication request failed: {0}")]
    Network(String),
    #[error("authentication response was invalid: {0}")]
    InvalidResponse(String),
    #[error("authentication was cancelled")]
    Cancelled,
}

impl Serialize for AuthError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[cfg(any(target_os = "windows", target_os = "android", test))]
struct PendingAuthorization {
    state: String,
    verifier: String,
    origin: String,
    redirect_uri: String,
}

struct AuthState {
    access_token: Option<String>,
    access_token_expires_at: Option<Instant>,
    #[cfg(any(target_os = "windows", target_os = "android"))]
    pending: Option<PendingAuthorization>,
}

#[derive(Clone)]
pub struct AuthManager {
    pub(crate) account: Arc<std::sync::OnceLock<Account>>,
    profile: NativeProfile,
    client: Client,
    state: Arc<Mutex<AuthState>>,
    refresh_lock: Arc<Mutex<()>>,
    #[cfg(target_os = "android")]
    callback_lock: Arc<Mutex<()>>,
}

impl AuthManager {
    pub(crate) fn new(profile: NativeProfile) -> Result<Self, AuthError> {
        #[cfg(target_os = "windows")]
        keyring_core::set_default_store(
            windows_native_keyring_store::Store::new()
                .map_err(|error| AuthError::Credential(error.to_string()))?,
        );
        #[cfg(target_os = "android")]
        keyring_core::set_default_store(
            android_native_keyring_store::Store::new()
                .map_err(|error| AuthError::Credential(error.to_string()))?,
        );
        let client = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30));
        #[cfg(target_os = "android")]
        // Android's platform verifier rejects some valid stapled OCSP responses. This client only
        // talks to Streamist's public HTTPS origin, so use rustls with the maintained Mozilla roots.
        let client = client.tls_certs_only(
            webpki_root_certs::TLS_SERVER_ROOT_CERTS
                .iter()
                .map(|certificate| {
                    reqwest::Certificate::from_der(certificate.as_ref())
                        .map_err(|error| AuthError::Credential(error.to_string()))
                })
                .collect::<Result<Vec<_>, _>>()?,
        );
        Ok(Self {
            account: Arc::default(),
            profile,
            client: client
                .build()
                .map_err(|error| AuthError::Network(error.to_string()))?,
            state: Arc::new(Mutex::new(AuthState {
                access_token: None,
                access_token_expires_at: None,
                #[cfg(any(target_os = "windows", target_os = "android"))]
                pending: None,
            })),
            refresh_lock: Arc::new(Mutex::new(())),
            #[cfg(target_os = "android")]
            callback_lock: Arc::new(Mutex::new(())),
        })
    }

    fn credential(&self) -> Result<Entry, AuthError> {
        Entry::new(
            self.profile.credential_service(),
            &format!(
                "{KEYRING_USER}-{}",
                self.account.get().ok_or(AuthError::Cancelled)?.id
            ),
        )
        .map_err(|error| AuthError::Credential(error.to_string()))
    }

    fn stored_refresh_token(&self) -> Result<Option<String>, AuthError> {
        if self.account.get().is_none() {
            return Ok(None);
        }
        match self.credential()?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    fn save_refresh_token(&self, token: &str) -> Result<(), AuthError> {
        self.credential()?
            .set_password(token)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    fn delete_refresh_token(&self) -> Result<(), AuthError> {
        if self.account.get().is_none() {
            return Ok(());
        }
        match self.credential()?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    #[cfg(target_os = "android")]
    fn pending_credential(&self) -> Result<Entry, AuthError> {
        Entry::new(self.profile.credential_service(), KEYRING_PENDING_USER)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    #[cfg(target_os = "android")]
    fn stored_pending_authorization(&self) -> Result<Option<PendingAuthorization>, AuthError> {
        match self.pending_credential()?.get_password() {
            Ok(value) => serde_json::from_str(&value)
                .map(Some)
                .map_err(|error| AuthError::Credential(error.to_string())),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    #[cfg(target_os = "android")]
    fn save_pending_authorization(&self, pending: &PendingAuthorization) -> Result<(), AuthError> {
        let value = serde_json::to_string(pending)
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        self.pending_credential()?
            .set_password(&value)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    #[cfg(target_os = "android")]
    fn delete_pending_authorization(&self) -> Result<(), AuthError> {
        match self.pending_credential()?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    async fn exchange(&self, form: &[(&str, &str)]) -> Result<TokenResponse, AuthError> {
        let response = self
            .client
            .post(self.profile.endpoint("oauth/token"))
            .form(form)
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|error| AuthError::Network(error.to_string()))?;
        if !status.is_success() {
            let oauth = serde_json::from_str::<OAuthError>(&body).ok();
            if status == StatusCode::BAD_REQUEST
                && oauth.as_ref().and_then(|v| v.error.as_deref()) == Some("invalid_grant")
            {
                return Err(AuthError::Cancelled);
            }
            if status.is_server_error() {
                // The server is down, or what stands in front of it answers in its place.
                return Err(AuthError::Network(format!(
                    "the server answered with status {status}"
                )));
            }
            let message = oauth
                .and_then(|value| value.error_description)
                .unwrap_or(body);
            return Err(AuthError::InvalidResponse(message));
        }
        serde_json::from_str(&body).map_err(|error| AuthError::InvalidResponse(error.to_string()))
    }

    async fn accept_token_response(&self, response: TokenResponse) -> Result<(), AuthError> {
        self.save_refresh_token(&response.refresh_token)?;
        let mut state = self.state.lock().await;
        state.access_token = Some(response.access_token);
        state.access_token_expires_at =
            Some(Instant::now() + Duration::from_secs(response.expires_in.saturating_sub(30)));
        #[cfg(any(target_os = "windows", target_os = "android"))]
        {
            state.pending = None;
        }
        Ok(())
    }

    #[cfg(any(target_os = "windows", target_os = "android"))]
    async fn exchange_code(
        &self,
        code: &str,
        pending: &PendingAuthorization,
    ) -> Result<(), AuthError> {
        let response = self
            .exchange(&[
                ("grant_type", "authorization_code"),
                ("client_id", self.profile.client_id()),
                ("code", code),
                ("code_verifier", &pending.verifier),
                ("redirect_uri", &pending.redirect_uri),
            ])
            .await?;
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Identity {
            id: String,
            display_name: String,
            username: String,
        }
        #[derive(Deserialize)]
        struct Data {
            user: Identity,
        }
        #[derive(Deserialize)]
        struct Session {
            data: Data,
        }
        let user = self
            .client
            .get(self.profile.endpoint("api/session"))
            .bearer_auth(&response.access_token)
            .send()
            .await
            .map_err(network_error)?
            .error_for_status()
            .map_err(network_error)?
            .json::<Session>()
            .await
            .map_err(network_error)?
            .data
            .user;
        let origin = self.profile.origin().ascii_serialization();
        self.account
            .set(Account {
                id: account_id(&origin, &user.id),
                origin,
                user_id: user.id,
                display_name: user.display_name,
                username: user.username,
                profile_id: None,
            })
            .map_err(|_| AuthError::Cancelled)?;
        self.accept_token_response(response).await
    }

    async fn refresh(&self) -> Result<String, AuthError> {
        let refresh_token = self.stored_refresh_token()?.ok_or(AuthError::Cancelled)?;
        let response = self
            .exchange(&[
                ("grant_type", "refresh_token"),
                ("client_id", self.profile.client_id()),
                ("refresh_token", &refresh_token),
            ])
            .await;
        match response {
            Ok(response) => {
                let access_token = response.access_token.clone();
                self.accept_token_response(response).await?;
                Ok(access_token)
            }
            Err(error) => {
                if matches!(error, AuthError::Cancelled) {
                    self.delete_refresh_token()?;
                }
                let mut state = self.state.lock().await;
                state.access_token = None;
                state.access_token_expires_at = None;
                Err(error)
            }
        }
    }

    pub(crate) async fn access_token(&self) -> Result<String, AuthError> {
        {
            let state = self.state.lock().await;
            if state
                .access_token_expires_at
                .is_some_and(|expires_at| expires_at > Instant::now())
                && let Some(token) = &state.access_token
            {
                return Ok(token.clone());
            }
        }
        let _refresh = self.refresh_lock.lock().await;
        {
            let state = self.state.lock().await;
            if state
                .access_token_expires_at
                .is_some_and(|expires_at| expires_at > Instant::now())
                && let Some(token) = &state.access_token
            {
                return Ok(token.clone());
            }
        }
        self.refresh().await
    }

    pub(crate) async fn media_response(
        &self,
        source: &str,
        range: Option<&str>,
        profile: Option<&str>,
    ) -> Result<reqwest::Response, AuthError> {
        let url =
            Url::parse(source).map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
        if url.scheme() != "https"
            || url.origin() != self.profile.origin()
            || !url.path().starts_with("/media/")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(AuthError::InvalidResponse(
                "native media URL is not a Streamist media URL".into(),
            ));
        }
        let mut attempt = 0;
        loop {
            let token = self.access_token().await?;
            let mut request = self
                .client
                .get(url.clone())
                .bearer_auth(token)
                .header("sec-streamist-native", "1")
                .header("accept-encoding", "identity")
                // A media response may legitimately stay open for the duration of a track.
                .timeout(Duration::from_secs(24 * 60 * 60));
            if let Some(profile_id) = profile {
                request = request.header("x-streamist-profile", profile_id);
            }
            if let Some(range) = range {
                request = request.header("range", range);
            }
            let response = request.send().await.map_err(network_error)?;
            match rate_limit_wait(&response) {
                Some(wait) if attempt < MAX_RATE_LIMIT_RETRIES => {
                    attempt += 1;
                    tokio::time::sleep(wait).await;
                }
                _ => return Ok(response),
            }
        }
    }

    /// Forwards a same-origin `/api/*` request from the page or from server rendering to the
    /// Streamist API with the access token, which never enters JavaScript.
    pub(crate) async fn api_response(
        &self,
        method: &reqwest::Method,
        path_and_query: &str,
        headers: &reqwest::header::HeaderMap,
        body: Vec<u8>,
        profile: Option<&str>,
    ) -> Result<(StatusCode, reqwest::header::HeaderMap, Vec<u8>), AuthError> {
        if !path_and_query.starts_with("/api/") || path_and_query.contains("..") {
            return Err(AuthError::InvalidResponse("Invalid API path".into()));
        }
        let token = self.access_token().await?;
        let url = self
            .profile
            .endpoint(path_and_query.trim_start_matches('/'));
        let mut outbound = self
            .client
            .request(method.clone(), url)
            .bearer_auth(token)
            .header("sec-streamist-native", "1")
            // Responses reach the page whole, so they are never compressed in transit here.
            .header("accept-encoding", "identity");
        for (name, value) in headers {
            if !FORWARDED_REQUEST_HEADERS.contains(&name.as_str()) {
                continue;
            }
            outbound = outbound.header(name, value);
        }
        // The page's URL names the profile; a header from the page never overrides it.
        if let Some(profile_id) = profile {
            outbound = outbound.header("x-streamist-profile", profile_id);
        }
        if !body.is_empty() {
            outbound = outbound.body(body);
        }
        let response = outbound.send().await.map_err(network_error)?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            let _ = self.delete_refresh_token();
        }
        let mut headers = response.headers().clone();
        for name in DROPPED_RESPONSE_HEADERS {
            headers.remove(*name);
        }
        let body = response.bytes().await.map_err(network_error)?.to_vec();
        Ok((status, headers, body))
    }

    pub(crate) async fn logout(&self) -> Result<(), AuthError> {
        let _refresh = self.refresh_lock.lock().await;
        if let Some(token) = self.stored_refresh_token()? {
            let _ = self
                .client
                .post(self.profile.endpoint("oauth/revoke"))
                .form(&[
                    ("client_id", self.profile.client_id()),
                    ("token", token.as_str()),
                    ("token_type_hint", "refresh_token"),
                ])
                .send()
                .await;
        }
        self.delete_refresh_token()?;
        #[cfg(target_os = "android")]
        self.delete_pending_authorization()?;
        let mut state = self.state.lock().await;
        state.access_token = None;
        state.access_token_expires_at = None;
        #[cfg(any(target_os = "windows", target_os = "android"))]
        {
            state.pending = None;
        }
        drop(state);
        Ok(())
    }

    pub(crate) fn valid_media(&self, source: &str) -> bool {
        Url::parse(source).is_ok_and(|u| {
            u.origin() == self.profile.origin()
                && u.path().starts_with("/media/")
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
        })
    }

    pub(crate) fn media_source_for_path(&self, path: &str) -> Url {
        self.profile.endpoint(path.trim_start_matches('/'))
    }

    #[cfg(target_os = "windows")]
    pub(crate) async fn media_size(
        &self,
        source: &str,
        profile: Option<&str>,
    ) -> Result<u64, AuthError> {
        let response = self
            .media_response(source, Some("bytes=0-0"), profile)
            .await?;
        if !response.status().is_success() {
            return Err(AuthError::Network(format!(
                "media size request failed with status {}",
                response.status()
            )));
        }
        if let Some(total) = response
            .headers()
            .get("content-range")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit('/').next())
            .and_then(|value| value.parse::<u64>().ok())
        {
            return Ok(total);
        }
        response
            .content_length()
            .ok_or_else(|| AuthError::Network("media response did not include a size".into()))
    }

    #[cfg(target_os = "android")]
    async fn start_android(&self, app: &AppHandle) -> Result<(), AuthError> {
        let (pending, authorize_url) =
            self.create_authorization(self.profile.android_redirect_uri().as_str().to_owned())?;
        self.save_pending_authorization(&pending)?;
        self.state.lock().await.pending = Some(pending);
        app.opener()
            .open_url(authorize_url.as_str(), None::<&str>)
            .map_err(|error| AuthError::Network(error.to_string()))
    }

    #[cfg(any(target_os = "windows", target_os = "android"))]
    async fn handle_callback(&self, callback: &Url) -> Result<bool, AuthError> {
        #[cfg(target_os = "android")]
        let _callback = self.callback_lock.lock().await;
        let pending = self.state.lock().await.pending.clone();
        #[cfg(target_os = "android")]
        let pending = if pending.is_some() {
            pending
        } else {
            let stored = self.stored_pending_authorization()?;
            self.state.lock().await.pending = stored.clone();
            stored
        };
        let Some(pending) = pending else {
            return Ok(false);
        };
        if pending.origin != self.profile.origin().ascii_serialization()
            || callback.as_str().split('?').next() != pending.redirect_uri.split('?').next()
        {
            return Err(AuthError::InvalidResponse("Unexpected redirect URI".into()));
        }
        let parameters = callback.query_pairs().collect::<HashMap<_, _>>();
        if parameters.get("state").map(|value| value.as_ref()) != Some(pending.state.as_str()) {
            return Err(AuthError::InvalidResponse(
                "OAuth state did not match".into(),
            ));
        }
        if parameters.contains_key("error") {
            return Err(AuthError::Cancelled);
        }
        let code = parameters
            .get("code")
            .ok_or_else(|| AuthError::InvalidResponse("Authorization code is missing".into()))?;
        self.exchange_code(code, &pending).await?;
        #[cfg(target_os = "android")]
        self.delete_pending_authorization()?;
        Ok(true)
    }
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
}

#[derive(Deserialize)]
struct OAuthError {
    error: Option<String>,
    error_description: Option<String>,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
impl AuthManager {
    #[cfg(any(target_os = "windows", target_os = "android", test))]
    fn create_authorization(
        &self,
        redirect_uri: String,
    ) -> Result<(PendingAuthorization, Url), AuthError> {
        let auth_url = AuthUrl::new(self.profile.endpoint("oauth/authorize").into())
            .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
        let redirect = RedirectUrl::new(redirect_uri.clone())
            .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let client = BasicClient::new(ClientId::new(self.profile.client_id().into()))
            .set_auth_uri(auth_url)
            .set_redirect_uri(redirect);
        // Without a scope the instance grants every scope the app requires, so the app never names
        // one that an older or newer instance does not know.
        let (url, state) = client
            .authorize_url(CsrfToken::new_random)
            .set_pkce_challenge(challenge)
            .url();
        Ok((
            PendingAuthorization {
                state: state.secret().clone(),
                verifier: verifier.secret().clone(),
                origin: self.profile.origin().ascii_serialization(),
                redirect_uri,
            },
            url,
        ))
    }
}

#[tauri::command]
pub async fn native_auth_status(
    accounts: State<'_, Accounts>,
    account: String,
) -> Result<bool, AuthError> {
    let session = match accounts.session(&account) {
        Ok(session) => session,
        Err(AuthError::Cancelled) => return Ok(false),
        Err(error) => return Err(error),
    };
    Ok(session.stored_refresh_token()?.is_some()
        || session.state.lock().await.access_token.is_some())
}

/// Starts signing in to `server`. On Windows the flow completes here and the result is the path
/// that opens the account; on Android it completes through the application callback.
#[tauri::command]
pub async fn native_auth_login(
    app: AppHandle,
    server: String,
    accounts: State<'_, Accounts>,
) -> Result<Option<String>, AuthError> {
    #[cfg(target_os = "android")]
    {
        accounts.begin(server)?.start_android(&app).await?;
        return Ok(None);
    }

    #[cfg(target_os = "windows")]
    {
        let flow = accounts.begin(server)?;
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| AuthError::Network(error.to_string()))?;
        let port = listener
            .local_addr()
            .map_err(|error| AuthError::Network(error.to_string()))?
            .port();
        let (pending, authorize_url) =
            flow.create_authorization(format!("http://127.0.0.1:{port}/oauth/callback"))?;
        flow.state.lock().await.pending = Some(pending.clone());
        app.opener()
            .open_url(authorize_url.as_str(), None::<&str>)
            .map_err(|error| AuthError::Network(error.to_string()))?;
        let callback = tauri::async_runtime::spawn_blocking(move || receive_loopback(listener))
            .await
            .map_err(|error| AuthError::Network(error.to_string()))??;
        if !flow.handle_callback(&callback).await? {
            return Err(AuthError::Cancelled);
        }
        accounts.finish(&flow).map(Some)
    }

    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, server, accounts);
        Err(AuthError::Unsupported)
    }
}

#[cfg(target_os = "windows")]
fn receive_loopback(listener: TcpListener) -> Result<Url, AuthError> {
    let port = listener
        .local_addr()
        .map_err(|error| AuthError::Network(error.to_string()))?
        .port();
    listener
        .set_nonblocking(false)
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let (mut stream, _) = listener
        .accept()
        .map_err(|error| AuthError::Network(error.to_string()))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(300)))
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let mut request = [0_u8; 8192];
    let count = stream
        .read(&mut request)
        .map_err(|error| AuthError::Network(error.to_string()))?;
    let text = String::from_utf8_lossy(&request[..count]);
    let target = text
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .ok_or_else(|| AuthError::InvalidResponse("Loopback request was malformed".into()))?;
    let callback = Url::parse(&format!("http://127.0.0.1:{port}{target}"))
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
    let html = "<!doctype html><meta charset=utf-8><title>Streamist</title><p>Streamist is connected. You can close this window.</p>";
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    stream
        .write_all(response.as_bytes())
        .map_err(|error| AuthError::Network(error.to_string()))?;
    Ok(callback)
}

#[tauri::command]
pub async fn native_auth_logout(
    accounts: State<'_, Accounts>,
    offline: State<'_, Offline>,
    account: String,
) -> Result<(), AuthError> {
    sign_out(&accounts, &offline, &account).await
}

/// Signs `account` out and removes what the device keeps of it.
pub async fn sign_out(
    accounts: &Accounts,
    offline: &Offline,
    account: &str,
) -> Result<(), AuthError> {
    accounts.logout(account).await?;
    offline
        .forget(account)
        .map_err(|error| AuthError::Credential(error.to_string()))
}

/// Completes an Android sign-in whose callback arrived while the page was away, and returns the
/// path that opens the new account.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn native_auth_complete_redirect(
    app: AppHandle,
    accounts: State<'_, Accounts>,
) -> Result<Option<String>, AuthError> {
    use tauri_plugin_deep_link::DeepLinkExt;

    // Android can restore the WebView after the native handler has already exchanged the code.
    // The completion event is then legitimately missed; the handler leaves its result here.
    if let Some(path) = accounts.take_completed() {
        return Ok(Some(path));
    }
    let Some(flow) = accounts.login()? else {
        return Ok(None);
    };
    let expected_base = flow.profile.android_redirect_uri().as_str().to_owned();
    let Some(callbacks) = app
        .deep_link()
        .get_current()
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?
    else {
        return Ok(None);
    };
    for callback in callbacks {
        if callback.as_str().split('?').next() == Some(expected_base.as_str()) {
            return if flow.handle_callback(&callback).await? {
                accounts.finish(&flow).map(Some)
            } else {
                Ok(None)
            };
        }
    }
    Ok(None)
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn native_auth_complete_redirect() -> Result<Option<String>, AuthError> {
    Ok(None)
}

pub fn install_deep_link_handler(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_deep_link::DeepLinkExt;
        let handle = app.clone();
        app.deep_link().on_open_url(move |event| {
            for callback in event.urls() {
                let app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let accounts = app.state::<Accounts>();
                    let Ok(Some(flow)) = accounts.login() else {
                        return;
                    };
                    if callback.as_str().split('?').next()
                        != Some(flow.profile.android_redirect_uri().as_str())
                    {
                        return;
                    }
                    let result = match flow.handle_callback(&callback).await {
                        Ok(true) => accounts.finish(&flow).map(Some),
                        Ok(false) => Ok(None),
                        Err(error) => Err(error),
                    };
                    match result {
                        Ok(Some(path)) => {
                            // The page collects the path with native_auth_complete_redirect.
                            accounts.set_completed(path);
                            let _ = app.emit("native-auth://complete", Option::<String>::None);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            let _ = app.emit("native-auth://complete", Some(error.to_string()));
                        }
                    }
                });
            }
        });
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(status: u16, retry_after: Option<&str>) -> reqwest::Response {
        let mut builder = tauri::http::Response::builder().status(status);
        if let Some(value) = retry_after {
            builder = builder.header("retry-after", value);
        }
        reqwest::Response::from(builder.body(Vec::<u8>::new()).unwrap())
    }

    #[test]
    fn waits_for_short_rate_limits_only() {
        assert_eq!(
            rate_limit_wait(&response(429, Some("30"))),
            Some(Duration::from_secs(30))
        );
        assert_eq!(
            rate_limit_wait(&response(429, Some("0"))),
            Some(Duration::from_secs(1))
        );
        assert_eq!(rate_limit_wait(&response(429, Some("3600"))), None);
        assert_eq!(rate_limit_wait(&response(429, None)), None);
        assert_eq!(rate_limit_wait(&response(200, Some("30"))), None);
    }

    fn manager() -> AuthManager {
        AuthManager {
            account: Arc::default(),
            profile: NativeProfile::test(),
            client: Client::new(),
            state: Arc::new(Mutex::new(AuthState {
                access_token: None,
                access_token_expires_at: None,
                #[cfg(any(target_os = "windows", target_os = "android"))]
                pending: None,
            })),
            refresh_lock: Arc::new(Mutex::new(())),
            #[cfg(target_os = "android")]
            callback_lock: Arc::new(Mutex::new(())),
        }
    }

    #[test]
    fn authorization_uses_fixed_public_client_and_pkce_s256() {
        let manager = manager();
        let redirect = "http://127.0.0.1:49152/oauth/callback".to_string();
        let (pending, url) = manager.create_authorization(redirect.clone()).unwrap();
        let parameters = url.query_pairs().collect::<HashMap<_, _>>();

        assert_eq!(parameters.get("response_type").unwrap(), "code");
        assert_eq!(
            parameters.get("client_id").unwrap(),
            manager.profile.client_id()
        );
        assert_eq!(parameters.get("redirect_uri").unwrap(), &redirect);
        assert!(!parameters.contains_key("scope"));
        assert_eq!(parameters.get("state").unwrap(), &pending.state);
        assert_eq!(pending.redirect_uri, redirect);
        assert_eq!(parameters.get("code_challenge_method").unwrap(), "S256");
        assert_eq!(parameters.get("code_challenge").unwrap().len(), 43);
        assert!((43..=128).contains(&pending.verifier.len()));
    }

    #[test]
    fn each_authorization_has_independent_state_and_verifier() {
        let manager = manager();
        let first = manager
            .create_authorization("http://127.0.0.1:49152/oauth/callback".into())
            .unwrap()
            .0;
        let second = manager
            .create_authorization("http://127.0.0.1:49152/oauth/callback".into())
            .unwrap()
            .0;

        assert_ne!(first.state, second.state);
        assert_ne!(first.verifier, second.verifier);
    }
}
