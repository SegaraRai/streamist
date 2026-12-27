use std::{future::Future, path::PathBuf};

use crate::{
    auth::{AuthError, accounts::Accounts},
    offline::Offline,
};

use super::{MediaError, MediaRef};

/// Backing source for resolving local offline files and fetching remote byte ranges.
pub trait Source: Send + Sync + 'static {
    /// Returns the local path if `media` is saved offline on this device.
    fn saved(&self, media: &MediaRef) -> Option<PathBuf>;

    /// Fetches `media` from the server starting at byte offset `from`. Transient errors return `MediaError::Unreachable`.
    fn fetch(
        &self,
        media: &MediaRef,
        from: u64,
    ) -> impl Future<Output = Result<reqwest::Response, MediaError>> + Send;
}

/// Production `Source` backed by signed-in accounts and offline storage.
pub struct Library {
    pub accounts: Accounts,
    pub offline: Offline,
}

impl Source for Library {
    fn saved(&self, media: &MediaRef) -> Option<PathBuf> {
        let (file, _) = self.offline.file(&media.account, &media.path)?;
        Some(file)
    }

    async fn fetch(&self, media: &MediaRef, from: u64) -> Result<reqwest::Response, MediaError> {
        let response = async {
            let scope = self.accounts.scope(&media.account, &media.profile)?;
            let source = scope.auth.media_source_for_path(&media.path);
            scope
                .media_response(source.as_str(), Some(&format!("bytes={from}-")))
                .await
        }
        .await;
        match response {
            Ok(response) => match response.status().as_u16() {
                200..=299 => Ok(response),
                401 => Err(MediaError::SignedOut),
                408 | 429 | 500.. => Err(MediaError::Unreachable),
                _ => Err(MediaError::Missing),
            },
            Err(AuthError::Cancelled) => Err(MediaError::SignedOut),
            Err(AuthError::InvalidResponse(_)) => Err(MediaError::Missing),
            Err(_) => Err(MediaError::Unreachable),
        }
    }
}
