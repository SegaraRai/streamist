//! Properties of the decoded source before downmixing and resampling.

use sha2::{Digest, Sha256};

use super::spectrum::{Spectrum, SpectrumAnalyzer};

/// A sample at or above this magnitude is at full scale (-0.0009 dBFS).
const FULL_SCALE: f32 = 0.9999;
/// Consecutive full-scale samples in one channel that count as a clip.
const CLIP_RUN: u32 = 3;

/// SHA-256 of decoded samples as little-endian `f32`, interleaved in the source channel order.
#[derive(Default)]
pub struct PcmHasher {
    hash: Sha256,
    bytes: Vec<u8>,
}

impl PcmHasher {
    /// Feed interleaved samples in the source channel layout.
    pub fn push(&mut self, samples: &[f32]) {
        self.bytes.clear();
        self.bytes
            .extend(samples.iter().flat_map(|sample| sample.to_le_bytes()));
        self.hash.update(&self.bytes);
    }

    pub fn finish(self) -> String {
        self.hash
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

pub struct SourceAnalyzer {
    channels: usize,
    hash: PcmHasher,
    peak: f32,
    runs: Vec<u32>,
    clipped_samples: u64,
    clip_events: u64,
    bit_mask: u32,
    spectrum: SpectrumAnalyzer,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SourceAnalysis {
    pub channels: u16,
    pub pcm_sha256: String,
    pub sample_peak_dbfs: Option<f64>,
    pub clipped_samples: u64,
    pub clip_events: u64,
    pub effective_bit_depth: Option<u8>,
    pub spectrum: Spectrum,
}

impl SourceAnalyzer {
    pub fn new(channels: usize, sample_rate: u32) -> Self {
        Self {
            channels,
            hash: PcmHasher::default(),
            peak: 0.0,
            runs: vec![0; channels],
            clipped_samples: 0,
            clip_events: 0,
            bit_mask: 0,
            spectrum: SpectrumAnalyzer::new(sample_rate),
        }
    }

    /// Feed interleaved samples in the source channel layout.
    pub fn push(&mut self, samples: &[f32]) {
        self.hash.push(samples);
        let inv_channels = 1.0 / self.channels.max(1) as f64;
        for frame in samples.chunks_exact(self.channels) {
            let mut mono = 0.0;
            for (run, &sample) in self.runs.iter_mut().zip(frame) {
                mono += f64::from(sample);
                let scaled = (f64::from(sample.clamp(-1.0, 1.0)) * 8_388_608.0).round() as i64;
                self.bit_mask |= (scaled.unsigned_abs() as u32) & 0x00ff_ffff;
                let magnitude = sample.abs();
                self.peak = self.peak.max(magnitude);
                if magnitude >= FULL_SCALE {
                    *run += 1;
                    if *run == CLIP_RUN {
                        self.clip_events += 1;
                        self.clipped_samples += u64::from(CLIP_RUN);
                    } else if *run > CLIP_RUN {
                        self.clipped_samples += 1;
                    }
                } else {
                    *run = 0;
                }
            }
            self.spectrum.push_mono(mono * inv_channels);
        }
    }

    pub fn finish(self) -> SourceAnalysis {
        let effective_bit_depth =
            (self.bit_mask != 0).then(|| (24 - self.bit_mask.trailing_zeros().min(23)) as u8);
        SourceAnalysis {
            channels: self.channels as u16,
            pcm_sha256: self.hash.finish(),
            sample_peak_dbfs: (self.peak > 0.0).then(|| 20.0 * f64::from(self.peak).log10()),
            clipped_samples: self.clipped_samples,
            clip_events: self.clip_events,
            effective_bit_depth,
            spectrum: self.spectrum.finish(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_runs_of_full_scale_samples_per_channel() {
        let mut analyzer = SourceAnalyzer::new(2, 44_100);
        // Left: a run of four full-scale samples; right: two, which is not a clip.
        analyzer.push(&[
            0.5, 0.5, 1.0, -1.0, -1.0, -1.0, 1.0, 0.2, 1.0, 0.2, 0.3, 0.3,
        ]);
        let analysis = analyzer.finish();
        assert_eq!(analysis.clip_events, 1);
        assert_eq!(analysis.clipped_samples, 4);
        assert_eq!(analysis.sample_peak_dbfs, Some(0.0));
    }

    #[test]
    fn hash_depends_only_on_the_samples() {
        let samples = [0.25f32, -0.25, 0.5, -0.5];
        let mut whole = SourceAnalyzer::new(2, 44_100);
        whole.push(&samples);
        let mut split = SourceAnalyzer::new(2, 44_100);
        split.push(&samples[..2]);
        split.push(&samples[2..]);
        assert_eq!(whole.finish().pcm_sha256, split.finish().pcm_sha256);
    }

    #[test]
    fn hash_is_sha256_of_little_endian_f32_samples() {
        // Stored in libraries and documented for users, so it must never change.
        let mut hasher = PcmHasher::default();
        hasher.push(&[0.25, -0.25, 0.5, -0.5]);
        assert_eq!(
            hasher.finish(),
            "f5048386de08429d3a17c0b845facd3fa6eb6e20b49e8c400b105efb6c9ea429"
        );
    }

    #[test]
    fn measures_effective_bit_depth_for_16bit_and_24bit_pcm() {
        let mut sixteen = SourceAnalyzer::new(1, 44_100);
        sixteen.push(&[1.0 / 32_768.0, -3.0 / 32_768.0]);
        assert_eq!(sixteen.finish().effective_bit_depth, Some(16));

        let mut twenty_four = SourceAnalyzer::new(1, 96_000);
        twenty_four.push(&[1.0 / 8_388_608.0]);
        assert_eq!(twenty_four.finish().effective_bit_depth, Some(24));

        let mut silent = SourceAnalyzer::new(1, 44_100);
        silent.push(&[0.0, 0.0]);
        assert_eq!(silent.finish().effective_bit_depth, None);
    }
}
