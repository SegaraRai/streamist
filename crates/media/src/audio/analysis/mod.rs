//! Analysis that runs beside encoding. Loudness, silence and the waveform are measured on the
//! 48 kHz stereo signal the encoders receive, which is what a listener hears; the PCM hash and
//! clipping are measured on the decoded source, before downmixing and resampling change them.

mod analyzer;
mod base64;
mod loudness;
mod silence;
mod source;
mod spectrum;
mod true_peak;
mod waveform;

pub use analyzer::OutputAnalyzer;
pub use loudness::{
    HISTOGRAM_BINS, HISTOGRAM_FLOOR, HISTOGRAM_STEP, Loudness, integrated_from_histogram,
};
pub use silence::{Gap, Silence};
pub use source::{PcmHasher, SourceAnalysis, SourceAnalyzer};
pub use spectrum::{SPECTRUM_BINS, SPECTRUM_CEIL_DB, SPECTRUM_FLOOR_DB, Spectrum};
pub use waveform::Waveform;

pub(crate) use base64::base64;

/// Schema version for audio analysis; bump whenever a change alters output values.
pub const ALGORITHM: &str = "streamist-audio-analysis/2";

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Analysis {
    pub algorithm: String,
    pub loudness: Loudness,
    pub silence: Silence,
    pub waveform: Waveform,
    pub signal: Signal,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spectrum: Option<Spectrum>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Signal {
    /// The two output channels are identical to -60 dB, as for mono and dual-mono sources.
    pub mono: bool,
    pub sample_rate: u32,
    pub channels: u16,
    /// SHA-256 of the decoded source samples as little-endian `f32`, interleaved in the source
    /// channel order: equal for the same audio in any lossless container.
    pub pcm_sha256: String,
    pub sample_peak_dbfs: Option<f64>,
    pub clipped_samples: u64,
    pub clip_events: u64,
    /// Significant bit depth observed in the decoded source PCM (up to 24); detects zero-padded
    /// 16-bit audio stored inside a 24-bit container.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_bit_depth: Option<u8>,
    /// Pearson phase correlation between the stereo output channels (`-1.0` inverted, `+1.0` mono).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stereo_correlation: Option<f64>,
}

/// Rounds to two decimal places (beyond the precision needed for these measurements).
fn round(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}
