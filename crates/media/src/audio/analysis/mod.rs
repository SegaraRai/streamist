//! Analysis that runs beside encoding. Loudness, silence and the waveform are measured on the
//! 48 kHz stereo signal the encoders receive, which is what a listener hears; the PCM hash and
//! clipping are measured on the decoded source, before downmixing and resampling change them.

mod loudness;
mod silence;
mod source;
mod true_peak;
mod waveform;

use serde::{Deserialize, Serialize};

pub use loudness::{
    HISTOGRAM_BINS, HISTOGRAM_FLOOR, HISTOGRAM_STEP, Loudness, integrated_from_histogram,
};
pub use silence::{Gap, Silence};
pub use source::{SourceAnalysis, SourceAnalyzer};
pub use waveform::Waveform;

use loudness::LoudnessMeter;
use silence::SilenceDetector;
use true_peak::TruePeakMeter;
use waveform::WaveformBuilder;

/// Names the measurements; a change to any of them that alters results takes a new name.
pub const ALGORITHM: &str = "streamist-audio-analysis/1";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Analysis {
    pub algorithm: String,
    pub loudness: Loudness,
    pub silence: Silence,
    pub waveform: Waveform,
    pub signal: Signal,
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
}

/// Measures the 48 kHz stereo output signal.
pub struct OutputAnalyzer {
    loudness: LoudnessMeter,
    true_peak: TruePeakMeter,
    silence: SilenceDetector,
    waveform: WaveformBuilder,
    side: f64,
    total: f64,
}

impl Default for OutputAnalyzer {
    fn default() -> Self {
        Self::new()
    }
}

impl OutputAnalyzer {
    pub fn new() -> Self {
        Self {
            loudness: LoudnessMeter::new(),
            true_peak: TruePeakMeter::new(),
            silence: SilenceDetector::new(),
            waveform: WaveformBuilder::new(),
            side: 0.0,
            total: 0.0,
        }
    }

    /// Feed interleaved 48 kHz stereo samples.
    pub fn push(&mut self, samples: &[f32]) {
        self.loudness.push(samples);
        self.true_peak.push(samples);
        self.silence.push(samples);
        self.waveform.push(samples);
        for frame in samples.as_chunks::<2>().0 {
            let (left, right) = (f64::from(frame[0]), f64::from(frame[1]));
            self.side += (left - right) * (left - right);
            self.total += left * left + right * right;
        }
    }

    pub fn finish(self, sample_rate: u32, source: SourceAnalysis) -> Analysis {
        let true_peak = self.true_peak.finish().map(round);
        let mut loudness = self.loudness.finish(true_peak);
        for value in [
            &mut loudness.integrated_lufs,
            &mut loudness.loudness_range_lu,
            &mut loudness.max_momentary_lufs,
            &mut loudness.max_short_term_lufs,
        ] {
            *value = value.map(round);
        }
        Analysis {
            algorithm: ALGORITHM.to_owned(),
            loudness,
            silence: self.silence.finish(),
            waveform: self.waveform.finish(),
            signal: Signal {
                mono: self.total > 0.0 && self.side <= self.total * 1e-6,
                sample_rate,
                channels: source.channels,
                pcm_sha256: source.pcm_sha256,
                sample_peak_dbfs: source.sample_peak_dbfs.map(round),
                clipped_samples: source.clipped_samples,
                clip_events: source.clip_events,
            },
        }
    }
}

/// Two decimals: finer than any of these measurements is meaningful.
fn round(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = chunk
            .iter()
            .enumerate()
            .fold(0u32, |value, (index, &byte)| {
                value | (u32::from(byte) << (16 - 8 * index))
            });
        for index in 0..4 {
            if index <= chunk.len() {
                encoded.push(ALPHABET[((value >> (18 - 6 * index)) & 63) as usize] as char);
            } else {
                encoded.push('=');
            }
        }
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn decode_base64(text: &str) -> Vec<u8> {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut bytes = Vec::new();
        for chunk in text.as_bytes().chunks(4) {
            let digits: Vec<u32> = chunk
                .iter()
                .take_while(|&&byte| byte != b'=')
                .map(|byte| ALPHABET.iter().position(|a| a == byte).unwrap() as u32)
                .collect();
            let value = digits
                .iter()
                .enumerate()
                .fold(0u32, |value, (index, digit)| {
                    value | (digit << (18 - 6 * index))
                });
            for index in 0..digits.len().saturating_sub(1) {
                bytes.push((value >> (16 - 8 * index)) as u8);
            }
        }
        bytes
    }

    #[test]
    fn base64_round_trips_every_length() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        let bytes: Vec<u8> = (0..=255).collect();
        assert_eq!(decode_base64(&base64(&bytes)), bytes);
    }

    #[test]
    fn mono_output_is_recognised() {
        let mut analyzer = OutputAnalyzer::new();
        let samples: Vec<f32> = (0..48_000)
            .flat_map(|n| {
                let value = (n as f32 * 0.01).sin() * 0.3;
                [value, value]
            })
            .collect();
        analyzer.push(&samples);
        let analysis = analyzer.finish(48_000, SourceAnalyzer::new(1).finish());
        assert!(analysis.signal.mono);
        assert_eq!(analysis.algorithm, ALGORITHM);
    }
}
