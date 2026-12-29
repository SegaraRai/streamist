//! Coordinates Windows system playback controls: SMTC, media keys, taskbar buttons, tray menu,
//! and window title.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use windows::Media::Playback::MediaPlaybackState;

use crate::{closing::tray, locale};

use super::{
    PlaybackManager, PlaybackMedia,
    requests::Remote,
    session,
    taskbar::{TASKBAR_PLAYING, update_taskbar_button},
};

#[derive(Clone, Copy)]
pub(super) enum SystemControl {
    Play,
    Pause,
    Seek(f64),
}

/// Dispatches a system media control action either locally to the native player or forwarded to
/// the playback session when another device is active. Spawns on the async runtime to avoid
/// re-entrancy deadlocks while the player mutex may be held.
pub(super) fn obey(app: &AppHandle, control: SystemControl) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let manager = app.state::<PlaybackManager>();
        if manager.forwards_controls() {
            match control {
                SystemControl::Play => {
                    session::tell("playback://play", ());
                }
                SystemControl::Pause => {
                    session::tell("playback://pause", ());
                }
                SystemControl::Seek(seconds) if manager.shows_remote() => {
                    session::tell("playback://seek", seconds);
                }
                // Ignore seeks when forwarding controls without remote timeline metadata displayed.
                SystemControl::Seek(_) => {}
            }
            return;
        }
        let snapshot = manager.with_player(|player| {
            match control {
                SystemControl::Play => {
                    player.play()?;
                }
                SystemControl::Pause => {
                    player.pause()?;
                }
                SystemControl::Seek(position_seconds) => {
                    player.seek(position_seconds)?;
                }
            }
            let snapshot = player.snapshot()?;
            show_playing(&app, snapshot.playing, player.media());
            Ok(snapshot)
        });
        if let Ok(snapshot) = snapshot {
            let event = match control {
                SystemControl::Seek(_) => "playback://seeked",
                _ => "playback://state",
            };
            session::tell(event, snapshot);
        }
    });
}

/// Tracks currently displayed local and remote playback state across threads so neither overwrites
/// the other.
struct Shown {
    /// Display name of the locally playing track, if playing.
    here: Option<String>,
    /// Display name of the remote track when SMTC is showing remote playback.
    elsewhere: Option<Option<String>>,
    /// Track display name currently shown in the window title.
    titled: Option<String>,
}

static SHOWN: Mutex<Shown> = Mutex::new(Shown {
    here: None,
    elsewhere: None,
    titled: None,
});

/// Updates local playback display state; call while holding the player lock to preserve ordering.
pub(super) fn show_playing(app: &AppHandle, playing: bool, media: Option<&PlaybackMedia>) {
    let track = playing.then(|| media.map(track_name).unwrap_or_default());
    show(app, |shown| shown.here = track);
}

/// Updates remote playback display state, or clears it (`None`) when controls return to this device.
pub(super) fn show_playing_elsewhere(app: &AppHandle, remote: Option<&Remote>) {
    let track = remote.map(|remote| remote.playing.then(|| track_name(&remote.media)));
    show(app, |shown| shown.elsewhere = track);
}

/// Synchronizes taskbar buttons, tray play/pause item, and window title with the active track.
fn show(app: &AppHandle, change: impl FnOnce(&mut Shown)) {
    let mut shown = SHOWN.lock().expect("no holder panics");
    change(&mut shown);
    let track = shown
        .elsewhere
        .clone()
        .unwrap_or_else(|| shown.here.clone());
    let playing = track.is_some();
    if playing != controls::playing() {
        update_taskbar_button(playing);
        tray::show_playing(app, playing);
    }
    if track != shown.titled
        && let Some(window) = app.get_webview_window("main")
    {
        let name = app
            .config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .map_or("Streamist", |window| &window.title);
        match window.set_title(&window_title(track.as_deref(), name)) {
            Ok(()) => {
                shown.titled = track;
            }
            Err(error) => {
                log::warn!("the window could not take its title: {error}");
            }
        }
    }
}

