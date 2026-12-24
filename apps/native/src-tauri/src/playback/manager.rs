use std::sync::Mutex;
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};

use crate::auth::accounts::Scope;

#[cfg(not(target_os = "android"))]
use super::PlaybackError;
#[cfg(not(any(target_os = "windows", target_os = "android")))]
use super::unsupported::PlatformPlayer;
#[cfg(target_os = "windows")]
use super::windows_player::PlatformPlayer;

/// The player, and the scope of the media it has loaded. Playback keeps the account it was
/// loaded for: a page of another account controls it, but never re-authenticates it.
pub struct PlaybackManager {
    /// On Android the player lives in the Kotlin media service.
    #[cfg(not(target_os = "android"))]
    player: Mutex<PlatformPlayer>,
    loaded: Mutex<Option<Scope>>,
    /// Whether the system's controls ask the page, because another device plays.
    #[cfg(target_os = "windows")]
    forwards_controls: AtomicBool,
}

impl PlaybackManager {
    pub fn new() -> Self {
        Self {
            #[cfg(not(target_os = "android"))]
            player: Mutex::new(PlatformPlayer::new()),
            loaded: Mutex::new(None),
            #[cfg(target_os = "windows")]
            forwards_controls: AtomicBool::new(false),
        }
    }

    #[cfg(target_os = "windows")]
    pub(super) fn forwards_controls(&self) -> bool {
        self.forwards_controls.load(Ordering::Acquire)
    }

    #[cfg(target_os = "windows")]
    pub(super) fn forward_controls(&self, forward: bool) {
        self.forwards_controls.store(forward, Ordering::Release);
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub(super) fn loaded(&self) -> Option<Scope> {
        self.loaded.lock().ok()?.clone()
    }

    pub(super) fn set_loaded(&self, scope: Option<Scope>) {
        if let Ok(mut loaded) = self.loaded.lock() {
            *loaded = scope;
        }
    }

    #[cfg(not(target_os = "android"))]
    pub(super) fn with_player<T>(
        &self,
        operation: impl FnOnce(&mut PlatformPlayer) -> Result<T, PlaybackError>,
    ) -> Result<T, PlaybackError> {
        let mut player = self
            .player
            .lock()
            .map_err(|_| PlaybackError::Native("playback state lock was poisoned".into()))?;
        operation(&mut player)
    }
}
