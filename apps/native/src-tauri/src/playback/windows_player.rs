use tauri::{AppHandle, Manager};
use windows::Media::Playback::{MediaPlaybackCommandManager, MediaPlayer};

use crate::media_store::MediaReader;

use super::{
    PlaybackError, PlaybackManager, PlaybackMedia, PlaybackSnapshot,
    remote_controls::{RemoteControls, thumbnail},
    requests::Remote,
    session,
    system_controls::{SystemControl, Transport, obey, publish_state},
    windows_media_stream::MediaStream,
    windows_output::AwakeOutput,
};

/// Opened media reader paired with its total byte size.
pub(super) type TrackFile = (MediaReader, u64);

/// Entry in the active `MediaPlaybackList`.
struct Listed {
    media: PlaybackMedia,
    reader: MediaReader,
    item: windows::Media::Playback::MediaPlaybackItem,
    index: u32,
}

impl Drop for Listed {
    /// Explicitly close the reader because Windows MediaPlayer may keep reading after track removal.
    fn drop(&mut self) {
        self.reader.close();
    }
}

/// Windows `MediaPlayer` wrapper managing a `MediaPlaybackList` containing the loaded track and
/// an optional reserved next track for gapless transitions. Each `load` creates a new list.
pub(super) struct PlatformPlayer {
    player: MediaPlayer,
    list: Option<windows::Media::Playback::MediaPlaybackList>,
    loaded: Option<Listed>,
    next: Option<Listed>,
    /// User volume `[0.0, 1.0]`; actual player volume also multiplies by track replay gain.
    volume: f64,
    transport: Transport,
    output: AwakeOutput,
    /// Monotonic play/pause request counter used to cancel stale delayed starts after output wake.
    requests: u64,
    sequence: u64,
    app: Option<AppHandle>,
    /// Active SMTC override while displaying playback from another device.
    remote: Option<RemoteControls>,
    /// Retained to keep `MediaPlaybackCommandManager` event handlers alive.
    _command_manager: Option<MediaPlaybackCommandManager>,
}

impl PlatformPlayer {
    pub(super) fn new() -> Self {
        Self {
            player: MediaPlayer::new().expect("Windows MediaPlayer must be available"),
            list: None,
            loaded: None,
            next: None,
            volume: 1.0,
            transport: Transport::default(),
            output: AwakeOutput::default(),
            requests: 0,
            sequence: 0,
            app: None,
            remote: None,
            _command_manager: None,
        }
    }

