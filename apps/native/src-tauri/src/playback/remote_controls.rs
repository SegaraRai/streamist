//! Manages Windows System Media Transport Controls (SMTC) while displaying and controlling
//! playback happening on another device.

use std::time::{SystemTime, UNIX_EPOCH};

use tauri::AppHandle;
use windows::{
    Foundation::{TimeSpan, TypedEventHandler},
    Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    },
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference},
    core::{HSTRING, Ref},
};

use super::{
    PlaybackError,
    requests::Remote,
    session,
    system_controls::{SystemControl, obey},
    windows_player::native_error,
};

pub(super) struct RemoteControls {
    controls: SystemMediaTransportControls,
    /// Item ID of the currently displayed remote track, used to match incoming artwork.
    pub(super) item: String,
    pressed: i64,
    moved: i64,
}

impl RemoteControls {
    pub(super) fn new(
        controls: SystemMediaTransportControls,
        app: Option<&AppHandle>,
    ) -> Result<Self, PlaybackError> {
        let app = app.cloned();
        let seeks = app.clone();
        let pressed = controls
            .ButtonPressed(&TypedEventHandler::new(
                move |_, args: Ref<SystemMediaTransportControlsButtonPressedEventArgs>| {
                    let button = args.ok()?.Button()?;
                    match (button, &app) {
                        (SystemMediaTransportControlsButton::Next, _) => {
                            session::tell("playback://next", ());
                        }
                        (SystemMediaTransportControlsButton::Previous, _) => {
                            session::tell("playback://previous", ());
                        }
                        (SystemMediaTransportControlsButton::Play, Some(app)) => {
                            obey(app, SystemControl::Play);
                        }
                        (SystemMediaTransportControlsButton::Pause, Some(app)) => {
                            obey(app, SystemControl::Pause);
                        }
                        _ => {}
                    }
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        let moved = controls
            .PlaybackPositionChangeRequested(&TypedEventHandler::new(
                move |_, args: Ref<PlaybackPositionChangeRequestedEventArgs>| {
                    let position = args.ok()?.RequestedPlaybackPosition()?;
                    if let Some(app) = &seeks {
                        let seconds = position.Duration as f64 / 10_000_000.0;
                        obey(app, SystemControl::Seek(seconds));
                    }
                    Ok(())
                },
            ))
            .map_err(native_error)?;
        Ok(Self {
            controls,
            item: String::new(),
            pressed,
            moved,
        })
    }

    pub(super) fn show(&mut self, remote: &Remote) -> Result<(), PlaybackError> {
        self.fill(remote).map_err(native_error)?;
        self.item.clone_from(&remote.media.item);
        Ok(())
    }

    fn fill(&self, remote: &Remote) -> windows::core::Result<()> {
        let Remote { media, device, .. } = remote;
        let controls = &self.controls;
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        controls.SetIsNextEnabled(true)?;
        controls.SetIsPreviousEnabled(true)?;
        controls.SetIsEnabled(true)?;
        controls.SetPlaybackStatus(if remote.playing {
            MediaPlaybackStatus::Playing
        } else {
            MediaPlaybackStatus::Paused
        })?;
        let display = controls.DisplayUpdater()?;
        if media.item != self.item {
            // Clear artwork from the previous track when switching items.
            display.ClearAll()?;
        }
        display.SetType(MediaPlaybackType::Music)?;
        let music = display.MusicProperties()?;
        music.SetTitle(&HSTRING::from(&media.title))?;
        music.SetArtist(&HSTRING::from(where_it_plays(&media.artist, device)))?;
        music.SetAlbumTitle(&HSTRING::from(&media.album))?;
        display.Update()?;

        let span = |milliseconds: f64| TimeSpan {
            Duration: (milliseconds.max(0.0) * 10_000.0) as i64,
        };
        let length = media.duration_seconds * 1_000.0;
        let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
        timeline.SetStartTime(span(0.0))?;
        timeline.SetMinSeekTime(span(0.0))?;
        timeline.SetEndTime(span(length))?;
        timeline.SetMaxSeekTime(span(length))?;
        timeline.SetPosition(span(position(remote, now()).min(length)))?;
        controls.UpdateTimelineProperties(&timeline)
    }

    pub(super) fn show_artwork(&self, image: Option<&[u8]>) -> Result<(), PlaybackError> {
        let image = thumbnail(image)?;
        self.controls
            .DisplayUpdater()
            .and_then(|display| {
                display.SetThumbnail(image.as_ref())?;
                display.Update()
            })
            .map_err(native_error)
    }

    /// Detaches remote event handlers and clears SMTC display state so the local player can take over.
    pub(super) fn hide(self) -> Result<(), PlaybackError> {
        let Self {
            controls,
            pressed,
            moved,
            ..
        } = self;
        controls
            .RemoveButtonPressed(pressed)
            .and_then(|()| controls.RemovePlaybackPositionChangeRequested(moved))
            .and_then(|()| controls.SetPlaybackStatus(MediaPlaybackStatus::Closed))
            .and_then(|()| controls.DisplayUpdater())
            .and_then(|display| {
                display.ClearAll()?;
                display.Update()
            })
            .map_err(native_error)
    }
}

/// Formats the artist line with the remote device name appended (SMTC has no dedicated device field).
fn where_it_plays(artist: &str, device: &str) -> String {
    if artist.is_empty() {
        device.to_owned()
    } else {
        format!("{artist} · {device}")
    }
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_millis() as f64)
}

/// Projects the remote playback position at timestamp `now` (in milliseconds).
fn position(remote: &Remote, now: f64) -> f64 {
    if remote.playing {
        remote.position_ms + (now - remote.anchor_at).max(0.0)
    } else {
        remote.position_ms
    }
}

/// Wraps encoded image bytes in a WinRT `RandomAccessStreamReference` for SMTC thumbnails.
pub(super) fn thumbnail(
    image: Option<&[u8]>,
) -> Result<Option<RandomAccessStreamReference>, PlaybackError> {
    let Some(bytes) = image else {
        return Ok(None);
    };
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
    RandomAccessStreamReference::CreateFromStream(&stream)
        .map(Some)
        .map_err(native_error)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_track_elsewhere_goes_on_only_while_it_plays() {
        let remote = |playing| -> Remote {
            serde_json::from_value(serde_json::json!({
                "account": "a", "profile": "owner", "positionMs": 1000.0, "anchorAt": 5000.0,
                "playing": playing, "deviceId": "d", "device": "Desk", "kind": "windows", "volume": null,
                "media": { "item": "i", "source": "", "title": "", "artist": "", "album": "",
                    "durationSeconds": 60.0 },
            }))
            .unwrap()
        };
        assert_eq!(position(&remote(true), 7_500.0), 3_500.0);
        assert_eq!(position(&remote(true), 4_000.0), 1_000.0);
        assert_eq!(position(&remote(false), 7_500.0), 1_000.0);
        assert_eq!(where_it_plays("Artist", "Desk"), "Artist · Desk");
        assert_eq!(where_it_plays("", "Desk"), "Desk");
    }
}
