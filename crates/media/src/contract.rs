use serde::{Deserialize, Serialize};

pub use crate::audio::analysis::{
    Analysis as AudioAnalysis, Gap, Loudness, Signal, Silence, Waveform,
};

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