    pub(super) fn install_system_media_controls(
        &mut self,
        app: &AppHandle,
    ) -> Result<(), PlaybackError> {
        use windows::{
            Foundation::TypedEventHandler,
            Media::Playback::{
                MediaCommandEnablingRule, MediaPlaybackCommandManagerNextReceivedEventArgs,
                MediaPlaybackCommandManagerPauseReceivedEventArgs,
                MediaPlaybackCommandManagerPlayReceivedEventArgs,
                MediaPlaybackCommandManagerPositionReceivedEventArgs,
                MediaPlaybackCommandManagerPreviousReceivedEventArgs,
            },
            core::Ref,
        };

        self.app = Some(app.clone());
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

        manager
            .NextReceived(&TypedEventHandler::new(
                move |_, args: Ref<MediaPlaybackCommandManagerNextReceivedEventArgs>| {
                    // Delegate track skipping to the playback session rather than `MediaPlaybackList`.
                    args.ok()?.SetHandled(true)?;
                    session::tell("playback://next", ());
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        manager
            .PreviousReceived(&TypedEventHandler::new(
                move |_, args: Ref<MediaPlaybackCommandManagerPreviousReceivedEventArgs>| {
                    args.ok()?.SetHandled(true)?;
                    session::tell("playback://previous", ());
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        let play_app = app.clone();
        manager
            .PlayReceived(&TypedEventHandler::new(
                move |_, args: Ref<MediaPlaybackCommandManagerPlayReceivedEventArgs>| {
                    args.ok()?.SetHandled(true)?;
                    obey(&play_app, SystemControl::Play);
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        let pause_app = app.clone();
        manager
            .PauseReceived(&TypedEventHandler::new(
                move |_, args: Ref<MediaPlaybackCommandManagerPauseReceivedEventArgs>| {
                    args.ok()?.SetHandled(true)?;
                    obey(&pause_app, SystemControl::Pause);
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        let seek_app = app.clone();
        manager
            .PositionReceived(&TypedEventHandler::new(
                move |_, args: Ref<MediaPlaybackCommandManagerPositionReceivedEventArgs>| {
                    let args = args.ok()?;
                    args.SetHandled(true)?;
                    let position_seconds = args.Position()?.Duration as f64 / 10_000_000.0;
                    obey(&seek_app, SystemControl::Seek(position_seconds));
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        self._command_manager = Some(manager);
        // Push state transitions immediately because backgrounded pages poll infrequently.
        let state_app = app.clone();
        self.player
            .PlaybackSession()
            .and_then(|session| {
                session.PlaybackStateChanged(&TypedEventHandler::new(move |_, _| {
                    publish_state(&state_app);
                    Ok(())
                }))
            })
            .map_err(native_error)?;
        // Clear pending play state on open failure so the UI stops showing the track as playing.
        let failed_app = app.clone();
        self.player
            .MediaFailed(&TypedEventHandler::new(move |_, _| {
                let app = failed_app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<PlaybackManager>();
                    let _ = manager.with_player(|player| {
                        player.transport.give_up();
                        Ok(())
                    });
                    session::tell("playback://error", ());
                });
                Ok(())
            }))
            .map_err(native_error)?;
        Ok(())
    }

    pub(super) fn load(
        &mut self,
        media: PlaybackMedia,
        position_seconds: f64,
        (reader, size): TrackFile,
    ) -> Result<(), PlaybackError> {
        use windows::Media::Playback::MediaPlaybackList;

        // Preserve playing state across track loads so track changes do not emit a spurious pause.
        let playing = self.snapshot()?.playing;
        let item = playback_item(&media, reader.clone(), size)?;
        let list = MediaPlaybackList::new().map_err(native_error)?;
        list.Items()
            .and_then(|items| items.Append(&item))
            .map_err(native_error)?;
        self.watch(&list)?;
        self.player.SetSource(&list).map_err(native_error)?;
        self.list = Some(list);
        self.next = None;
        self.loaded = Some(Listed {
            media,
            reader,
            item,
            index: 0,
        });
        self.apply_volume()?;
        self.seek(position_seconds)?;
        if playing {
            self.play()?;
        }
        Ok(())
    }

    /// Appends or clears the reserved next track for gapless playback.
    pub(super) fn set_next(
        &mut self,
        next: Option<(PlaybackMedia, TrackFile)>,
    ) -> Result<(), PlaybackError> {
        self.follow()?;
        let (Some(list), Some(loaded)) = (&self.list, &self.loaded) else {
            return Ok(());
        };
        let items = list.Items().map_err(native_error)?;
        if let Some(reserved) = self.next.take() {
            items.RemoveAt(reserved.index).map_err(native_error)?;
        }
        if let Some((media, (reader, size))) = next {
            let item = playback_item(&media, reader.clone(), size)?;
            items.Append(&item).map_err(native_error)?;
            self.next = Some(Listed {
                media,
                reader,
                item,
                index: loaded.index + 1,
            });
        }
        Ok(())
    }

    /// Advances `self.loaded` when `MediaPlaybackList` transitions into the reserved track.
    fn follow(&mut self) -> Result<(), PlaybackError> {
        let (Some(list), Some(next)) = (&self.list, &self.next) else {
            return Ok(());
        };
        if list.CurrentItemIndex().map_err(native_error)? == next.index {
            self.loaded = self.next.take();
            self.apply_volume()?;
        }
        Ok(())
    }

    /// Subscribes to `MediaPlaybackList` item transition and failure events.
    fn watch(
        &self,
        list: &windows::Media::Playback::MediaPlaybackList,
    ) -> Result<(), PlaybackError> {
        use windows::Foundation::TypedEventHandler;

        let Some(app) = &self.app else {
            return Ok(());
        };
        let changed_app = app.clone();
        list.CurrentItemChanged(&TypedEventHandler::new(move |_, _| {
            publish_state(&changed_app);
            Ok(())
        }))
        .map_err(native_error)?;
        let failed_app = app.clone();
        list.ItemFailed(&TypedEventHandler::new(
            move |_,
                  args: windows::core::Ref<
                windows::Media::Playback::MediaPlaybackItemFailedEventArgs,
            >| {
                let item = args.ok()?.Item()?;
                let app = failed_app.clone();
                // Dispatch off the WinRT callback thread to avoid deadlocking if the player lock is held.
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<PlaybackManager>();
                    if let Ok(Some(event)) = manager.with_player(|player| player.failed(&item)) {
                        session::tell(event, ());
                    }
                });
                Ok(())
            },
        ))
        .map_err(native_error)?;
        Ok(())
    }

    /// Removes a failed reserved item or clears play state for a failed loaded item, returning the
    /// event name to notify the session.
    fn failed(
        &mut self,
        item: &windows::Media::Playback::MediaPlaybackItem,
    ) -> Result<Option<&'static str>, PlaybackError> {
        if self.next.as_ref().is_some_and(|next| next.item == *item) {
            // Remove directly by stored index because the list may already have tried advancing to it.
            if let (Some(list), Some(next)) = (&self.list, self.next.take()) {
                list.Items()
                    .and_then(|items| items.RemoveAt(next.index))
                    .map_err(native_error)?;
            }
            return Ok(Some("playback://next-failed"));
        }
        if self
            .loaded
            .as_ref()
            .is_some_and(|loaded| loaded.item == *item)
        {
            self.transport.give_up();
            return Ok(Some("playback://error"));
        }
        Ok(None)
    }

    pub(super) fn play(&mut self) -> Result<(), PlaybackError> {
        if self.loaded.is_some() {
            self.transport.expect(true);
        }
        self.requests += 1;
        let wait = self.output.keep();
        if let Some(app) = self.app.clone().filter(|_| !wait.is_zero()) {
            let request = self.requests;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(wait).await;
                let manager = app.state::<PlaybackManager>();
                let started = manager.with_player(|player| player.start(request));
                if let Err(error) = started {
                    log::error!("could not start to play: {error}");
                }
            });
            return Ok(());
        }
        self.player.Play().map_err(native_error)
    }

    /// Starts playback after the audio output wake delay if no newer play/pause request superseded it.
    fn start(&mut self, request: u64) -> Result<(), PlaybackError> {
        if self.requests != request {
            return Ok(());
        }
        self.player.Play().map_err(native_error)
    }

    pub(super) fn pause(&mut self) -> Result<(), PlaybackError> {
        self.requests += 1;
        self.transport.expect(false);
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

    /// Returns metadata for the currently loaded track.
    pub(super) fn media(&self) -> Option<&PlaybackMedia> {
        self.loaded.as_ref().map(|loaded| &loaded.media)
    }

    /// Looks up the loaded or reserved track by its `item` identifier.
    fn listed(&mut self, item: &str) -> Option<&mut Listed> {
        [self.loaded.as_mut(), self.next.as_mut()]
            .into_iter()
            .flatten()
            .find(|listed| listed.media.item == item)
    }

    /// Updates SMTC metadata and replay gain for a loaded or reserved track.
    pub(super) fn update_metadata(&mut self, media: &PlaybackMedia) -> Result<(), PlaybackError> {
        let Some(listed) = self.listed(&media.item) else {
            return Ok(());
        };
        listed.media = media.clone();
        show_metadata(&listed.item, media)?;
        self.apply_volume()
    }

    /// Applies artwork thumbnail bytes to the matching remote, loaded, or reserved track.
    pub(super) fn show_artwork(
        &mut self,
        item: &str,
        image: Option<&[u8]>,
    ) -> Result<(), PlaybackError> {
        if let Some(remote) = &self.remote
            && remote.item == item
        {
            return remote.show_artwork(image);
        }
        let Some(Listed { item, .. }) = self.listed(item) else {
            return Ok(());
        };
        let display = item.GetDisplayProperties().map_err(native_error)?;
        display
            .SetThumbnail(thumbnail(image)?.as_ref())
            .map_err(native_error)?;
        item.ApplyDisplayProperties(&display).map_err(native_error)
    }

    /// Displays remote device playback in SMTC, or restores local player metadata when `None`.
    pub(super) fn show_remote(&mut self, remote: Option<&Remote>) -> Result<(), PlaybackError> {
        let Some(remote) = remote else {
            if let Some(shown) = self.remote.take() {
                shown.hide()?;
                self.player
                    .CommandManager()
                    .and_then(|manager| manager.SetIsEnabled(true))
                    .map_err(native_error)?;
                // Re-apply metadata because MediaPlayer only populates SMTC on track transitions.
                if let Some(loaded) = &self.loaded {
                    show_metadata(&loaded.item, &loaded.media)?;
                }
            }
            return Ok(());
        };
        if self.remote.is_none() {
            // Disable CommandManager so MediaPlayer stops overwriting SMTC with local state.
            self.player
                .CommandManager()
                .and_then(|manager| manager.SetIsEnabled(false))
                .map_err(native_error)?;
            let controls = self
                .player
                .SystemMediaTransportControls()
                .map_err(native_error)?;
            self.remote = Some(RemoteControls::new(controls, self.app.as_ref())?);
        }
        self.remote
            .as_mut()
            .map_or(Ok(()), |controls| controls.show(remote))
    }

    pub(super) fn set_volume(&mut self, volume: f64) -> Result<(), PlaybackError> {
        self.volume = volume.clamp(0.0, 1.0);
        self.apply_volume()
    }

    fn apply_volume(&self) -> Result<(), PlaybackError> {
        let gain = self.loaded.as_ref().and_then(|loaded| loaded.media.gain);
        self.player
            .SetVolume(self.volume * gain.unwrap_or(1.0).clamp(0.0, 1.0))
            .map_err(native_error)
    }

    pub(super) fn clear(&mut self) -> Result<(), PlaybackError> {
        self.pause()?;
        self.player
            .SetSource(None::<&windows::Media::Playback::IMediaPlaybackSource>)
            .map_err(native_error)?;
        self.list = None;
        self.loaded = None;
        self.next = None;
        Ok(())
    }

    pub(super) fn snapshot(&mut self) -> Result<PlaybackSnapshot, PlaybackError> {
        self.follow()?;
        let media = self.loaded.as_ref().map(|loaded| &loaded.media);
        let session = self.player.PlaybackSession().map_err(native_error)?;
        let position_seconds =
            session.Position().map_err(native_error)?.Duration as f64 / 10_000_000.0;
        let natural_duration =
            session.NaturalDuration().map_err(native_error)?.Duration as f64 / 10_000_000.0;
        let playing = self
            .transport
            .playing(session.PlaybackState().map_err(native_error)?);
        // Keep WASAPI awake while playing and release on pause/stop (triggered on state changes and polls).
        if playing {
            self.output.keep();
        } else {
            self.output.release();
        }
        self.sequence += 1;
        Ok(PlaybackSnapshot {
            item: media.map(|media| media.item.clone()),
            source: media.map(|media| media.source.clone()),
            position_seconds,
            duration_seconds: if natural_duration > 0.0 {
                natural_duration
            } else {
                media.map_or(0.0, |media| media.duration_seconds)
            },
            volume: self.volume,
            playing,
            sequence: self.sequence,
        })
    }
}

pub(super) fn native_error(error: windows::core::Error) -> PlaybackError {
    PlaybackError::Native(error.to_string())
}

fn playback_item(
    media: &PlaybackMedia,
    reader: MediaReader,
    size: u64,
) -> Result<windows::Media::Playback::MediaPlaybackItem, PlaybackError> {
    use windows::{
        Media::{Core::MediaSource, Playback::MediaPlaybackItem},
        core::HSTRING,
    };

    let stream = MediaStream::open(reader, size);
    let content_type = media.media_type.as_deref().unwrap_or("audio/webm");
    let source = MediaSource::CreateFromStream(&stream, &HSTRING::from(content_type))
        .map_err(native_error)?;
    let item = MediaPlaybackItem::Create(&source).map_err(native_error)?;
    show_metadata(&item, media)?;
    Ok(item)
}

/// Populates SMTC title, artist, and album properties for `item`; artwork is applied separately
/// once fetched (see `show_artwork_later`).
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
