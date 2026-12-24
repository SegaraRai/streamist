use serde::{Deserialize, Serialize};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackMedia {
    /// Names this load or reservation; the same source may play twice in a row.
    pub item: String,
    pub source: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub artwork: Option<String>,
    pub media_type: Option<String>,
    pub byte_size: Option<u64>,
    pub duration_seconds: f64,
    /// What the volume is multiplied by while this plays, to even out loudness.
    pub gain: Option<f64>,
    pub locale: Option<String>,
}

/// Media to follow the loaded one, for the account it plays for.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextMedia {
    pub(super) account: String,
    pub(super) profile: String,
    pub(super) media: PlaybackMedia,
}

/// Audio that may play soon.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComingMedia {
    pub(super) source: String,
    pub(super) byte_size: u64,
}

/// How the player stands. On Android the service tells it as this too, and the host passes it on.
#[cfg(any(not(target_os = "android"), test))]
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSnapshot {
    /// The loaded media, by the name its load or reservation gave it.
    #[serde(default)]
    pub(super) item: Option<String>,
    pub(super) source: Option<String>,
    pub(super) position_seconds: f64,
    pub(super) duration_seconds: f64,
    pub(super) volume: f64,
    /// Whether it plays, or will once enough has arrived.
    pub(super) playing: bool,
    /// Counts the snapshots, so that the page can tell one that arrives late.
    pub(super) sequence: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum PlaybackError {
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

#[cfg(test)]
mod tests {
    use super::PlaybackSnapshot;

    #[test]
    fn android_plugin_snapshot_schema_deserializes_for_every_state_command() {
        let snapshot: PlaybackSnapshot = serde_json::from_value(serde_json::json!({
            "item": "load-1",
            "source": "https://music.example.com/media/audio/track",
            "positionSeconds": 12.5,
            "durationSeconds": 180.0,
            "volume": 0.72,
            "playing": true,
            "sequence": 7
        }))
        .expect("the Android plugin snapshot must match the Rust command contract");

        assert_eq!(
            snapshot.source.as_deref(),
            Some("https://music.example.com/media/audio/track")
        );
        assert_eq!(snapshot.item.as_deref(), Some("load-1"));
        assert_eq!(snapshot.position_seconds, 12.5);
        assert!(snapshot.playing);
        assert_eq!(snapshot.sequence, 7);
    }
}
