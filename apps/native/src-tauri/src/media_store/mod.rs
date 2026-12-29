//! Unified media file access for playback, abstracting offline files, local cache, and
//! authenticated on-demand streaming from the server, as well as full-image caching for web pages.

mod cache;
mod fetch;
mod images;
mod reader;
mod source;
mod store;

pub use reader::{MediaReader, Read};
pub use store::{MediaStore, start};

use crate::offline::{file_name, safe_id};

/// Immutable reference to an account's audio or image file accessed under a specific profile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaRef {
    account: String,
    profile: String,
    path: String,
    /// File name in the disk cache.
    name: String,
}

impl MediaRef {
    /// Constructs a `MediaRef`, returning `None` unless `path` is a valid media path (e.g. `/media/audio/{id}`).
    pub fn new(account: &str, profile: &str, path: &str) -> Option<Self> {
        file_name(path).map(|name| Self {
            account: account.into(),
            profile: profile.into(),
            path: path.into(),
            name,
        })
    }

    /// Constructs a reference to a displayable image path (`/media/image/{id}` or the original
    /// `/media/source/{id}`). Returns `None` for any other path.
    pub fn image(account: &str, profile: &str, path: &str) -> Option<Self> {
        let name = match path.strip_prefix("/media/source/") {
            Some(id) => safe_id(id).then(|| format!("{id}.source"))?,
            None if path.starts_with("/media/image/") => file_name(path)?,
            None => return None,
        };
        Some(Self {
            account: account.into(),
            profile: profile.into(),
            path: path.into(),
            name,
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
