use serde::{Deserialize, Serialize};
use url::Url;

pub use streamist_media::contract::{
    AudioAnalysis, ImagePalette, ImagePaletteSwatch, SourceMetadata,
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
        #[serde(default)]
        optional: bool,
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
    /// SHA-256 of the embedded picture the image outputs were rendered from, as it is stored in
    /// the tags, so that the same picture can be recognised in other files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedded_artwork_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InputResult {
    pub bytes: u64,
    pub sha256: String,
    pub crc32: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStatus {
    Completed,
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
