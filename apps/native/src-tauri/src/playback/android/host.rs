use std::sync::{Arc, Mutex, OnceLock};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::{
    auth::accounts::{Accounts, OWNER_PROFILE, Scope},
    backend::Backend,
    media_store::MediaStore,
};

use super::{
    super::{
        PlaybackError, PlaybackMedia,
        requests::{ForwardControls, Load, Prefetch, Remote, SetNext, authorize, prefetch, read},
        session,
    },
    media_files, service,
};

/// The app whose pages hear of the session, once it has had a window.
static PAGES: OnceLock<AppHandle> = OnceLock::new();

/// What the session runs in, with or without a window.
#[derive(Clone)]
struct Host(Arc<Inner>);

struct Inner {
    accounts: Accounts,
    media: MediaStore,
    /// The scope of the media that the service has loaded.
    loaded: Mutex<Option<Scope>>,
}

/// Starts the session for the app's window, whose page opens it.
pub fn start_with_window(app: &AppHandle, backend: &Backend) -> Result<(), String> {
    let _ = PAGES.set(app.clone());
    start(backend)
}

/// Starts the session for a service that Android started by itself. It goes on with what the app
/// played last, as no page tells it.
pub(super) fn start_without_window(backend: &Backend) -> Result<(), String> {
    start(backend)?;
    // It may run already, with nothing open since the user closed the app.
    if no_window() {
        session::resume();
    }
    Ok(())
}

/// Starts the session, unless it runs already.
fn start(backend: &Backend) -> Result<(), String> {
    media_files::provide(backend.media.clone());
    let host = Host(Arc::new(Inner {
        accounts: backend.accounts.clone(),
        media: backend.media.clone(),
        loaded: Mutex::new(None),
    }));
    session::start(host, backend).map(|_| ())
}

fn no_window() -> bool {
    PAGES
        .get()
        .is_none_or(|app| app.webview_windows().is_empty())
}

/// The media as the service plays it. It reads files of the server from the media store, so their
/// addresses also say which account and profile they are read for.
fn scoped(media: PlaybackMedia, scope: &Scope) -> PlaybackMedia {
    let address = |source: String| {
        if !scope.auth.valid_media(&source) {
            return source;
        }
        let profile = scope.profile.as_deref().unwrap_or(OWNER_PROFILE);
        format!("{source}#{}/{profile}", scope.account().id)
    };
    PlaybackMedia {
        source: address(media.source),
        artwork: media.artwork.map(address),
        ..media
    }
}

#[derive(Deserialize)]
struct UpdateMetadata {
    account: String,
    profile: String,
    media: PlaybackMedia,
}

impl session::App for Host {
    async fn invoke(&self, command: String, args: Value) -> Result<Value, PlaybackError> {
        let Inner {
            accounts,
            media: store,
            loaded,
        } = &*self.0;
        let set_loaded = |scope| *loaded.lock().expect("no holder panics") = scope;
        let (command, args) = match command.as_str() {
            "playback_load" => {
                let Load {
                    account,
                    profile,
                    media,
                    position_seconds,
                } = read(args)?;
                let scope = authorize(accounts, &account, &profile, &media)?;
                let media = scoped(media, &scope);
                set_loaded(Some(scope));
                let args = json!({ "media": media, "positionSeconds": position_seconds });
                ("load", args)
            }
            "playback_set_next" => {
                let SetNext { next } = read(args)?;
                let media = match next {
                    None => None,
                    Some(next) => {
                        let scope = authorize(accounts, &next.account, &next.profile, &next.media)?;
                        let media = scoped(next.media, &scope);
                        // The service may have resumed the current track by itself.
                        set_loaded(Some(scope));
                        Some(media)
                    }
                };
                ("setNext", json!({ "media": media }))
            }
            "playback_update_metadata" => {
                let UpdateMetadata {
                    account,
                    profile,
                    media,
                } = read(args)?;
                let scope = authorize(accounts, &account, &profile, &media)?;
                ("updateMetadata", json!({ "media": scoped(media, &scope) }))
            }
            "playback_prefetch" => {
                let Prefetch {
                    account,
                    profile,
                    media,
                } = read(args)?;
                prefetch(accounts, store, account, profile, media)?;
                return Ok(Value::Null);
            }
            "playback_clear" => {
                set_loaded(None);
                store.prefetch(Vec::new());
                ("clear", args)
            }
            "playback_forward_controls" => {
                let ForwardControls { forward, remote } = read(args)?;
                let remote = match remote {
                    None => Value::Null,
                    Some(remote) => {
                        let Remote {
                            account,
                            profile,
                            media,
                            position_ms,
                            anchor_at,
                            playing,
                            device_id,
                            device,
                            kind,
                            volume,
                        } = remote;
                        let scope = authorize(accounts, &account, &profile, &media)?;
                        json!({
                            "media": scoped(media, &scope),
                            "positionMs": position_ms,
                            "anchorAt": anchor_at,
                            "playing": playing,
                            "deviceId": device_id,
                            "device": device,
                            "kind": kind,
                            "volume": volume,
                        })
                    }
                };
                ("attach", json!({ "forward": forward, "remote": remote }))
            }
            "playback_offer_outputs" => ("offer", args),
            "playback_end" => ("end", args),
            "playback_state" => ("state", args),
            "playback_play" => ("play", args),
            "playback_pause" => ("pause", args),
            "playback_seek" => ("seek", args),
            "playback_set_volume" => ("setVolume", args),
            _ => {
                let message = format!("unknown command {command}");
                return Err(PlaybackError::Native(message));
            }
        };
        let account = loaded
            .lock()
            .expect("no holder panics")
            .as_ref()
            .map(|scope| scope.account().id.clone());
        service::run(command, account.as_deref(), &args)
            .await
            .map_err(PlaybackError::Native)
    }

    fn publish(&self, message: String) -> bool {
        PAGES
            .get()
            .is_some_and(|app| session::App::publish(app, message))
    }

    fn resumes(&self) -> bool {
        no_window()
    }
}
