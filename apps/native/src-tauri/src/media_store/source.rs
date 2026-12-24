use std::{future::Future, path::PathBuf};

use crate::{
    auth::{AuthError, accounts::Accounts},
    offline::Offline,
};

use super::{MediaError, MediaRef};

/// Where media files come from.
pub trait Source: Send + Sync + 'static {
    /// The file, if it is saved on this device.
    fn saved(&self, media: &MediaRef) -> Option<PathBuf>;

    /// The file from a byte on, from the server. What fails as unreachable may work later.
    fn fetch(
        &self,
        media: &MediaRef,
        from: u64,
    ) -> impl Future<Output = Result<reqwest::Response, MediaError>> + Send;
}

/// The accounts of this device and the music saved on it.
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
