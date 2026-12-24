//! The player's session: which tracks play, on which device, and what the account's hub and
//! history hear of it. It is the same TypeScript that plays in a browser
//! (`apps/web/src/lib/playback/host/runtime`), run here so that it needs no page: pages tell it
//! what the user does and show what it answers.

mod functions;
mod runtime;

use std::sync::OnceLock;

use serde::Serialize;
use tokio::sync::mpsc;

#[cfg(target_os = "android")]
pub use functions::App;
pub use runtime::start;

/// What the session hears, as JSON; there is one session, as there is one player.
static EVENTS: OnceLock<mpsc::UnboundedSender<String>> = OnceLock::new();

/// One of `HostEvent` in `runtime/bridge.ts`.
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

/// Tells an event of the native player.
pub(super) fn tell(event: &str, payload: impl Serialize) {
    send(&Event::Player { event, payload });
}

/// Tells that the library kept for a profile is a newer one.
pub fn library_changed(account: &str, profile: &str) {
    send(&Event::<()>::Library { account, profile });
}

/// Tells how the device is connected now, as `ConnectionInfo` in `runtime/bridge.ts`.
#[cfg(target_os = "android")]
pub(super) fn network_changed(network: serde_json::Value) {
    send(&Event::Network { network });
}

/// Has the session go on with what the app played last, without a page.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(super) fn resume() {
    send(&Event::<()>::Resume);
}

/// Tells that the user closed the app, which may be to stop the music too.
#[cfg(target_os = "android")]
pub(super) fn closed() {
    send(&Event::<()>::Closed);
}

/// The language of the page that an `OpenMessage` comes from.
#[cfg(target_os = "windows")]
pub fn language_of(opening: &serde_json::Value) -> Option<&str> {
    opening["user"]["locale"].as_str()
}

/// Passes on what a page says; one of `PageMessage` in `host/protocol.ts`.
#[tauri::command]
pub fn playback_session(app: tauri::AppHandle, message: serde_json::Value) {
    #[cfg(target_os = "windows")]
    if message["type"] == "open"
        && let Some(language) = language_of(&message)
        && crate::locale::set(language)
    {
        crate::closing::tray::translate(&app);
    }
    let _ = app;
    send(&Event::Page { message });
}
