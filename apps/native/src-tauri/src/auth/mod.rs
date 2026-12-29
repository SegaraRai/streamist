//! Signing in to an instance with OAuth, keeping its refresh token in the platform keyring, and
//! relaying API and media requests with its access token.

pub mod accounts;
pub mod commands;
mod credentials;
mod dpop;
mod login;
mod manager;
mod relay;
mod token;

pub use commands::sign_out;
pub use login::install_deep_link_handler;
pub use manager::AuthManager;

pub(crate) use manager::server_client;

use serde::Serialize;

use crate::profile::NativeProfile;

/// Describes `error` with its causes but without its URL, because the message may be logged.
fn network_error(error: reqwest::Error) -> AuthError {
    use std::error::Error;

    let error = error.without_url();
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
