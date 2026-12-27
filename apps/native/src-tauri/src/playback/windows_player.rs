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

/// The file of a track, and its size.
pub(super) type TrackFile = (MediaReader, u64);

/// A track in the player's list.
struct Listed {
    media: PlaybackMedia,
    reader: MediaReader,
    item: windows::Media::Playback::MediaPlaybackItem,
    index: u32,
}

impl Drop for Listed {
    /// Windows may still wait for bytes of a track that it left.
    fn drop(&mut self) {
        self.reader.close();
    }
}

/// Plays a list that holds the loaded track and, once reserved, the one to follow it: Windows
/// prepares that ahead and goes on into it without a gap. Every load starts a new list.
pub(super) struct PlatformPlayer {
    player: MediaPlayer,
    list: Option<windows::Media::Playback::MediaPlaybackList>,
    loaded: Option<Listed>,
    next: Option<Listed>,
    /// The listener's volume; the player's own also counts the gain of what plays.
    volume: f64,
    transport: Transport,
    output: AwakeOutput,
    /// Counts what was asked of the player, to tell whether a start that waits still holds.
    requests: u64,
    sequence: u64,
    app: Option<AppHandle>,
    /// The controls while they show what another device plays.
    remote: Option<RemoteControls>,
    /// Kept, as its events end with it.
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
                    // The page decides what comes next, not the list.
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
        // The page hears of changes at once: it polls only now and then while it is not shown.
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
        // A source the player cannot open never starts: the page must stop showing it as playing.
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

        // Going from one track to another is no pause, which the page would report.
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

    /// Puts a track after the loaded one, or nothing.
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

    /// Notes when the list went on into the reserved track.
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

    /// Tells the page at once when the list goes on, or cannot play a track.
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
                // It leaves the thread of the event first, which may come while the player is locked.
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

    /// Takes out a reserved track that cannot play. Answers the event that tells the page.
    fn failed(
        &mut self,
        item: &windows::Media::Playback::MediaPlaybackItem,
    ) -> Result<Option<&'static str>, PlaybackError> {
        if self.next.as_ref().is_some_and(|next| next.item == *item) {
            // The list may already have tried to go on into it, so it is not asked where it is.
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
                    eprintln!("could not start to play: {error}");
                }
            });
            return Ok(());
        }
        self.player.Play().map_err(native_error)
    }

    /// Starts once the output is awake, unless something else was asked for since.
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

    /// The loaded track, as it was last told.
    pub(super) fn media(&self) -> Option<&PlaybackMedia> {
        self.loaded.as_ref().map(|loaded| &loaded.media)
    }

    /// The loaded or the reserved track, by the name its load or reservation gave it.
    fn listed(&mut self, item: &str) -> Option<&mut Listed> {
        [self.loaded.as_mut(), self.next.as_mut()]
            .into_iter()
            .flatten()
            .find(|listed| listed.media.item == item)
    }

    /// Takes new metadata for the system media controls, and the gain, of a track in the list.
    pub(super) fn update_metadata(&mut self, media: &PlaybackMedia) -> Result<(), PlaybackError> {
        let Some(listed) = self.listed(&media.item) else {
            return Ok(());
        };
        listed.media = media.clone();
        show_metadata(&listed.item, media)?;
        self.apply_volume()
    }

    /// Shows artwork for a track in the list, or none, if it is still there.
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

    /// Shows what another device plays in the controls, or what this one has loaded again.
    pub(super) fn show_remote(&mut self, remote: Option<&Remote>) -> Result<(), PlaybackError> {
        let Some(remote) = remote else {
            if let Some(shown) = self.remote.take() {
                shown.hide()?;
                self.player
                    .CommandManager()
                    .and_then(|manager| manager.SetIsEnabled(true))
                    .map_err(native_error)?;
                // The player only fills in a track when it comes to it, not one it stands at.
                if let Some(loaded) = &self.loaded {
                    show_metadata(&loaded.item, &loaded.media)?;
                }
            }
            return Ok(());
        };
        if self.remote.is_none() {
            // The player fills the controls in by itself as long as this is on.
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
        // Windows says when it stops and goes on by itself, and each time this is asked.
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
