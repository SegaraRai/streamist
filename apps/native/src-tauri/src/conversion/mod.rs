//! Converts imports on this computer instead of on the server, with the transcoder that ships
//! next to the app. The server plans each item and checks its result, and the transcoder uploads
//! what it makes; this runs it and reports. The pages hand over the originals as they upload
//! them, so that nothing is downloaded again. Those and what is to be done are kept on disk until
//! an import is finished, and it goes on when the app starts again.

pub mod commands;
mod leash;
mod model;
mod service;
mod transcoder;

pub use service::Conversions;
pub use transcoder::{Transcoder, start};

use std::{future::Future, path::Path};

use serde_json::Value;

/// Why work did not finish.
#[derive(Debug)]
pub enum Problem {
    /// The server cannot be asked now.
    Interrupted(String),
    /// The account is not signed in here.
    SignedOut,
    /// Trying again would not help.
    Failed(String),
}

/// What the conversions need from the server and the system.
pub trait Backend: Send + Sync + 'static {
    /// Asks the API as `account`, with a POST where there is a body.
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