fn track_name(media: &PlaybackMedia) -> String {
    [&media.title, &media.artist]
        .into_iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

/// Formats the window title with the track first so it remains visible in truncated taskbar labels.
fn window_title(track: Option<&str>, app: &str) -> String {
    match track {
        Some(track) if !track.is_empty() => format!("{track} · {app}"),
        _ => app.to_owned(),
    }
}

/// Updates native UI controls (tray menu and taskbar tooltips) to match `language`.
pub(super) fn speak(app: &AppHandle, language: &str) {
    if locale::set(language) {
        let translated = app.clone();
        let _ = app.run_on_main_thread(move || {
            tray::translate(&translated);
            update_taskbar_button(controls::playing());
        });
    }
}

/// Playback control helpers used by the system tray menu.
pub mod controls {
    use std::sync::atomic::Ordering;

    use super::{AppHandle, SystemControl, TASKBAR_PLAYING, obey, session};

    /// Returns whether the currently displayed playback target (local or remote) is playing.
    pub fn playing() -> bool {
        TASKBAR_PLAYING.load(Ordering::Acquire)
    }

    pub fn play(app: &AppHandle) {
        obey(app, SystemControl::Play);
    }

    pub fn pause(app: &AppHandle) {
        obey(app, SystemControl::Pause);
    }

    pub fn previous() {
        session::tell("playback://previous", ());
    }

    pub fn next() {
        session::tell("playback://next", ());
    }
}

/// Publishes the current player snapshot to the playback session and updates taskbar/tray state.
pub(super) fn publish_state(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let manager = app.state::<PlaybackManager>();
        let snapshot = manager.with_player(|player| {
            let snapshot = player.snapshot()?;
            show_playing(&app, snapshot.playing, player.media());
            Ok(snapshot)
        });
        if let Ok(snapshot) = snapshot {
            session::tell("playback://state", snapshot);
        }
    });
}

/// Tracks intended play/pause state across Windows `MediaPlayer`'s asynchronous state transitions
/// (e.g., `Pause` briefly reports `Playing`, and `Play` transitions through `Opening`/`Paused`).
#[derive(Default)]
pub(super) struct Transport {
    playing: bool,
    /// `true` while waiting for `MediaPlayer` to reach the requested `playing` state.
    pending: bool,
}

impl Transport {
    pub(super) fn expect(&mut self, playing: bool) {
        self.playing = playing;
        self.pending = true;
    }

    /// Clears pending play state after a media failure so `Opening` does not stay stuck as playing.
    pub(super) fn give_up(&mut self) {
        self.playing = false;
        self.pending = false;
    }

    pub(super) fn playing(&mut self, state: MediaPlaybackState) -> bool {
        let sounds = state == MediaPlaybackState::Playing;
        if self.pending {
            self.pending = sounds != self.playing;
        } else if state != MediaPlaybackState::Opening && state != MediaPlaybackState::Buffering {
            self.playing = sounds;
        }
        self.playing
    }
}

#[cfg(test)]
mod tests {
    use super::{MediaPlaybackState as State, Transport, window_title};

    #[test]
    fn the_window_is_named_after_what_plays() {
        assert_eq!(
            window_title(Some("Song · Artist"), "Streamist"),
            "Song · Artist · Streamist"
        );
        assert_eq!(window_title(Some(""), "Streamist"), "Streamist");
        assert_eq!(window_title(None, "Streamist"), "Streamist");
    }

    #[test]
    fn a_start_counts_as_playing_while_windows_opens_the_source() {
        let mut transport = Transport::default();
        transport.expect(true);
        for state in [State::None, State::Opening, State::Paused, State::Playing] {
            assert!(transport.playing(state), "{state:?}");
        }
        // Buffering keeps `playing == true`, then pausing ends it.
        assert!(transport.playing(State::Buffering));
        assert!(!transport.playing(State::Paused));
    }

    #[test]
    fn a_pause_counts_at_once_and_what_windows_does_later_too() {
        let mut transport = Transport::default();
        transport.expect(true);
        assert!(transport.playing(State::Playing));
        transport.expect(false);
        assert!(!transport.playing(State::Playing));
        assert!(!transport.playing(State::Paused));
        assert!(transport.playing(State::Playing));
    }

    #[test]
    fn a_source_that_cannot_play_does_not_count_as_playing() {
        let mut transport = Transport::default();
        transport.expect(true);
        assert!(transport.playing(State::Opening));
        transport.give_up();
        assert!(!transport.playing(State::Opening));
        assert!(!transport.playing(State::None));
    }
}
