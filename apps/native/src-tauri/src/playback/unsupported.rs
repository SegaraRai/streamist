use tauri::AppHandle;

use super::{PlaybackError, PlaybackMedia, PlaybackSnapshot};

pub fn install_windows_taskbar_controls(_: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

pub fn install_windows_media_controls(_: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

pub(super) struct PlatformPlayer;

impl PlatformPlayer {
    pub(super) fn new() -> Self {
        Self
    }

    pub(super) fn load(&mut self, _: PlaybackMedia, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn play(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn pause(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn seek(&mut self, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn set_volume(&mut self, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn update_metadata(&mut self, _: &PlaybackMedia) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn clear(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn snapshot(&mut self) -> Result<PlaybackSnapshot, PlaybackError> {
        Err(PlaybackError::Unsupported)
    }
}
