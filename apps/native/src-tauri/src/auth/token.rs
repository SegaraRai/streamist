use std::{
    sync::Arc,
    time::{Duration, Instant},
};

#[cfg(any(target_os = "windows", target_os = "android", test))]
use oauth2::{AuthUrl, ClientId, CsrfToken, PkceCodeChallenge, RedirectUrl, basic::BasicClient};
use reqwest::StatusCode;
use serde::Deserialize;
#[cfg(any(target_os = "windows", target_os = "android", test))]
use url::Url;

#[cfg(any(target_os = "windows", target_os = "android"))]
use super::accounts::{Account, account_id};
#[cfg(any(target_os = "windows", target_os = "android", test))]
use super::manager::PendingAuthorization;
use super::{
    AuthError,
    dpop::{DeviceKey, DpopAlgorithm, blocking, supported_algorithms},
    manager::AuthManager,
    network_error,
};

#[derive(Deserialize)]
pub(super) struct TokenResponse {
    pub(super) access_token: String,
    pub(super) refresh_token: String,
    pub(super) expires_in: u64,
}

#[derive(Deserialize)]
struct OAuthError {
    error: Option<String>,
    error_description: Option<String>,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
#[derive(Deserialize)]
struct AuthorizationServerMetadata {
    dpop_signing_alg_values_supported: Option<Vec<String>>,
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
fn parse_dpop_metadata(status: StatusCode, body: &str) -> Result<Vec<DpopAlgorithm>, AuthError> {
    if status.is_server_error() {
        return Err(AuthError::Network(format!(
            "the server answered with status {status}"
        )));
    }
    if !status.is_success() {
        return Err(AuthError::InvalidResponse(format!(
            "OAuth metadata request failed with status {status}"
        )));
    }
    let metadata: AuthorizationServerMetadata = serde_json::from_str(body)
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
    let advertised = metadata.dpop_signing_alg_values_supported.ok_or_else(|| {
        AuthError::InvalidResponse(
            "Server metadata does not list supported DPoP signing algorithms".into(),
        )
    })?;
    let common = supported_algorithms(&advertised);
    if common.is_empty() {
        Err(AuthError::InvalidResponse(
            "Server does not support any compatible DPoP signing algorithm".into(),
        ))
    } else {
        Ok(common)
    }
}

impl AuthManager {
    #[cfg(any(target_os = "windows", target_os = "android"))]
    async fn discover_dpop_algorithms(&self) -> Result<Vec<DpopAlgorithm>, AuthError> {
        let response = self
            .client
            .get(
                self.profile
                    .endpoint(".well-known/oauth-authorization-server"),
            )
            .send()
            .await
            .map_err(network_error)?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|error| AuthError::Network(error.to_string()))?;
        parse_dpop_metadata(status, &body)
    }

    /// The account's DPoP key. A sign-in saved without one, or whose key the keystore lost, can
    /// never renew, so it is `Cancelled` and the app asks to sign in again.
    async fn dpop_key(&self) -> Result<Arc<DeviceKey>, AuthError> {
        self.dpop
            .get_or_try_init(|| async {
                let key_ref = self
                    .account
                    .get()
                    .and_then(|account| account.dpop_key.clone())
                    .ok_or(AuthError::Cancelled)?;
                blocking(move || DeviceKey::open_existing(&key_ref))
                    .await?
                    .map(Arc::new)
                    .ok_or(AuthError::Cancelled)
            })
            .await
            .cloned()
    }

    pub(super) async fn exchange_with_key(
        &self,
        form: &[(&str, &str)],
        key: &Arc<DeviceKey>,
    ) -> Result<TokenResponse, AuthError> {
        let endpoint = self.profile.endpoint("oauth/token");
        let proof = {
            let key = Arc::clone(key);
            let endpoint = endpoint.clone();
            blocking(move || key.prove("POST", &endpoint)).await?
        };
        let response = self
            .client
            .post(endpoint)
            .header("DPoP", proof)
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

    pub(super) async fn accept_token_response(
        &self,
        response: TokenResponse,
    ) -> Result<(), AuthError> {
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
    pub(super) async fn exchange_code(
        &self,
        code: &str,
        pending: &PendingAuthorization,
    ) -> Result<(), AuthError> {
        let allowed = self.discover_dpop_algorithms().await?;
        let service = self.profile.credential_service().to_owned();
        let key =
            Arc::new(blocking(move || DeviceKey::create_for_server(&service, &allowed)).await?);
        let key_ref = key.key_ref().clone();
        let result: Result<(), AuthError> = async {
            let response = self
                .exchange_with_key(
                    &[
                        ("grant_type", "authorization_code"),
                        ("client_id", self.profile.client_id()),
                        ("code", code),
                        ("code_verifier", &pending.verifier),
                        ("redirect_uri", &pending.redirect_uri),
                    ],
                    &key,
                )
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
                    dpop_key: Some(key_ref.clone()),
                })
                .map_err(|_| AuthError::Cancelled)?;
            self.accept_token_response(response).await
        }
        .await;
        if let Err(error) = result {
            // The flow may already name this key in its account, but a failed flow is never
            // recorded (`Accounts::finish` runs only on success) and a new sign-in starts a new one.
            drop(key);
            DeviceKey::delete(&key_ref);
            return Err(error);
        }
        let _ = self.dpop.set(key);
        Ok(())
    }

