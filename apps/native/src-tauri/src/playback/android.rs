use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter,
    ipc::{Channel, InvokeResponseBody},
};

use super::{PlaybackMedia, PlaybackSnapshot};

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
    pub(super) media: &'a PlaybackMedia,
    pub(super) access_token: &'a str,
    pub(super) origin: &'a str,
    pub(super) account: &'a str,
    pub(super) position_seconds: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TokenPayload<'a> {
    pub(super) access_token: &'a str,
    pub(super) origin: &'a str,
    pub(super) account: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SeekPayload {
    pub(super) position_seconds: f64,
}

#[derive(Serialize)]
pub(super) struct NextPayload<'a> {
    pub(super) media: Option<&'a PlaybackMedia>,
}

#[derive(Serialize)]
pub(super) struct MetadataPayload<'a> {
    pub(super) media: &'a PlaybackMedia,
}

#[derive(Serialize)]
pub(super) struct VolumePayload {
    pub(super) volume: f64,
}
