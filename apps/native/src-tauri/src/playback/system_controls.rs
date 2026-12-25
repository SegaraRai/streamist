//! What the system's own controls do: the media controls, the media keys and the taskbar.

use tauri::{AppHandle, Manager};
use windows::Media::Playback::MediaPlaybackState;

use super::{PlaybackManager, PlaybackSnapshot, session, taskbar::show_taskbar_state};

#[derive(Clone, Copy)]
pub(super) enum SystemControl {
    Play,
    Pause,
    /// The taskbar has one button for both.
    Toggle,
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
            let shown = manager.remote_playing();
            match control {
                SystemControl::Toggle if shown == Some(true) => {
                    session::tell("playback://pause", ());
                }
                SystemControl::Play | SystemControl::Toggle => {
                    session::tell("playback://play", ());
                }
                SystemControl::Pause => {
                    session::tell("playback://pause", ());
                }
                SystemControl::Seek(seconds) if shown.is_some() => {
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
                SystemControl::Toggle if player.snapshot()?.playing => {
                    player.pause()?;
                }
                SystemControl::Toggle => {
                    player.play()?;
                }
                SystemControl::Seek(position_seconds) => {
                    player.seek(position_seconds)?;
                }
            }
            player.snapshot()
        });
        if let Ok(snapshot) = snapshot {
            let event = match control {
                SystemControl::Seek(_) => "playback://seeked",
                _ => "playback://state",
            };
            publish(&app, event, snapshot);
        }
    });
}

/// The controls of the notification area, which only know one button to play and to pause.
pub mod controls {
    use super::{AppHandle, SystemControl, obey, session};

    pub fn toggle(app: &AppHandle) {
        obey(app, SystemControl::Toggle);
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
        if let Ok(snapshot) = manager.with_player(|player| player.snapshot()) {
            publish(&app, "playback://state", snapshot);
        }
    });
}

fn publish(app: &AppHandle, event: &str, snapshot: PlaybackSnapshot) {
    // The taskbar shows the other device while that one plays.
    if !app.state::<PlaybackManager>().forwards_controls() {
        show_taskbar_state(snapshot.playing);
    }
    session::tell(event, snapshot);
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
