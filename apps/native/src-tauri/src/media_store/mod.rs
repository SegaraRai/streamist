//! The audio that the player reads. A player names a file and reads its bytes; whether they are
//! saved on this device, kept from before or still on their way from the server, and what the
//! server asks for in return, stays in here.

mod cache;
mod fetch;
mod reader;
mod source;
mod store;

pub use reader::{MediaReader, Read};
pub use store::{MediaStore, start};

use crate::offline::file_name;

/// An audio file of an account, as one of its profiles may read it. What a path names never
/// changes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaRef {
    account: String,
    profile: String,
    path: String,
}

impl MediaRef {
    /// Nothing unless `path` is one such as `/media/audio/{id}`.
    pub fn audio(account: &str, profile: &str, path: &str) -> Option<Self> {
        (path.starts_with("/media/audio/") && file_name(path).is_some()).then(|| Self {
            account: account.into(),
            profile: profile.into(),
            path: path.into(),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum MediaError {
    #[error("the media file is no longer read")]
    Closed,
    #[error("the server does not have the media file")]
    Missing,
    #[error("the account is signed out")]
    SignedOut,
    #[error("the server could not be reached")]
    Unreachable,
}
