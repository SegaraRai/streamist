//! Runs the session's requests on the player of this process.

#[cfg(target_os = "windows")]
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{auth::accounts::Accounts, media_store::MediaStore};

use super::{
    NextMedia, PlaybackError, PlaybackManager, PlaybackMedia, PlaybackSnapshot,
    requests::{ForwardControls, Load, Prefetch, Remote, SetNext, authorize, prefetch, read},
};
#[cfg(target_os = "windows")]
use super::{
    artwork::show_artwork_later,
    system_controls::{show_playing, show_playing_elsewhere, speak},
    windows_player::TrackFile,
};

async fn state(
    app: &AppHandle,
    manager: &PlaybackManager,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let _ = app;
    manager.with_player(|player| player.snapshot())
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

/// Runs a command of `NativePlaybackBackend`. All but two answer with how the player stands then.
pub(super) async fn run(
    app: &AppHandle,
    command: &str,
    args: Value,
) -> Result<Value, PlaybackError> {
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
            let ForwardControls { forward, remote } = read(args)?;
            forward_controls(app, manager, accounts, forward, remote)?;
            return Ok(Value::Null);
        }
        // The controls of Windows have no list of outputs that an app could add to.
        "playback_offer_outputs" => return Ok(Value::Null),
        "playback_clear" => clear(app, manager, store),
        _ => Err(PlaybackError::Native(format!("unknown command {command}"))),
    }?;
    serde_json::to_value(snapshot).map_err(|error| PlaybackError::Native(error.to_string()))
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
    let file = crate::media_store::MediaRef::new(account, profile, path.path())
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
    #[cfg(target_os = "windows")]
    if let Some(language) = &media.locale {
        speak(app, language);
    }
    manager.set_loaded(Some(auth.clone()));
    let snapshot = manager.with_player(|player| {
        #[cfg(target_os = "windows")]
        player.load(media.clone(), position_seconds, file)?;
        #[cfg(not(target_os = "windows"))]
        player.load(media, position_seconds)?;
        let snapshot = player.snapshot()?;
        #[cfg(target_os = "windows")]
        show_playing(app, snapshot.playing, player.media());
        Ok(snapshot)
    })?;
    // Artwork that needs no fetch is shown at once, and only for the track that is loaded.
    #[cfg(target_os = "windows")]
    show_artwork_later(app, auth, &media);
    let _ = app;
    Ok(snapshot)
}

/// Has media follow the loaded one without a gap, or nothing.
async fn set_next(
    app: &AppHandle,
    manager: &PlaybackManager,
    accounts: &Accounts,
    next: Option<NextMedia>,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "windows")]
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
        #[cfg(not(target_os = "windows"))]
        let _ = auth;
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
    #[cfg(not(target_os = "windows"))]
    {
        manager.with_player(|player| {
            player.set_next(next.map(|next| next.media))?;
            player.snapshot()
        })
    }
}

async fn play(
    app: &AppHandle,
    manager: &PlaybackManager,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let _ = app;
    manager.with_player(|player| {
        player.play()?;
        #[cfg(target_os = "windows")]
        show_playing(app, true, player.media());
        player.snapshot()
    })
}

fn pause(app: &AppHandle, manager: &PlaybackManager) -> Result<PlaybackSnapshot, PlaybackError> {
    let _ = app;
    manager.with_player(|player| {
        player.pause()?;
        #[cfg(target_os = "windows")]
        show_playing(app, false, player.media());
        player.snapshot()
    })
}

fn seek(
    app: &AppHandle,
    manager: &PlaybackManager,
    position_seconds: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let _ = app;
    manager.with_player(|player| {
        player.seek(position_seconds)?;
        player.snapshot()
    })
}

/// Takes new metadata or gain for the loaded or the reserved track, without loading it again.
fn update_metadata(
    app: &AppHandle,
    manager: &PlaybackManager,
    media: PlaybackMedia,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "windows")]
    if let Some(auth) = manager.loaded() {
        show_artwork_later(app, auth, &media);
    }
    let _ = app;
    manager.with_player(|player| {
        player.update_metadata(&media)?;
        let snapshot = player.snapshot()?;
        #[cfg(target_os = "windows")]
        show_playing(app, snapshot.playing, player.media());
        Ok(snapshot)
    })
}

/// Has the system's controls ask the session, because another device plays, and show what plays
/// there; or has them act on the player.
fn forward_controls(
    app: &AppHandle,
    manager: &PlaybackManager,
    accounts: &Accounts,
    forward: bool,
    remote: Option<Remote>,
) -> Result<(), PlaybackError> {
    #[cfg(target_os = "windows")]
    {
        let scope = remote
            .as_ref()
            .map(|remote| authorize(accounts, &remote.account, &remote.profile, &remote.media))
            .transpose()?;
        manager.forward_controls(forward, remote.is_some());
        manager.with_player(|player| player.show_remote(remote.as_ref()))?;
        show_playing_elsewhere(app, remote.as_ref());
        if let Some((scope, remote)) = scope.zip(remote) {
            show_artwork_later(app, scope, &remote.media);
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, manager, accounts, forward, remote);
        Ok(())
    }
}

fn set_volume(
    app: &AppHandle,
    manager: &PlaybackManager,
    volume: f64,
) -> Result<PlaybackSnapshot, PlaybackError> {
    let _ = app;
    manager.with_player(|player| {
        player.set_volume(volume)?;
        player.snapshot()
    })
}

fn clear(
    app: &AppHandle,
    manager: &PlaybackManager,
    store: &MediaStore,
) -> Result<PlaybackSnapshot, PlaybackError> {
    manager.set_loaded(None);
    store.prefetch(Vec::new());
    let _ = app;
    manager.with_player(|player| {
        player.clear()?;
        #[cfg(target_os = "windows")]
        show_playing(app, false, player.media());
        player.snapshot()
    })
}
