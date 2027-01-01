use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use crate::{
    auth::accounts::{Accounts, OWNER_PROFILE, Scope, scope_path},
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

/// Tauri app handle used to forward playback session events to web pages once a window exists.
static PAGES: OnceLock<AppHandle> = OnceLock::new();

/// Android playback session host usable both with and without a Tauri window.
#[derive(Clone)]
struct Host(Arc<Inner>);

struct Inner {
    accounts: Accounts,
    media: MediaStore,
    /// Account/profile scope of the media currently loaded in the Android service.
    loaded: Mutex<Option<Scope>>,
}

/// Starts the playback session when launched with a Tauri window.
pub fn start_with_window(app: &AppHandle, backend: &Backend) -> Result<(), String> {
    let _ = PAGES.set(app.clone());
    start(backend)
}

/// Starts the playback session when Android starts the media service headless, resuming the last
/// active playback context because no web page is open.
pub(super) fn start_without_window(backend: &Backend) -> Result<(), String> {
    start(backend)?;
    // The session may already be running without an open window after the user closed the app.
    if no_window() {
        session::resume();
    }
    Ok(())
}

/// Initializes the playback session if not already running.
fn start(backend: &Backend) -> Result<(), String> {
    media_files::provide(backend.media.clone());
    let host = Host(Arc::new(Inner {
        accounts: backend.accounts.clone(),
        media: backend.media.clone(),
        loaded: Mutex::new(None),
    }));
    session::start(host, backend).map(|_| ())
}

/// Sends `event` to the open web pages, if any.
pub(super) fn tell_pages(event: &str) {
    if let Some(app) = PAGES.get() {
        let _ = app.emit(event, ());
    }
}

fn no_window() -> bool {
    PAGES
        .get()
        .is_none_or(|app| app.webview_windows().is_empty())
}

/// Media as the Kotlin media service receives it.
#[derive(Serialize)]
struct ScopedMedia {
    #[serde(flatten)]
    media: PlaybackMedia,
    /// Path of the album's page, which a tap on the media notification opens.
    page: Option<String>,
}

/// Attaches `#{account}/{profile}` fragment routing to media URLs so the Kotlin media service can
/// open them through `MediaStore`, and adds the album's page.
fn scoped(media: PlaybackMedia, scope: &Scope) -> ScopedMedia {
    let address = |source: String| {
        if !scope.auth.valid_media(&source) {
            return source;
        }
        let profile = scope.profile.as_deref().unwrap_or(OWNER_PROFILE);
        format!("{source}#{}/{profile}", scope.account().id)
    };
    let page = media
        .album_id
        .as_deref()
        .filter(|id| {
            id.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
        .map(|id| {
            let library = scope_path(&scope.account().id, scope.profile.as_deref());
            format!("{library}/albums/{id}")
        });
    ScopedMedia {
        media: PlaybackMedia {
            source: address(media.source),
            artwork: media.artwork.map(address),
            ..media
        },
        page,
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
                        // Update the loaded scope in case the service resumed the current track directly.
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
