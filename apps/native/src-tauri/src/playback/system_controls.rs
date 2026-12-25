//! What the system's own controls do: the media controls, the media keys and the taskbar.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use windows::Media::Playback::MediaPlaybackState;

use crate::{closing::tray, locale};

use super::{
    PlaybackManager, session,
    taskbar::{TASKBAR_PLAYING, update_taskbar_button},
};

#[derive(Clone, Copy)]
pub(super) enum SystemControl {
    Play,
    Pause,
    Seek(f64),
}

/// Does what the system's controls ask for: at once with this device's player, or by asking the
/// page while another device plays. It leaves the calling thread first, as the events of the
/// player may come while it is locked.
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
                // It is a position in the track that the system shows, not in the one that plays.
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
            show_playing(&app, snapshot.playing);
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

/// What plays, here and on the device that the controls show in place of this one. Both are told
/// of from several threads, so neither may stand for the other.
struct Shown {
    here: bool,
    elsewhere: Option<bool>,
}

static SHOWN: Mutex<Shown> = Mutex::new(Shown {
    here: false,
    elsewhere: None,
});

/// Takes whether this device's player plays. To be called while the player is locked, so that the
/// last to tell is right.
pub(super) fn show_playing(app: &AppHandle, playing: bool) {
    show(app, |shown| shown.here = playing);
}

/// Takes whether another device plays what the controls show, or that they show this one.
pub(super) fn show_playing_elsewhere(app: &AppHandle, playing: Option<bool>) {
    show(app, |shown| shown.elsewhere = playing);
}

/// Has the taskbar and the notification area offer to pause while music plays, and otherwise to
/// play.
fn show(app: &AppHandle, change: impl FnOnce(&mut Shown)) {
    let mut shown = SHOWN.lock().expect("no holder panics");
    change(&mut shown);
    let playing = shown.elsewhere.unwrap_or(shown.here);
    if playing != controls::playing() {
        update_taskbar_button(playing);
        tray::show_playing(app, playing);
    }
}

/// Has them speak an account's language.
pub(super) fn speak(app: &AppHandle, language: &str) {
    if locale::set(language) {
        let translated = app.clone();
        let _ = app.run_on_main_thread(move || {
            tray::translate(&translated);
            update_taskbar_button(controls::playing());
        });
    }
}

/// The controls of the notification area.
pub mod controls {
    use std::sync::atomic::Ordering;

    use super::{AppHandle, SystemControl, TASKBAR_PLAYING, obey, session};

    /// Whether what the controls show plays, here or on another device.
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

/// Tells the page, and the taskbar, how the player stands now.
pub(super) fn publish_state(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let manager = app.state::<PlaybackManager>();
        let snapshot = manager.with_player(|player| {
            let snapshot = player.snapshot()?;
            show_playing(&app, snapshot.playing);
            Ok(snapshot)
        });
        if let Ok(snapshot) = snapshot {
            session::tell("playback://state", snapshot);
        }
    });
}

/// Whether the player plays, as it was last told to. Windows gets there in steps: right after
/// `Pause` it still says that it plays, and after `Play` it first opens the source and pauses.
#[derive(Default)]
pub(super) struct Transport {
    playing: bool,
    /// Whether Windows has yet to get there.
    pending: bool,
}

impl Transport {
    pub(super) fn expect(&mut self, playing: bool) {
        self.playing = playing;
        self.pending = true;
    }

    /// The source cannot be played, which Windows may go on opening forever.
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
    use super::{MediaPlaybackState as State, Transport};

    #[test]
    fn a_start_counts_as_playing_while_windows_opens_the_source() {
        let mut transport = Transport::default();
        transport.expect(true);
        for state in [State::None, State::Opening, State::Paused, State::Playing] {
            assert!(transport.playing(state), "{state:?}");
        }
        // It stalls, then ends.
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
