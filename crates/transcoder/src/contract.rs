use serde::{Deserialize, Serialize};
use url::Url;

pub use streamist_media::contract::{
    AudioAnalysis, ImagePalette, ImagePaletteSwatch, SourceAudioInfo, SourceImageInfo,
    SourceMetadata,
};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct JobRequest {
    pub job_id: String,
    pub input: InputObject,
    pub operation: Operation,
    #[serde(default)]
    pub callback_url: Option<Url>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InputObject {
    pub url: Url,
    #[serde(default)]
    pub expected_size_bytes: Option<u64>,
    #[serde(default)]
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    Batch {
        outputs: Vec<BatchOutput>,
        /// When true, return `cue_detected` with the raw embedded CUE bytes instead of encoding.
        #[serde(default)]
        allow_embedded_cue: bool,
    },
    Audio {
        codec: AudioCodec,
        bitrate_kbps: u16,
        output: OutputObject,
    },
    Image {
        outputs: Vec<ImageOutput>,
        #[serde(default = "default_avif_quality")]
        quality: u8,
    },
    CueSplit {
        codec: AudioCodec,
        bitrate_kbps: u16,
        tracks: Vec<CueTrack>,
    },
    /// Measure source metadata, image placeholder, or audio analysis without encoding outputs.
    Inspect {
        kind: InspectKind,
        #[serde(default)]
        ranges: Vec<InspectAudioRange>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InspectKind {
    Image,
    Audio,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct InspectAudioRange {
    pub name: String,
    #[serde(default)]
    pub start_frame: Option<u64>,
    #[serde(default)]
    pub end_frame: Option<u64>,
    #[serde(default = "default_time_base")]
    pub time_base: u16,
    #[serde(default)]
    pub prepend_silence_frames: u64,
    #[serde(default)]
    pub append_silence_frames: u64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum BatchOutput {
    Audio {
        name: String,
        codec: AudioCodec,
        bitrate_kbps: u16,
        #[serde(default)]
        start_frame: Option<u64>,
        #[serde(default)]
        end_frame: Option<u64>,
        #[serde(default = "default_time_base")]
        time_base: u16,
        #[serde(default)]
        prepend_silence_frames: u64,
        #[serde(default)]
        append_silence_frames: u64,
        output: OutputObject,
    },
    Image {
        name: String,
        width: u16,
        #[serde(default = "default_avif_quality")]
        quality: u8,
        #[serde(default)]
        source: ImageSource,
        /// Which embedded picture an `embedded_artwork` output renders, counting from 0.
        #[serde(default)]
        picture: u8,
        #[serde(default)]
        optional: bool,
        output: OutputObject,
    },
    /// An embedded picture as the file stores it. Discarded when the file has no such picture.
    Picture {
        name: String,
        picture: u8,
        output: OutputObject,
    },
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ImageSource {
    #[default]
    Input,
    EmbeddedArtwork,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioCodec {
    Opus,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct OutputObject {
    pub url: Url,
    #[serde(default)]
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ImageOutput {
    pub name: String,
    pub width: u16,
    pub output: OutputObject,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CueTrack {
    pub index: u16,
    pub start_ms: u64,
    #[serde(default)]
    pub end_ms: Option<u64>,
    pub output: OutputObject,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobResult {
    pub job_id: String,
    pub status: JobStatus,
    /// The source as it was read, which the service keeps with it.
    pub input: InputResult,
    pub outputs: Vec<OutputResult>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub discarded_outputs: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_metadata: Option<SourceMetadata>,
    /// The embedded pictures that outputs were made from.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub embedded_pictures: Vec<EmbeddedPicture>,
    /// Pictures the file embeds beyond the last one the request asked for.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub skipped_pictures: u32,
    /// Base64-encoded raw bytes of an embedded `CUESHEET` tag, when `status` is `cue_detected`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_cue: Option<String>,
    /// Source audio duration in milliseconds, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_duration_ms: Option<u64>,
}

fn is_zero(value: &u32) -> bool {
    *value == 0
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EmbeddedPicture {
    pub picture: u8,
    /// SHA-256 of the picture as the file stores it.
    pub sha256: String,
    pub media_type: Option<String>,
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_info: Option<SourceImageInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InputResult {
    pub bytes: u64,
    pub sha256: String,
    pub crc32: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_info: Option<SourceAudioInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_info: Option<SourceImageInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Completed,
    CueDetected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutputResult {
    pub name: String,
    pub bytes: u64,
    pub content_type: String,
    pub sha256: String,
    pub crc32: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub palette: Option<ImagePalette>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    /// Carried by the first audio output of each range; the others share its signal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub analysis: Option<AudioAnalysis>,
}

fn default_avif_quality() -> u8 {
    80
}

fn default_time_base() -> u16 {
    75
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_image_inspect_request_json() {
        let json = r#"{
            "job_id": "job:item",
            "input": { "url": "https://example.invalid/source" },
            "operation": { "type": "inspect", "kind": "image" }
        }"#;
        let request: JobRequest = serde_json::from_str(json).expect("image inspect JSON");
        match request.operation {
            Operation::Inspect { kind, ranges } => {
                assert_eq!(kind, InspectKind::Image);
                assert!(ranges.is_empty());
            }
            other => panic!("expected Inspect, got {other:?}"),
        }
    }

    #[test]
    fn deserializes_audio_inspect_request_json() {
        let json = r#"{
            "job_id": "job:item",
            "input": { "url": "https://example.invalid/source" },
            "operation": {
                "type": "inspect",
                "kind": "audio",
                "ranges": [
                    { "name": "track-1", "start_frame": 0, "end_frame": 7500, "time_base": 75 },
                    { "name": "track-2" }
                ]
            }
        }"#;
        let request: JobRequest = serde_json::from_str(json).expect("audio inspect JSON");
        match request.operation {
            Operation::Inspect { kind, ranges } => {
                assert_eq!(kind, InspectKind::Audio);
                assert_eq!(ranges.len(), 2);
                assert_eq!(ranges[0].name, "track-1");
                assert_eq!(ranges[0].start_frame, Some(0));
                assert_eq!(ranges[0].end_frame, Some(7500));
                assert_eq!(ranges[1].name, "track-2");
                assert_eq!(ranges[1].time_base, 75);
            }
            other => panic!("expected Inspect, got {other:?}"),
        }
    }

    #[test]
    fn rejects_unknown_fields_in_inspect_operation() {
        let json = r#"{
            "job_id": "job:item",
            "input": { "url": "https://example.invalid/source" },
            "operation": { "type": "inspect", "kind": "image", "unexpected": true }
        }"#;
        assert!(serde_json::from_str::<JobRequest>(json).is_err());
    }
}
