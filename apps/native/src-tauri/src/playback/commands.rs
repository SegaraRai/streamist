//! The commands of the native player, which the session gives it.

#[cfg(target_os = "windows")]
use std::time::Duration;

use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use tauri::{AppHandle, Manager};
#[cfg(target_os = "android")]
use tauri_plugin_streamist_playback::StreamistPlaybackExt;

use crate::{
    auth::accounts::{Accounts, Scope},
    media_store::{MediaRef, MediaStore},
};

#[cfg(target_os = "android")]
use super::android::{
    AttachPayload, LoadPayload, MetadataPayload, NextPayload, SeekPayload, StatePayload,
    VolumePayload, event_channel, scoped,
};
use super::{
    ComingMedia, NextMedia, PlaybackError, PlaybackManager, PlaybackMedia, PlaybackSnapshot,
};
#[cfg(target_os = "windows")]
use super::{
    artwork::show_artwork_later, taskbar::update_taskbar_button, windows_player::TrackFile,
};

async fn state(
    app: &AppHandle,
    manager: &PlaybackManager,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let loaded = manager.loaded();
        app.streamist_playback()
            .run(
                "state",
                StatePayload {
                    account: loaded.as_ref().map(|scope| scope.account().id.as_str()),
                },
            )
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| player.snapshot())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Load {
    account: String,
    profile: String,
    media: PlaybackMedia,
    position_seconds: f64,
}

#[derive(Deserialize)]
struct SetNext {
    next: Option<NextMedia>,
}

