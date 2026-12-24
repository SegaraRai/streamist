#[cfg(target_os = "windows")]
use std::time::Duration;

use tauri::{AppHandle, Manager, State};
#[cfg(target_os = "android")]
use tauri_plugin_streamist_playback::StreamistPlaybackExt;

use crate::{
    auth::accounts::{Accounts, Scope},
    media_store::{MediaRef, MediaStore},
    offline::Offline,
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

#[tauri::command]
pub async fn playback_state(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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

/// The scope to play media with.
fn authorize(
    app: &AppHandle,
    accounts: &Accounts,
    account: &str,
    profile: &str,
    media: &PlaybackMedia,
) -> Result<Scope, PlaybackError> {
    let auth = accounts
        .scope(account, profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    // The media service plays saved music from its file.
    let saved = || app.state::<Offline>().owns(account, &media.source);
    if !auth.auth.valid_media(&media.source) && !saved() {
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

#[tauri::command]
pub async fn playback_load(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    media: PlaybackMedia,
    position_seconds: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let auth = authorize(&app, &accounts, &account, &profile, &media)?;
    #[cfg(target_os = "windows")]
    let file = open_file(&app, &account, &profile, &media).await?;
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
        show_artwork_later(&app, auth, &media);
        let _ = app;
        Ok(snapshot)
    }
}

/// Has media follow the loaded one without a gap, or nothing.
#[tauri::command]
pub async fn playback_set_next(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
    accounts: State<'_, Accounts>,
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
        let auth = authorize(&app, &accounts, account, profile, media)?;
        #[cfg(target_os = "windows")]
        {
            let file = open_file(&app, account, profile, media).await?;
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
            show_artwork_later(&app, auth, &media);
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
#[tauri::command]
pub async fn playback_prefetch(
    accounts: State<'_, Accounts>,
    store: State<'_, MediaStore>,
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

#[tauri::command]
pub async fn playback_play(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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

#[tauri::command]
pub fn playback_pause(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
) -> Result<PlaybackSnapshot, PlaybackError> {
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

#[tauri::command]
pub fn playback_seek(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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
#[tauri::command]
pub fn playback_update_metadata(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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
            show_artwork_later(&app, auth, &media);
        }
        let _ = app;
        manager.with_player(|player| {
            player.update_metadata(&media)?;
            player.snapshot()
        })
    }
}

/// Has the system's controls ask the page, because another device plays, or act on the player.
#[tauri::command]
pub fn playback_forward_controls(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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
                    events: event_channel(&app),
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

#[tauri::command]
pub fn playback_set_volume(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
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

#[tauri::command]
pub fn playback_clear(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
    store: State<'_, MediaStore>,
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
