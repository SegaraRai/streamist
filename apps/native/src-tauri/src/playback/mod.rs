use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[cfg(target_os = "windows")]
use tauri::Emitter;
#[cfg(target_os = "android")]
use tauri_plugin_streamist_playback::StreamistPlaybackExt;

use crate::auth::accounts::{Accounts, Scope};
use crate::offline::Offline;

#[cfg(target_os = "windows")]
mod taskbar;
#[cfg(target_os = "windows")]
mod windows_media_stream;
#[cfg(target_os = "windows")]
mod windows_player;

#[cfg(target_os = "windows")]
pub use taskbar::{install_windows_media_controls, install_windows_taskbar_controls};
#[cfg(target_os = "windows")]
use taskbar::{set_taskbar_locale, update_taskbar_button};
#[cfg(target_os = "windows")]
use windows_player::PlatformPlayer;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackMedia {
    pub source: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork: Option<String>,
    pub media_type: Option<String>,
    pub byte_size: Option<u64>,
    pub duration_seconds: f64,
    pub locale: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSnapshot {
    source: Option<String>,
    position_seconds: f64,
    duration_seconds: f64,
    volume: f64,
    playing: bool,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum PlaybackError {
    #[cfg(not(any(target_os = "windows", target_os = "android")))]
    #[error("the playback engine is unavailable on this platform")]
    Unsupported,
    #[error("native playback failed: {0}")]
    Native(String),
}

impl Serialize for PlaybackError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

/// The player, and the scope of the media it has loaded. Playback keeps the account it was
/// loaded for: a page of another account controls it, but never re-authenticates it.
pub struct PlaybackManager {
    /// On Android the player lives in the Kotlin media service.
    #[cfg(not(target_os = "android"))]
    player: Mutex<PlatformPlayer>,
    loaded: Mutex<Option<Scope>>,
}

impl PlaybackManager {
    pub fn new() -> Self {
        Self {
            #[cfg(not(target_os = "android"))]
            player: Mutex::new(PlatformPlayer::new()),
            loaded: Mutex::new(None),
        }
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    fn loaded(&self) -> Option<Scope> {
        self.loaded.lock().ok()?.clone()
    }

    fn set_loaded(&self, scope: Option<Scope>) {
        if let Ok(mut loaded) = self.loaded.lock() {
            *loaded = scope;
        }
    }

    #[cfg(not(target_os = "android"))]
    fn with_player<T>(
        &self,
        operation: impl FnOnce(&mut PlatformPlayer) -> Result<T, PlaybackError>,
    ) -> Result<T, PlaybackError> {
        let mut player = self
            .player
            .lock()
            .map_err(|_| PlaybackError::Native("playback state lock was poisoned".into()))?;
        operation(&mut player)
    }
}

#[tauri::command]
pub async fn playback_state(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        if let Some(scope) = manager.loaded()
            && let Ok(access_token) = scope.auth.access_token().await
        {
            let account = scope.account();
            // Android plugin commands resolve JSON snapshots. Never deserialize `setToken` as
            // `()`: Tauri receives a JSObject, and that mismatch previously stopped state polling.
            app.streamist_playback()
                .run::<PlaybackSnapshot>(
                    "setToken",
                    TokenPayload {
                        access_token: &access_token,
                        origin: &account.origin,
                        account: &account.id,
                    },
                )
                .map_err(PlaybackError::Native)?;
        }
        app.streamist_playback()
            .run::<PlaybackSnapshot>("state", ())
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        manager.with_player(|player| player.snapshot())
    }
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
    let auth = accounts
        .scope(&account, &profile)
        .map_err(|error| PlaybackError::Native(error.to_string()))?;
    let saved = app.state::<Offline>().owns(&account, &media.source);
    if !auth.auth.valid_media(&media.source) && !saved {
        return Err(PlaybackError::Native(
            "Media belongs to another server".into(),
        ));
    }
    #[cfg(target_os = "windows")]
    let media_size = if media.source.starts_with("https://") {
        Some(if let Some(byte_size) = media.byte_size {
            byte_size
        } else {
            auth.media_size(&media.source)
                .await
                .map_err(|error| PlaybackError::Native(error.to_string()))?
        })
    } else {
        None
    };
    #[cfg(target_os = "android")]
    {
        let account = auth.account().clone();
        // A saved file plays without a connection, and so without a token.
        let access_token = match auth.auth.access_token().await {
            Err(_) if saved => String::new(),
            token => token.map_err(|error| PlaybackError::Native(error.to_string()))?,
        };
        manager.set_loaded(Some(auth));
        app.streamist_playback()
            .run(
                "load",
                LoadPayload {
                    media: &media,
                    access_token: &access_token,
                    origin: &account.origin,
                    account: &account.id,
                    position_seconds,
                },
            )
            .map_err(PlaybackError::Native)
    }
    #[cfg(not(target_os = "android"))]
    {
        #[cfg(target_os = "windows")]
        show_artwork_later(&app, auth.clone(), &media);
        let _ = app;
        manager.set_loaded(Some(auth.clone()));
        manager.with_player(|player| {
            #[cfg(target_os = "windows")]
            player.load(media, position_seconds, auth, media_size)?;
            #[cfg(not(target_os = "windows"))]
            player.load(media, position_seconds)?;
            #[cfg(target_os = "windows")]
            update_taskbar_button(false);
            player.snapshot()
        })
    }
}

#[tauri::command]
pub async fn playback_play(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let auth = manager
            .loaded()
            .ok_or_else(|| PlaybackError::Native("No playback account".into()))?;
        let account = auth.account();
        // Without a connection a saved file still plays; another one waits for `setToken`.
        let access_token = match auth.auth.access_token().await {
            Err(crate::auth::AuthError::Network(_)) => String::new(),
            token => token.map_err(|error| PlaybackError::Native(error.to_string()))?,
        };
        app.streamist_playback()
            .run(
                "play",
                TokenPayload {
                    access_token: &access_token,
                    origin: &account.origin,
                    account: &account.id,
                },
            )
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

/// Shows new metadata for the loaded track, such as changed artwork, without loading it again.
#[tauri::command]
pub fn playback_update_metadata(
    app: AppHandle,
    manager: State<'_, PlaybackManager>,
    media: PlaybackMedia,
) -> Result<PlaybackSnapshot, PlaybackError> {
    #[cfg(target_os = "android")]
    {
        let _ = manager;
        app.streamist_playback()
            .run("updateMetadata", MetadataPayload { media: &media })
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

/// Shows a track's artwork in the system media controls once it has arrived. Its address needs
/// the account's credentials, which the controls cannot send, so the app fetches the image
/// itself; playback does not wait for it, and a missing image only leaves the artwork out.
/// When the frontend already converted the artwork to a PNG/JPEG `data:` URL, it is decoded
/// directly without a network fetch or requiring a Windows AVIF codec extension.
#[cfg(target_os = "windows")]
fn show_artwork_later(app: &AppHandle, auth: Scope, media: &PlaybackMedia) {
    let app = app.clone();
    let source = media.source.clone();
    let artwork = media.artwork.clone();
    if let Some(bytes) = artwork.as_deref().and_then(decode_artwork_data_url) {
        let manager = app.state::<PlaybackManager>();
        let _ = manager.with_player(|player| player.show_artwork(&source, Some(&bytes)));
        return;
    }
    tauri::async_runtime::spawn(async move {
        let image = match artwork {
            Some(artwork) if auth.auth.valid_media(&artwork) => {
                match auth.media_response(&artwork, None).await {
                    Ok(response) if response.status().is_success() => {
                        response.bytes().await.ok().map(|bytes| bytes.to_vec())
                    }
                    _ => None,
                }
            }
            _ => None,
        };
        let manager = app.state::<PlaybackManager>();
        let _ = manager.with_player(|player| player.show_artwork(&source, image.as_deref()));
    });
}

/// Decodes a `data:image/jpeg;base64,…` or `data:image/png;base64,…` URL up to 2 MiB.
#[cfg(any(target_os = "windows", test))]
fn decode_artwork_data_url(url: &str) -> Option<Vec<u8>> {
    const MAX_BYTES: usize = 2 * 1024 * 1024;
    let payload = url
        .strip_prefix("data:image/jpeg;base64,")
        .or_else(|| url.strip_prefix("data:image/png;base64,"))?;
    let estimated = payload.len() / 4 * 3;
    if payload.is_empty() || estimated > MAX_BYTES {
        return None;
    }
    let mut out = Vec::with_capacity(estimated);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for byte in payload.bytes() {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\r' | b'\n' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            if out.len() > MAX_BYTES {
                return None;
            }
        }
    }
    (!out.is_empty()).then_some(out)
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
) -> Result<PlaybackSnapshot, PlaybackError> {
    manager.set_loaded(None);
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

#[cfg(not(target_os = "windows"))]
pub fn install_windows_taskbar_controls(_: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn install_windows_media_controls(_: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadPayload<'a> {
    media: &'a PlaybackMedia,
    access_token: &'a str,
    origin: &'a str,
    account: &'a str,
    position_seconds: f64,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TokenPayload<'a> {
    access_token: &'a str,
    origin: &'a str,
    account: &'a str,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SeekPayload {
    position_seconds: f64,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct MetadataPayload<'a> {
    media: &'a PlaybackMedia,
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct VolumePayload {
    volume: f64,
}

#[cfg(not(any(target_os = "windows", target_os = "android")))]
struct PlatformPlayer;

#[cfg(not(any(target_os = "windows", target_os = "android")))]
impl PlatformPlayer {
    fn new() -> Self {
        Self
    }

    fn load(&mut self, _: PlaybackMedia, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn play(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn pause(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn seek(&mut self, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn set_volume(&mut self, _: f64) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn update_metadata(&mut self, _: &PlaybackMedia) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn clear(&mut self) -> Result<(), PlaybackError> {
        Err(PlaybackError::Unsupported)
    }

    fn snapshot(&mut self) -> Result<PlaybackSnapshot, PlaybackError> {
        Err(PlaybackError::Unsupported)
    }
}

#[cfg(test)]
mod snapshot_contract_tests {
    use super::PlaybackSnapshot;

    #[test]
    fn android_plugin_snapshot_schema_deserializes_for_every_state_command() {
        let snapshot: PlaybackSnapshot = serde_json::from_value(serde_json::json!({
            "source": "https://music.example.com/media/audio/track",
            "positionSeconds": 12.5,
            "durationSeconds": 180.0,
            "volume": 0.72,
            "playing": true
        }))
        .expect("the Android plugin snapshot must match the Rust command contract");

        assert_eq!(
            snapshot.source.as_deref(),
            Some("https://music.example.com/media/audio/track")
        );
        assert_eq!(snapshot.position_seconds, 12.5);
        assert!(snapshot.playing);
    }

    #[test]
    fn decodes_jpeg_and_png_artwork_data_urls_and_rejects_others() {
        assert_eq!(
            super::decode_artwork_data_url("data:image/jpeg;base64,SGVsbG8=").as_deref(),
            Some(b"Hello".as_slice())
        );
        assert_eq!(
            super::decode_artwork_data_url("data:image/png;base64,iVBORw==").as_deref(),
            Some(&[0x89, 0x50, 0x4e, 0x47][..])
        );
        assert!(super::decode_artwork_data_url("https://music.example/media/image/1").is_none());
        assert!(super::decode_artwork_data_url("data:image/avif;base64,SGVsbG8=").is_none());
        assert!(super::decode_artwork_data_url("data:image/png;base64,!!!").is_none());
    }
}
