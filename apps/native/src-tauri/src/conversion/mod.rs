//! Local import transcoding using the bundled transcoder binary instead of the server. The
//! server plans each item and validates results while the transcoder uploads outputs; this module
//! executes jobs and reports status. Pages stage original files locally during upload to avoid
//! re-downloading them. Originals and pending job state are persisted on disk so incomplete imports
//! resume across app restarts.

pub mod commands;
mod leash;
mod model;
mod service;
mod transcoder;

pub use service::Conversions;
pub use transcoder::{Transcoder, start};

use std::{future::Future, path::Path};

use serde_json::Value;

/// Error classification for a conversion step.
#[derive(Debug)]
pub enum Problem {
    /// Transient server or network error; retry later.
    Interrupted(String),
    /// The account is not signed in on this device.
    SignedOut,
    /// Permanent failure; retrying will not succeed.
    Failed(String),
}

/// Server and process execution interface required by the conversion service.
pub trait Backend: Send + Sync + 'static {
    /// Sends an authenticated API request as `account` (POST when `body` is `Some`, GET otherwise).
    fn api(
        &self,
        account: &str,
        path: &str,
        body: Option<Value>,
    ) -> impl Future<Output = Result<(u16, Value), Problem>> + Send;

    fn download(&self, url: &str, file: &Path) -> impl Future<Output = Result<(), Problem>> + Send;

    fn convert(
        &self,
        input: &Path,
        request: &Value,
    ) -> impl Future<Output = Result<Value, String>> + Send;
}
