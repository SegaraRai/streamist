use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use reqwest::{Client, ClientBuilder};
#[cfg(any(target_os = "windows", target_os = "android", test))]
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, OnceCell};

use super::{AuthError, NativeProfile, accounts::Account, dpop::DeviceKey};

#[derive(Clone, Deserialize, Serialize)]
#[cfg(any(target_os = "windows", target_os = "android", test))]
pub(super) struct PendingAuthorization {
    pub(super) state: String,
    pub(super) verifier: String,
    pub(super) origin: String,
    pub(super) redirect_uri: String,
}

pub(super) struct AuthState {
    pub(super) access_token: Option<String>,
    pub(super) access_token_expires_at: Option<Instant>,
    #[cfg(any(target_os = "windows", target_os = "android"))]
    pub(super) pending: Option<PendingAuthorization>,
}

#[derive(Clone)]
pub struct AuthManager {
    pub(crate) account: Arc<std::sync::OnceLock<Account>>,
    pub(super) profile: NativeProfile,
    pub(super) client: Client,
    pub(super) state: Arc<Mutex<AuthState>>,
    pub(super) refresh_lock: Arc<Mutex<()>>,
    pub(super) dpop: Arc<OnceCell<Arc<DeviceKey>>>,
    #[cfg(target_os = "android")]
    pub(super) callback_lock: Arc<Mutex<()>>,
}

/// Creates the HTTP client builder for server requests, using the system proxy on Windows.
pub(crate) fn server_client() -> Result<ClientBuilder, reqwest::Error> {
    let client = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30));
    #[cfg(target_os = "android")]
    let client = crate::tls::with_mozilla_roots(client)?;
    #[cfg(target_os = "windows")]
    let client = crate::proxy::with_https_proxy(client);
    Ok(client)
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
            crate::android_context::credential_store()
                .map_err(|error| AuthError::Credential(error.to_string()))?,
        );
        Ok(Self {
            account: Arc::default(),
            profile,
            client: server_client()
                .and_then(ClientBuilder::build)
                .map_err(|error| AuthError::Network(error.to_string()))?,
            state: Arc::new(Mutex::new(AuthState {
                access_token: None,
                access_token_expires_at: None,
                #[cfg(any(target_os = "windows", target_os = "android"))]
                pending: None,
            })),
            refresh_lock: Arc::new(Mutex::new(())),
            dpop: Arc::new(OnceCell::new()),
            #[cfg(target_os = "android")]
            callback_lock: Arc::new(Mutex::new(())),
        })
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

    /// Invalidates the cached access token if it still matches `token`, forcing the next request to
    /// refresh it.
    pub(super) async fn discard_access_token(&self, token: &str) {
        let mut state = self.state.lock().await;
        if state.access_token.as_deref() == Some(token) {
            state.access_token = None;
        }
    }

    /// Sends a best-effort token revocation request to the server; local sign-out proceeds even if
    /// the server is unreachable.
    pub(super) async fn revoke_refresh_token(&self, token: &str) {
        let _ = self
            .client
            .post(self.profile.endpoint("oauth/revoke"))
            .form(&[
                ("client_id", self.profile.client_id()),
                ("token", token),
                ("token_type_hint", "refresh_token"),
            ])
            .send()
            .await;
    }

    pub(crate) async fn logout(&self) -> Result<(), AuthError> {
        let _refresh = self.refresh_lock.lock().await;
        if let Some(token) = self.stored_refresh_token()? {
            self.revoke_refresh_token(&token).await;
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
}

#[cfg(test)]
impl AuthManager {
    pub(super) fn test() -> Self {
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
            dpop: Arc::new(OnceCell::new()),
            #[cfg(target_os = "android")]
            callback_lock: Arc::new(Mutex::new(())),
        }
    }
}