#[derive(Deserialize)]
struct Prefetch {
    account: String,
    profile: String,
    media: Vec<ComingMedia>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seek {
    position_seconds: f64,
}

#[derive(Deserialize)]
struct UpdateMetadata {
    media: PlaybackMedia,
}

#[derive(Deserialize)]
struct SetVolume {
    volume: f64,
}

#[derive(Deserialize)]
struct ForwardControls {
    forward: bool,
}

/// Runs a command of `NativePlaybackBackend`. All but two answer with how the player stands then.
pub(super) async fn run(
    app: &AppHandle,
    command: &str,
    args: Value,
) -> Result<Value, PlaybackError> {
    fn read<T: DeserializeOwned>(args: Value) -> Result<T, PlaybackError> {
        serde_json::from_value(args).map_err(|error| PlaybackError::Native(error.to_string()))
    }
    let manager = &*app.state::<PlaybackManager>();
    let accounts = &*app.state::<Accounts>();
    let store = &*app.state::<MediaStore>();
    let snapshot = match command {
        "playback_state" => state(app, manager).await,
        "playback_load" => {
            let Load {
                account,
                profile,
                media,
                position_seconds,
            } = read(args)?;
            load(
                app,
                manager,
                accounts,
                account,
                profile,
                media,
                position_seconds,
            )
            .await
        }
        "playback_set_next" => {
            let SetNext { next } = read(args)?;
            set_next(app, manager, accounts, next).await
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
        "playback_play" => play(app, manager).await,
        "playback_pause" => pause(app, manager),
        "playback_seek" => {
            let Seek { position_seconds } = read(args)?;
            seek(app, manager, position_seconds)
        }
        "playback_update_metadata" => {
            let UpdateMetadata { media } = read(args)?;
            update_metadata(app, manager, media)
        }
        "playback_set_volume" => {
            let SetVolume { volume } = read(args)?;
            set_volume(app, manager, volume)
        }
        "playback_forward_controls" => {
            let ForwardControls { forward } = read(args)?;
            forward_controls(app, manager, forward)?;
            return Ok(Value::Null);
        }
        "playback_clear" => clear(app, manager, store),
        _ => Err(PlaybackError::Native(format!("unknown command {command}"))),
    }?;
    serde_json::to_value(snapshot).map_err(|error| PlaybackError::Native(error.to_string()))
}

/// The scope to play media with.
fn authorize(
    accounts: &Accounts,
    account: &str,
    profile: &str,
    media: &PlaybackMedia,
) -> Result<Scope, PlaybackError> {
    let auth = accounts
        .scope(account, profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    if !auth.auth.valid_media(&media.source) {
        return Err(PlaybackError::Native(
            "Media belongs to another server".into(),
        ));
    }
    Ok(auth)
}

/// Opens the file of a track, which begins to arrive if it is not on this device.
#[cfg(target_os = "windows")]
async fn open_file(
    app: &AppHandle,
    account: &str,
    profile: &str,
    media: &PlaybackMedia,
) -> Result<TrackFile, PlaybackError> {
    /// How long to wait for the size of a file whose size the page does not know.
    const WAIT: Duration = Duration::from_secs(20);

    let native = |error: String| PlaybackError::Native(error);
    let path = url::Url::parse(&media.source).map_err(|error| native(error.to_string()))?;
    let file = MediaRef::new(account, profile, path.path())
        .ok_or_else(|| native("The media is no media file".into()))?;
    let reader = app.state::<MediaStore>().open(file);
    let known = reader.size(Duration::ZERO).ok().flatten();
    if let Some(size) = known.or(media.byte_size) {
        return Ok((reader, size));
    }
    let waiting = reader.clone();
    let size = tauri::async_runtime::spawn_blocking(move || waiting.size(WAIT))
        .await
        .map_err(|error| native(error.to_string()))?
        .map_err(|error| native(error.to_string()))?
        .ok_or_else(|| native("The media file does not arrive".into()))?;
    Ok((reader, size))
}

async fn load(
    app: &AppHandle,
    manager: &PlaybackManager,
    accounts: &Accounts,
    account: String,
    profile: String,
    media: PlaybackMedia,
    position_seconds: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let auth = authorize(accounts, &account, &profile, &media)?;
    #[cfg(target_os = "windows")]
    let file = open_file(app, &account, &profile, &media).await?;
    #[cfg(target_os = "android")]
    {
        manager.set_loaded(Some(auth.clone()));
        app.streamist_playback()
            .run(
                "load",
                LoadPayload {
                    media: scoped(media, &auth),
                    account: &auth.account().id,
                    position_seconds,
                },
            )
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        manager.set_loaded(Some(auth.clone()));
        let snapshot = manager.with_player(|player| {
            #[cfg(target_os = "windows")]
            player.load(media.clone(), position_seconds, file)?;
            #[cfg(not(target_os = "windows"))]
            player.load(media, position_seconds)?;
            let snapshot = player.snapshot()?;
            #[cfg(target_os = "windows")]
            update_taskbar_button(snapshot.playing);
            Ok(snapshot)
        })?;
        // Artwork that needs no fetch is shown at once, and only for the track that is loaded.
        #[cfg(target_os = "windows")]
        show_artwork_later(app, auth, &media);
        let _ = app;
        Ok(snapshot)
    }
}

/// Has media follow the loaded one without a gap, or nothing.
async fn set_next(
    app: &AppHandle,
    manager: &PlaybackManager,
    accounts: &Accounts,
    next: Option<NextMedia>,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(any(target_os = "windows", target_os = "android"))]
    let mut reserved = None;
    if let Some(NextMedia {
        account,
        profile,
        media,
    }) = &next
    {
        let auth = authorize(accounts, account, profile, media)?;
        #[cfg(target_os = "windows")]
        {
            let file = open_file(app, account, profile, media).await?;
            reserved = Some((media.clone(), auth, file));
        }
        #[cfg(target_os = "android")]
        {
            reserved = Some(scoped(media.clone(), &auth));
            // The service may have resumed the current track before the app was open.
            if manager.loaded().is_none() {
                manager.set_loaded(Some(auth));
            }
        }
        #[cfg(not(any(target_os = "windows", target_os = "android")))]
        let _ = auth;
    }
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("setNext", NextPayload { media: reserved })
            .map_err(PlaybackError::Native)
    }
    #[cfg(target_os = "windows")]
    {
        let (artwork, next) = reserved
            .map(|(media, auth, file)| ((auth, media.clone()), (media, file)))
            .unzip();
        let snapshot = manager.with_player(|player| {
            player.set_next(next)?;
            player.snapshot()
        })?;
        if let Some((auth, media)) = artwork {
            show_artwork_later(app, auth, &media);
        }
        Ok(snapshot)
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        manager.with_player(|player| {
            player.set_next(next.map(|next| next.media))?;
            player.snapshot()
        })
    }
}

/// Has the media store fetch what may play soon, in order, in place of what it was told before.
fn prefetch(
    accounts: &Accounts,
    store: &MediaStore,
    account: String,
    profile: String,
    media: Vec<ComingMedia>,
) -> Result<(), PlaybackError> {
    let scope = accounts
        .scope(&account, &profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    let files = media.into_iter().filter_map(|media| {
        // Saved music may have the address of its file.
        let url = url::Url::parse(&media.source).ok()?;
        let file = MediaRef::new(&account, &profile, url.path())?;
        let valid = scope.auth.valid_media(&media.source);
        valid.then_some((file, media.byte_size))
    });
    store.prefetch(files.collect());
    Ok(())
}

async fn play(
    app: &AppHandle,
    manager: &PlaybackManager,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("play", ())
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| {
            player.play()?;
            #[cfg(target_os = "windows")]
            update_taskbar_button(true);
            player.snapshot()
        })
    }
}

