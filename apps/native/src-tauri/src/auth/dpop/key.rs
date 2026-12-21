//! The persisted DPoP key of one account, in the platform keystore.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use url::Url;

use crate::auth::AuthError;

use super::algorithm::{DpopAlgorithm, candidate_order};
#[cfg(target_os = "android")]
use super::android;
#[cfg(any(target_os = "windows", target_os = "android"))]
use super::proof::build_proof;
#[cfg(target_os = "windows")]
use super::windows;

/// Identifies a persisted DPoP key stored in the platform keystore for one account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DpopKeyRef {
    pub name: String,
    pub algorithm: DpopAlgorithm,
}

/// The DPoP signing key bound to an account. Keystore calls block, on a TPM for hundreds of
/// milliseconds: open, create and sign with it inside [`blocking`].
pub(in crate::auth) struct DeviceKey {
    key_ref: DpopKeyRef,
    #[cfg(target_os = "windows")]
    inner: windows::Key,
    #[cfg(target_os = "android")]
    inner: android::Key,
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    _unsupported: (),
}

/// Runs keystore work on a blocking thread rather than an async worker.
pub(in crate::auth) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AuthError> + Send + 'static,
) -> Result<T, AuthError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| AuthError::Credential(error.to_string()))?
}

impl DeviceKey {
    /// Opens the persisted key a sign-in recorded, or `None` when the keystore no longer holds it,
    /// as after a TPM is cleared. Never re-selects or silently generates a replacement key.
    pub(in crate::auth) fn open_existing(key_ref: &DpopKeyRef) -> Result<Option<Self>, AuthError> {
        #[cfg(target_os = "windows")]
        {
            Ok(
                windows::Key::open_existing(&key_ref.name, key_ref.algorithm)?.map(|inner| Self {
                    key_ref: key_ref.clone(),
                    inner,
                }),
            )
        }
        #[cfg(target_os = "android")]
        {
            Ok(
                android::Key::open_existing(&key_ref.name, key_ref.algorithm)?.map(|inner| Self {
                    key_ref: key_ref.clone(),
                    inner,
                }),
            )
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = key_ref;
            Err(AuthError::Unsupported)
        }
    }

    /// Creates a fresh dedicated key for a new sign-in, choosing the strongest `(tier, algorithm)`
    /// supported by both the server and this device.
    pub(in crate::auth) fn create_for_server(
        service: &str,
        allowed: &[DpopAlgorithm],
    ) -> Result<Self, AuthError> {
        let candidates = candidate_order(allowed);
        if candidates.is_empty() {
            return Err(AuthError::InvalidResponse(
                "Server does not support any compatible DPoP signing algorithm".into(),
            ));
        }
        let name = format!(
            "{service}.oauth-dpop.{}",
            oauth2::CsrfToken::new_random().secret()
        );
        #[cfg(target_os = "windows")]
        {
            let (algorithm, inner) = windows::Key::create_best(&name, &candidates)?;
            Ok(Self {
                key_ref: DpopKeyRef { name, algorithm },
                inner,
            })
        }
        #[cfg(target_os = "android")]
        {
            let (algorithm, inner) = android::Key::create_best(&name, &candidates)?;
            Ok(Self {
                key_ref: DpopKeyRef { name, algorithm },
                inner,
            })
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = name;
            Err(AuthError::Unsupported)
        }
    }

    /// Deletes a key from the platform keystore in the background, best effort: nothing waits for
    /// it, and a key that is already gone is not an error.
    pub(in crate::auth) fn delete(key_ref: &DpopKeyRef) {
        let name = key_ref.name.clone();
        drop(tauri::async_runtime::spawn_blocking(move || {
            #[cfg(target_os = "windows")]
            windows::delete_key(&name);
            #[cfg(target_os = "android")]
            android::delete_key(&name);
            #[cfg(not(any(target_os = "windows", target_os = "android")))]
            let _ = name;
        }));
    }

    pub(in crate::auth) fn key_ref(&self) -> &DpopKeyRef {
        &self.key_ref
    }

    /// Creates a fresh DPoP proof JWT for an HTTP request to `url`.
    pub(in crate::auth) fn prove(&self, method: &str, url: &Url) -> Result<String, AuthError> {
        #[cfg(any(target_os = "windows", target_os = "android"))]
        {
            let jti = oauth2::CsrfToken::new_random().secret().clone();
            let iat = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| AuthError::Credential(error.to_string()))?
                .as_secs();
            build_proof(
                self.inner.public(),
                method,
                url,
                &jti,
                iat,
                |signing_input| self.inner.sign(signing_input),
            )
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        {
            let _ = (method, url);
            Err(AuthError::Unsupported)
        }
    }
}
