use tauri::{AppHandle, Emitter};

use crate::auth::accounts::Scope;

use super::{PlaybackError, PlaybackMedia, PlaybackSnapshot, taskbar::set_taskbar_locale};

pub(super) struct PlatformPlayer {
    player: windows::Media::Playback::MediaPlayer,
    source: Option<String>,
    /// The loaded item, whose display properties change when its metadata does.
    item: Option<windows::Media::Playback::MediaPlaybackItem>,
    fallback_duration_seconds: f64,
    _command_manager: Option<(
        windows::Media::Playback::MediaPlaybackCommandManager,
        i64,
        i64,
    )>,
}

impl PlatformPlayer {
    pub(super) fn new() -> Self {
        Self {
            player: windows::Media::Playback::MediaPlayer::new()
                .expect("Windows MediaPlayer must be available"),
            source: None,
            item: None,
            fallback_duration_seconds: 0.0,
            _command_manager: None,
        }
    }

    pub(super) fn install_system_media_controls(
        &mut self,
        app: &AppHandle,
    ) -> Result<(), PlaybackError> {
        use windows::{Foundation::TypedEventHandler, Media::Playback::MediaCommandEnablingRule};

        let manager = self.player.CommandManager().map_err(native_error)?;
        manager.SetIsEnabled(true).map_err(native_error)?;
        manager
            .NextBehavior()
            .and_then(|behavior| behavior.SetEnablingRule(MediaCommandEnablingRule::Always))
            .map_err(native_error)?;
        manager
            .PreviousBehavior()
            .and_then(|behavior| behavior.SetEnablingRule(MediaCommandEnablingRule::Always))
            .map_err(native_error)?;

        let next_app = app.clone();
        let next_token = manager
            .NextReceived(&TypedEventHandler::new(move |_, _| {
                let _ = next_app.emit("playback://next", ());
                Ok(())
            }))
            .map_err(native_error)?;
        let previous_app = app.clone();
        let previous_token = manager
            .PreviousReceived(&TypedEventHandler::new(move |_, _| {
                let _ = previous_app.emit("playback://previous", ());
                Ok(())
            }))
            .map_err(native_error)?;
        self._command_manager = Some((manager, next_token, previous_token));
        // A source the player cannot open never starts: the page must stop showing it as playing.
        let failed_app = app.clone();
        self.player
            .MediaFailed(&TypedEventHandler::new(move |_, _| {
                let _ = failed_app.emit("playback://error", ());
                Ok(())
            }))
            .map_err(native_error)?;
        Ok(())
    }

    pub(super) fn load(
        &mut self,
        media: PlaybackMedia,
        position_seconds: f64,
        auth: Scope,
        media_size: Option<u64>,
    ) -> Result<(), PlaybackError> {
        use windows::{
            Foundation::Uri,
            Media::{Core::MediaSource, Playback::MediaPlaybackItem},
            core::HSTRING,
        };

        set_taskbar_locale(media.locale.as_deref());
        let source = if let Some(size) = media_size {
            let stream = super::windows_media_stream::AuthenticatedMediaStream::open(
                auth,
                media.source.clone(),
                size,
            )
            .map_err(native_error)?;
            let content_type = media.media_type.as_deref().unwrap_or("audio/mpeg");
            MediaSource::CreateFromStream(&stream, &HSTRING::from(content_type))
                .map_err(native_error)?
        } else {
            let uri = Uri::CreateUri(&HSTRING::from(&media.source)).map_err(native_error)?;
            MediaSource::CreateFromUri(&uri).map_err(native_error)?
        };
        let item = MediaPlaybackItem::Create(&source).map_err(native_error)?;
        show_metadata(&item, &media)?;
        self.player.SetSource(&item).map_err(native_error)?;
        self.item = Some(item);
        self.source = Some(media.source);
        self.fallback_duration_seconds = media.duration_seconds;
        self.seek(position_seconds)
    }

    pub(super) fn play(&mut self) -> Result<(), PlaybackError> {
        self.player.Play().map_err(native_error)
    }

    pub(super) fn pause(&mut self) -> Result<(), PlaybackError> {
        self.player.Pause().map_err(native_error)
    }

    pub(super) fn seek(&mut self, position_seconds: f64) -> Result<(), PlaybackError> {
        let ticks = (position_seconds.max(0.0) * 10_000_000.0).round() as i64;
        self.player
            .PlaybackSession()
            .and_then(|session| {
                session.SetPosition(windows::Foundation::TimeSpan { Duration: ticks })
            })
            .map_err(native_error)
    }

