use serde::Serialize;

use crate::auth::AuthError;

#[derive(Debug, thiserror::Error, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OfflineError {
    #[error("{needed} bytes are needed and {free} are free")]
    Full { needed: u64, free: u64 },
    #[error("the folder holds something else")]
    InUse,
    #[error("the folder of the saved music cannot be reached")]
    Unavailable,
    #[error("{message}")]
    Failed { message: String },
}

impl OfflineError {
    pub(super) fn failed(error: impl ToString) -> Self {
        Self::Failed {
            message: error.to_string(),
        }
    }
}

impl From<AuthError> for OfflineError {
    fn from(error: AuthError) -> Self {
        Self::failed(error)
    }
}

impl From<rusqlite::Error> for OfflineError {
    fn from(error: rusqlite::Error) -> Self {
        Self::failed(error)
    }
}

impl From<std::io::Error> for OfflineError {
    fn from(error: std::io::Error) -> Self {
        Self::failed(error)
    }
}
