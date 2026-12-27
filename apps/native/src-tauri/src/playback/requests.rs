//! Request payloads sent from the playback session to the native player (`NativePlaybackBackend`).

use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{
    auth::accounts::{Accounts, Scope},
    media_store::{MediaRef, MediaStore},
};

use super::{ComingMedia, NextMedia, PlaybackError, PlaybackMedia};

pub(super) fn read<T: DeserializeOwned>(args: Value) -> Result<T, PlaybackError> {
    serde_json::from_value(args).map_err(|error| PlaybackError::Native(error.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Load {
    pub(super) account: String,
    pub(super) profile: String,
    pub(super) media: PlaybackMedia,
    pub(super) position_seconds: f64,
}

#[derive(Deserialize)]
pub(super) struct SetNext {
    pub(super) next: Option<NextMedia>,
}

#[derive(Deserialize)]
pub(super) struct Prefetch {
    pub(super) account: String,
    pub(super) profile: String,
    pub(super) media: Vec<ComingMedia>,
}

/// Playback state on another device, displayed in this device's system media controls.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Remote {
    pub(super) account: String,
    pub(super) profile: String,
    pub(super) media: PlaybackMedia,
    /// Playback position (ms) at `anchor_at` (ms since Unix epoch).
    pub(super) position_ms: f64,
    pub(super) anchor_at: f64,
    pub(super) playing: bool,
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) device_id: String,
    pub(super) device: String,
    /// Hub device kind identifier (e.g., `"windows"`, `"android"`).
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) kind: String,
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) volume: Option<f64>,
}

#[derive(Deserialize)]
pub(super) struct ForwardControls {
    pub(super) forward: bool,
    pub(super) remote: Option<Remote>,
}

/// Resolves and validates the account/profile scope for `media`.
pub(super) fn authorize(
    accounts: &Accounts,
    account: &str,
    profile: &str,
    media: &PlaybackMedia,
) -> Result<Scope, PlaybackError> {
    let auth = accounts
        .scope(account, profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    if !auth.auth.valid_media(&media.source) {
        return Err(PlaybackError::Native(
            "Media belongs to another server".into(),
        ));
    }
    Ok(auth)
}

/// Replaces the `MediaStore` prefetch queue with validated upcoming audio files.
pub(super) fn prefetch(
    accounts: &Accounts,
    store: &MediaStore,
    account: String,
    profile: String,
    media: Vec<ComingMedia>,
) -> Result<(), PlaybackError> {
    let scope = accounts
        .scope(&account, &profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    let files = media.into_iter().filter_map(|media| {
        let url = url::Url::parse(&media.source).ok()?;
        let file = MediaRef::new(&account, &profile, url.path())?;
        let valid = scope.auth.valid_media(&media.source);
        valid.then_some((file, media.byte_size))
    });
    store.prefetch(files.collect());
    Ok(())
}
