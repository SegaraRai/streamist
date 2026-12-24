use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter,
    ipc::{Channel, InvokeResponseBody},
};

use crate::auth::accounts::{OWNER_PROFILE, Scope};

use super::{PlaybackMedia, PlaybackSnapshot};

/// The media as the service plays it. It reads files of the server from the media store, so their
/// addresses also say which account and profile they are read for.
pub(super) fn scoped(media: PlaybackMedia, scope: &Scope) -> PlaybackMedia {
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

#[derive(Serialize)]
pub(super) struct AttachPayload {
    pub(super) forward: bool,
    pub(super) events: Channel,
}

/// What the media service tells: an event of the page, with the state it leaves the player in.
#[derive(Deserialize)]
struct ServiceEvent {
    name: String,
    snapshot: Option<PlaybackSnapshot>,
}

/// Passes the events of the media service on to the page. Tauri keeps every channel for good, so
/// there is only one.
pub(super) fn event_channel(app: &AppHandle) -> Channel {
    static CHANNEL: OnceLock<Channel> = OnceLock::new();
    CHANNEL
        .get_or_init(|| {
            let app = app.clone();
            Channel::new(move |body| {
                if let InvokeResponseBody::Json(json) = body {
                    let event: ServiceEvent = serde_json::from_str(&json)?;
                    app.emit(&format!("playback://{}", event.name), event.snapshot)?;
                }
                Ok(())
            })
        })
        .clone()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LoadPayload<'a> {
    pub(super) media: PlaybackMedia,
    pub(super) account: &'a str,
    pub(super) position_seconds: f64,
}

#[derive(Serialize)]
pub(super) struct StatePayload<'a> {
    /// The account whose track may be loaded again.
    pub(super) account: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SeekPayload {
    pub(super) position_seconds: f64,
}

#[derive(Serialize)]
pub(super) struct NextPayload {
    pub(super) media: Option<PlaybackMedia>,
}

#[derive(Serialize)]
pub(super) struct MetadataPayload {
    pub(super) media: PlaybackMedia,
}

#[derive(Serialize)]
pub(super) struct VolumePayload {
    pub(super) volume: f64,
}
