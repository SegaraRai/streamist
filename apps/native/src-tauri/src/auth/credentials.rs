use keyring_core::Entry;

#[cfg(target_os = "android")]
use super::manager::PendingAuthorization;
use super::{AuthError, manager::AuthManager};

const KEYRING_USER: &str = "oauth-refresh-token";

#[cfg(target_os = "android")]
const KEYRING_PENDING_USER: &str = "oauth-pending-authorization";

impl AuthManager {
    pub(super) fn credential(&self) -> Result<Entry, AuthError> {
        Entry::new(
            self.profile.credential_service(),
            &format!(
                "{KEYRING_USER}-{}",
                self.account.get().ok_or(AuthError::Cancelled)?.id
            ),
        )
        .map_err(|error| AuthError::Credential(error.to_string()))
    }

    pub(super) fn stored_refresh_token(&self) -> Result<Option<String>, AuthError> {
        if self.account.get().is_none() {
            return Ok(None);
        }
        match self.credential()?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    pub(super) fn save_refresh_token(&self, token: &str) -> Result<(), AuthError> {
        self.credential()?
            .set_password(token)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    pub(super) fn delete_refresh_token(&self) -> Result<(), AuthError> {
        if self.account.get().is_none() {
            return Ok(());
        }
        match self.credential()?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    #[cfg(target_os = "android")]
    pub(super) fn pending_credential(&self) -> Result<Entry, AuthError> {
        Entry::new(self.profile.credential_service(), KEYRING_PENDING_USER)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    #[cfg(target_os = "android")]
    pub(super) fn stored_pending_authorization(
        &self,
    ) -> Result<Option<PendingAuthorization>, AuthError> {
        match self.pending_credential()?.get_password() {
            Ok(value) => serde_json::from_str(&value)
                .map(Some)
                .map_err(|error| AuthError::Credential(error.to_string())),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }

    #[cfg(target_os = "android")]
    pub(super) fn save_pending_authorization(
        &self,
        pending: &PendingAuthorization,
    ) -> Result<(), AuthError> {
        let value = serde_json::to_string(pending)
            .map_err(|error| AuthError::Credential(error.to_string()))?;
        self.pending_credential()?
            .set_password(&value)
            .map_err(|error| AuthError::Credential(error.to_string()))
    }

    #[cfg(target_os = "android")]
    pub(super) fn delete_pending_authorization(&self) -> Result<(), AuthError> {
        match self.pending_credential()?.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(AuthError::Credential(error.to_string())),
        }
    }
}