    /// Shows new metadata for the loaded track in the system media controls.
    pub(super) fn update_metadata(&mut self, media: &PlaybackMedia) -> Result<(), PlaybackError> {
        match &self.item {
            Some(item) if self.source.as_deref() == Some(media.source.as_str()) => {
                show_metadata(item, media)
            }
            _ => Ok(()),
        }
    }

    /// Shows artwork for the loaded track, or none, if `source` is still the one loaded.
    pub(super) fn show_artwork(
        &mut self,
        source: &str,
        image: Option<&[u8]>,
    ) -> Result<(), PlaybackError> {
        use windows::Storage::Streams::{
            DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference,
        };

        let Some(item) = &self.item else {
            return Ok(());
        };
        if self.source.as_deref() != Some(source) {
            return Ok(());
        }
        let display = item.GetDisplayProperties().map_err(native_error)?;
        match image {
            Some(bytes) => {
                let stream = InMemoryRandomAccessStream::new().map_err(native_error)?;
                let writer = DataWriter::CreateDataWriter(&stream).map_err(native_error)?;
                writer.WriteBytes(bytes).map_err(native_error)?;
                writer
                    .StoreAsync()
                    .map_err(native_error)?
                    .join()
                    .map_err(native_error)?;
                writer.DetachStream().map_err(native_error)?;
                stream.Seek(0).map_err(native_error)?;
                let reference =
                    RandomAccessStreamReference::CreateFromStream(&stream).map_err(native_error)?;
                display.SetThumbnail(&reference).map_err(native_error)?;
            }
            None => display
                .SetThumbnail(None::<&RandomAccessStreamReference>)
                .map_err(native_error)?,
        }
        item.ApplyDisplayProperties(&display).map_err(native_error)
    }

    pub(super) fn set_volume(&mut self, volume: f64) -> Result<(), PlaybackError> {
        self.player
            .SetVolume(volume.clamp(0.0, 1.0))
            .map_err(native_error)
    }

    pub(super) fn clear(&mut self) -> Result<(), PlaybackError> {
        self.player.Pause().map_err(native_error)?;
        self.player
            .SetSource(None::<&windows::Media::Playback::IMediaPlaybackSource>)
            .map_err(native_error)?;
        self.source = None;
        self.item = None;
        self.fallback_duration_seconds = 0.0;
        Ok(())
    }

    pub(super) fn snapshot(&mut self) -> Result<PlaybackSnapshot, PlaybackError> {
        use windows::Media::Playback::MediaPlaybackState;

        let session = self.player.PlaybackSession().map_err(native_error)?;
        let position_seconds =
            session.Position().map_err(native_error)?.Duration as f64 / 10_000_000.0;
        let natural_duration =
            session.NaturalDuration().map_err(native_error)?.Duration as f64 / 10_000_000.0;
        let state = session.PlaybackState().map_err(native_error)?;
        Ok(PlaybackSnapshot {
            source: self.source.clone(),
            position_seconds,
            duration_seconds: if natural_duration > 0.0 {
                natural_duration
            } else {
                self.fallback_duration_seconds
            },
            volume: self.player.Volume().map_err(native_error)?,
            playing: state == MediaPlaybackState::Playing,
        })
    }
}

pub(super) fn native_error(error: windows::core::Error) -> PlaybackError {
    PlaybackError::Native(error.to_string())
}

/// Puts a track's title, artist and album in the system media controls; the artwork follows
/// once it has arrived (see `show_artwork_later`).
fn show_metadata(
    item: &windows::Media::Playback::MediaPlaybackItem,
    media: &PlaybackMedia,
) -> Result<(), PlaybackError> {
    use windows::{Media::MediaPlaybackType, core::HSTRING};

    let display = item.GetDisplayProperties().map_err(native_error)?;
    display
        .SetType(MediaPlaybackType::Music)
        .map_err(native_error)?;
    let music = display.MusicProperties().map_err(native_error)?;
    music
        .SetTitle(&HSTRING::from(&media.title))
        .map_err(native_error)?;
    music
        .SetArtist(&HSTRING::from(&media.artist))
        .map_err(native_error)?;
    music
        .SetAlbumTitle(&HSTRING::from(&media.album))
        .map_err(native_error)?;
    item.ApplyDisplayProperties(&display).map_err(native_error)
}