    pub(super) async fn refresh(&self) -> Result<String, AuthError> {
        let refresh_token = self.stored_refresh_token()?.ok_or(AuthError::Cancelled)?;
        let response = match self.dpop_key().await {
            Ok(key) => {
                self.exchange_with_key(
                    &[
                        ("grant_type", "refresh_token"),
                        ("client_id", self.profile.client_id()),
                        ("refresh_token", &refresh_token),
                    ],
                    &key,
                )
                .await
            }
            Err(AuthError::Cancelled) => {
                // The token can no longer be renewed here; end it on the server too, rather than
                // leave it until it expires unused.
                self.revoke_refresh_token(&refresh_token).await;
                Err(AuthError::Cancelled)
            }
            Err(error) => Err(error),
        };
        match response {
            Ok(response) => {
                let access_token = response.access_token.clone();
                self.accept_token_response(response).await?;
                Ok(access_token)
            }
            Err(error) => {
                if matches!(error, AuthError::Cancelled) {
                    self.delete_refresh_token()?;
                    // Without its refresh token the key proves nothing; signing in again makes
                    // a new one.
                    if let Some(key_ref) = self.account.get().and_then(|a| a.dpop_key.as_ref()) {
                        DeviceKey::delete(key_ref);
                    }
                }
                let mut state = self.state.lock().await;
                state.access_token = None;
                state.access_token_expires_at = None;
                Err(error)
            }
        }
    }
}

#[cfg(any(target_os = "windows", target_os = "android", test))]
impl AuthManager {
    #[cfg(any(target_os = "windows", target_os = "android", test))]
    pub(super) fn create_authorization(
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
        let mut request = client
            .authorize_url(CsrfToken::new_random)
            .set_pkce_challenge(challenge);
        if let Some(name) = crate::device_name::get() {
            request = request.add_extra_param("device_name", name);
        }
        let (url, state) = request.url();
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

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    #[test]
    fn authorization_uses_fixed_public_client_and_pkce_s256() {
        let manager = AuthManager::test();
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
        assert_eq!(
            parameters.get("device_name").map(ToString::to_string),
            crate::device_name::get()
        );
    }

    #[test]
    fn each_authorization_has_independent_state_and_verifier() {
        let manager = AuthManager::test();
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

    #[test]
    fn resolves_server_dpop_metadata_and_distinguishes_errors() {
        // Newer server advertising all seven algorithms in arbitrary order.
        assert_eq!(
            parse_dpop_metadata(
                StatusCode::OK,
                r#"{"dpop_signing_alg_values_supported":["RS256","ES256","ES512","ES384","ML-DSA-44","ML-DSA-87","ML-DSA-65"]}"#,
            )
            .unwrap(),
            vec![
                DpopAlgorithm::MlDsa65,
                DpopAlgorithm::MlDsa87,
                DpopAlgorithm::MlDsa44,
                DpopAlgorithm::Es384,
                DpopAlgorithm::Es512,
                DpopAlgorithm::Es256,
            ]
        );
        // Server advertising only ES256 and RS256.
        assert_eq!(
            parse_dpop_metadata(
                StatusCode::OK,
                r#"{"dpop_signing_alg_values_supported":["ES256","RS256"]}"#,
            )
            .unwrap(),
            vec![DpopAlgorithm::Es256]
        );
        // Missing DPoP metadata or discovery endpoint fails with InvalidResponse.
        assert!(matches!(
            parse_dpop_metadata(StatusCode::OK, r#"{"issuer":"https://music.example"}"#),
            Err(AuthError::InvalidResponse(_))
        ));
        assert!(matches!(
            parse_dpop_metadata(StatusCode::NOT_FOUND, ""),
            Err(AuthError::InvalidResponse(_))
        ));
        // Explicit empty intersection fails with InvalidResponse, not silent fallback.
        assert!(matches!(
            parse_dpop_metadata(
                StatusCode::OK,
                r#"{"dpop_signing_alg_values_supported":["RS256"]}"#,
            ),
            Err(AuthError::InvalidResponse(_))
        ));
        // Server error is classified as Network.
        assert!(matches!(
            parse_dpop_metadata(StatusCode::BAD_GATEWAY, ""),
            Err(AuthError::Network(_))
        ));
    }
}
