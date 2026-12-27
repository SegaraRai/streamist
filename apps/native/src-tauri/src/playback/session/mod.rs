//! Manages the playback session: active tracks, target device, and synchronization with the
//! account's playback hub and play history. Runs the same TypeScript playback host used in the
//! browser (`packages/player/src/host`) inside the native process so playback continues without an
//! open page; pages send user commands and render its state updates.

mod functions;
mod runtime;

use std::sync::OnceLock;

use serde::Serialize;
use tokio::sync::mpsc;

#[cfg(target_os = "android")]
pub use functions::App;
pub use runtime::start;

/// JSON event channel feeding the singleton playback session.
static EVENTS: OnceLock<mpsc::UnboundedSender<String>> = OnceLock::new();

/// Serialized `HostEvent` variants matching `runtime/bridge.ts`.
#[derive(Serialize)]
#[serde(tag = "from", rename_all = "lowercase")]
enum Event<'a, T: Serialize> {
    Page {
        message: T,
    },
    Player {
        event: &'a str,
        payload: T,
    },
    Library {
        account: &'a str,
        profile: &'a str,
    },
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    Network {
        network: T,
    },
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    Resume,
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    Closed,
}

fn send<T: Serialize>(event: &Event<'_, T>) {
    if let Some(events) = EVENTS.get()
        && let Ok(event) = serde_json::to_string(event)
    {
        let _ = events.send(event);
    }
}

/// Sends a native player event to the playback session.
pub(super) fn tell(event: &str, payload: impl Serialize) {
    send(&Event::Player { event, payload });
}

/// Notifies the playback session that the cached library for `(account, profile)` updated.
pub fn library_changed(account: &str, profile: &str) {
    send(&Event::<()>::Library { account, profile });
}

/// Sends a network connectivity update (`ConnectionInfo` in `runtime/bridge.ts`) to the session.
#[cfg(target_os = "android")]
pub(super) fn network_changed(network: serde_json::Value) {
    send(&Event::Network { network });
}

/// Prompts the playback session to resume the last active context without an open web page.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(super) fn resume() {
    send(&Event::<()>::Resume);
}

/// Notifies the playback session that the user closed the app.
#[cfg(target_os = "android")]
pub(super) fn closed() {
    send(&Event::<()>::Closed);
}

/// Extracts the user's locale tag from a serialized `OpenMessage`.
#[cfg(target_os = "windows")]
pub fn language_of(opening: &serde_json::Value) -> Option<&str> {
    opening["user"]["locale"].as_str()
}

/// Forwards a `PageMessage` (from `packages/player/src/host/protocol.ts`) from a web page to the session.
#[tauri::command]
pub fn playback_session(app: tauri::AppHandle, message: serde_json::Value) {
    #[cfg(target_os = "windows")]
    if message["type"] == "open"
        && let Some(language) = language_of(&message)
    {
        super::system_controls::speak(&app, language);
    }
    let _ = app;
    send(&Event::Page { message });
}
