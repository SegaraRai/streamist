use serde::{Deserialize, Serialize};

/// A track of the library as it is saved, with paths such as `/media/audio/{id}`.
#[derive(Clone, Debug, Deserialize)]
pub struct OfflineTrack {
    pub id: String,
    pub path: String,
    pub bytes: u64,
    /// In ascending order.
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

/// What the host tells the pages about a profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// Tracks were chosen, saved or removed.
    Changed,
    /// The device is out of storage, so the waiting tracks were given up.
    Full,
    /// The server does not have the files of some tracks, so they were given up.
    Missing,
}

#[derive(Clone, Serialize)]
pub(super) struct Event<'a> {
    pub(super) account: &'a str,
    pub(super) profile: &'a str,
    pub(super) reason: Option<&'static str>,
}
