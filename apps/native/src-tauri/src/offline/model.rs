use serde::{Deserialize, Serialize};

/// Track descriptor for offline saving, using canonical media paths (e.g. `/media/audio/{id}`).
#[derive(Clone, Debug, Deserialize)]
pub struct OfflineTrack {
    pub id: String,
    pub path: String,
    pub bytes: u64,
    /// Sorted ascending.
    pub images: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SavedTrack {
    pub id: String,
    pub url: String,
    #[serde(rename = "mediaPath")]
    pub media_path: String,
    pub images: Vec<String>,
    pub bytes: u64,
}

#[derive(Debug, Default, Serialize)]
pub struct Snapshot {
    pub saved: Vec<SavedTrack>,
    pub waiting: Vec<String>,
}

/// Offline storage event emitted from the host to web pages for a profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// Queued, saved, or removed tracks changed.
    Changed,
    /// Device storage is full; queued downloads were cancelled.
    Full,
    /// One or more queued tracks were missing on the server and dropped.
    Missing,
}

#[derive(Clone, Serialize)]
pub(super) struct Event<'a> {
    pub(super) account: &'a str,
    pub(super) profile: &'a str,
    pub(super) reason: Option<&'static str>,
}
