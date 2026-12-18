use serde::{Deserialize, Serialize};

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
    pub(super) source: Option<String>,
    pub(super) position_seconds: f64,
    pub(super) duration_seconds: f64,
    pub(super) volume: f64,
    pub(super) playing: bool,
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

#[cfg(test)]
mod tests {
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
}
