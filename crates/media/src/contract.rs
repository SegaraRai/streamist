use serde::{Deserialize, Serialize};

pub use crate::audio::analysis::{
    Analysis as AudioAnalysis, Gap, Loudness, Signal, Silence, Spectrum, Waveform,
};

/// Normalized metadata tags. Multi-value fields appear in file order in the plural fields, with
/// the first value also stored in the corresponding singular field.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SourceMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album_artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_number: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disc_number: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub isrc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub songwriter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub composer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyricist: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artists: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub album_artists: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub songwriters: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub composers: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lyricists: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyrics: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bpm: Option<f64>,
    /// Every text tag as the file wrote it, including those no field above covers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub raw_tags: Vec<RawTag>,
}

/// One tag as a file wrote it. A tag with several values appears once per value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RawTag {
    /// The tag format, such as `id3v2` or `vorbis`.
    pub format: String,
    pub key: String,
    /// Disambiguator for tags that share a key, such as an ID3v2 `TXXX` description.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePalette {
    pub algorithm: String,
    pub dominant: String,
    pub accent: String,
    pub swatches: Vec<ImagePaletteSwatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePaletteSwatch {
    pub hex: String,
    pub population: f64,
    pub x: f64,
    pub y: f64,
    pub lightness: f64,
    pub chroma: f64,
    pub hue: f64,
}

/// Technical properties of an audio source file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceAudioInfo {
    pub codec: String,
    pub lossless: bool,
    pub sample_rate: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bit_depth: Option<u8>,
    pub channels: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitrate_kbps: Option<u32>,
}

/// Technical properties of an image source file (after EXIF orientation).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceImageInfo {
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub bit_depth: u8,
    pub color_format: String,
    pub color_space: String,
    pub has_alpha: bool,
}