fn pause(app: &AppHandle, manager: &PlaybackManager) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("pause", ())
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| {
            player.pause()?;
            #[cfg(target_os = "windows")]
            update_taskbar_button(false);
            player.snapshot()
        })
    }
}

fn seek(
    app: &AppHandle,
    manager: &PlaybackManager,
    position_seconds: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("seek", SeekPayload { position_seconds })
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| {
            player.seek(position_seconds)?;
            player.snapshot()
        })
    }
}

/// Takes new metadata or gain for the loaded or the reserved track, without loading it again.
fn update_metadata(
    app: &AppHandle,
    manager: &PlaybackManager,
    media: PlaybackMedia,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let media = match manager.loaded() {
            Some(scope) => scoped(media, &scope),
            None => media,
        };
        app.streamist_playback()
            .run("updateMetadata", MetadataPayload { media })
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        #[cfg(target_os = "windows")]
        if let Some(auth) = manager.loaded() {
            show_artwork_later(app, auth, &media);
        }
        let _ = app;
        manager.with_player(|player| {
            player.update_metadata(&media)?;
            player.snapshot()
        })
    }
}

/// Has the system's controls ask the page, because another device plays, or act on the player.
fn forward_controls(
    app: &AppHandle,
    manager: &PlaybackManager,
    forward: bool,
) -> Result<(), PlaybackError> {
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        manager.forward_controls(forward);
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run::<serde_json::Value>(
                "attach",
                AttachPayload {
                    forward,
                    events: event_channel(),
                },
            )
            .map(|_| ())
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    {
        let _ = (app, manager, forward);
        Ok(())
    }
}

fn set_volume(
    app: &AppHandle,
    manager: &PlaybackManager,
    volume: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("setVolume", VolumePayload { volume })
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| {
            player.set_volume(volume)?;
            player.snapshot()
        })
    }
}

fn clear(
    app: &AppHandle,
    manager: &PlaybackManager,
    store: &MediaStore,
) -> Result<PlaybackSnapshot, PlaybackError> {
    manager.set_loaded(None);
    store.prefetch(Vec::new());
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("clear", ())
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| {
            player.clear()?;
            #[cfg(target_os = "windows")]
            update_taskbar_button(false);
            player.snapshot()
        })
    }
}
