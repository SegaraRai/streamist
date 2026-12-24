use serde::Serialize;

use super::PlaybackMedia;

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
