use super::{PlaybackError, PlaybackMedia, PlaybackSnapshot};

pub(super) struct PlatformPlayer;

impl PlatformPlayer {
    pub(super) fn new() -> Self {
        Self
    }

    pub(super) fn load(&mut self, _: PlaybackMedia, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    pub(super) fn set_next(&mut self, _: Option<PlaybackMedia>) -> Result<(), PlaybackError> {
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
