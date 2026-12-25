use std::sync::Mutex;
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};

use crate::auth::accounts::Scope;

use super::PlaybackError;
#[cfg(not(target_os = "windows"))]
use super::unsupported::PlatformPlayer;
#[cfg(target_os = "windows")]
use super::windows_player::PlatformPlayer;

/// The player, and the scope of the media it has loaded. Playback keeps the account it was
/// loaded for: a page of another account controls it, but never re-authenticates it.
pub struct PlaybackManager {
    player: Mutex<PlatformPlayer>,
    loaded: Mutex<Option<Scope>>,
    /// Whether the system's controls ask the page, because another device plays.
    #[cfg(target_os = "windows")]
    forwards_controls: AtomicBool,
    /// Whether the controls show what plays there.
    #[cfg(target_os = "windows")]
    shows_remote: AtomicBool,
}

impl PlaybackManager {
    pub fn new() -> Self {
        Self {
            player: Mutex::new(PlatformPlayer::new()),
            loaded: Mutex::new(None),
            #[cfg(target_os = "windows")]
            forwards_controls: AtomicBool::new(false),
            #[cfg(target_os = "windows")]
            shows_remote: AtomicBool::new(false),
        }
    }

    #[cfg(target_os = "windows")]
    pub(super) fn forwards_controls(&self) -> bool {
        self.forwards_controls.load(Ordering::Acquire)
    }

    #[cfg(target_os = "windows")]
    pub(super) fn forward_controls(&self, forward: bool, shows_remote: bool) {
        self.forwards_controls.store(forward, Ordering::Release);
        self.shows_remote.store(shows_remote, Ordering::Release);
    }

    #[cfg(target_os = "windows")]
    pub(super) fn shows_remote(&self) -> bool {
        self.shows_remote.load(Ordering::Acquire)
    }

    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(super) fn loaded(&self) -> Option<Scope> {
        self.loaded.lock().ok()?.clone()
    }

    pub(super) fn set_loaded(&self, scope: Option<Scope>) {
        if let Ok(mut loaded) = self.loaded.lock() {
            *loaded = scope;
        }
    }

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
