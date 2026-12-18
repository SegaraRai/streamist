//! A fixed-size overview of the level over time, for drawing a seek bar.

use serde::{Deserialize, Serialize};

/// Points in a finished overview; shorter audio has one point per bucket.
pub const POINTS: usize = 1_024;

/// Frames in a bucket at first; buckets double in length whenever there are too many.
const INITIAL_BUCKET: usize = 480;
const MAX_BUCKETS: usize = 8 * POINTS;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Waveform {
    pub points: u32,
    /// Base64 of one byte per point: the sample peak, linear, 255 at full scale.
    pub peak: String,
    /// Base64 of one byte per point: the RMS level, linear, 255 at full scale.
    pub rms: String,
}

#[derive(Clone, Copy, Default)]
struct Bucket {
    peak: f32,
    squares: f64,
    samples: u64,
}

impl Bucket {
    fn merge(self, other: Self) -> Self {
        Self {
            peak: self.peak.max(other.peak),
            squares: self.squares + other.squares,
            samples: self.samples + other.samples,
        }
    }
}

pub struct WaveformBuilder {
    bucket_frames: usize,
    buckets: Vec<Bucket>,
    current: Bucket,
    filled: usize,
}

impl WaveformBuilder {
    pub fn new() -> Self {
        Self {
            bucket_frames: INITIAL_BUCKET,
            buckets: Vec::new(),
            current: Bucket::default(),
            filled: 0,
        }
    }

    /// Feed interleaved stereo samples.
    pub fn push(&mut self, samples: &[f32]) {
        for frame in samples.as_chunks::<2>().0 {
            for &sample in frame {
                self.current.peak = self.current.peak.max(sample.abs());
                self.current.squares += f64::from(sample) * f64::from(sample);
            }
            self.current.samples += 2;
            self.filled += 1;
            if self.filled == self.bucket_frames {
                self.buckets.push(std::mem::take(&mut self.current));
                self.filled = 0;
                if self.buckets.len() == MAX_BUCKETS {
                    self.buckets = self
                        .buckets
                        .chunks(2)
                        .map(|pair| pair.iter().copied().fold(Bucket::default(), Bucket::merge))
                        .collect();
                    self.bucket_frames *= 2;
                }
            }
        }
    }

    pub fn finish(mut self) -> Waveform {
        if self.filled > 0 {
            self.buckets.push(self.current);
        }
        let points = self.buckets.len().min(POINTS);
        let (mut peak, mut rms) = (Vec::with_capacity(points), Vec::with_capacity(points));
        for point in 0..points {
            let from = point * self.buckets.len() / points;
            let to = (point + 1) * self.buckets.len() / points;
            let bucket = self.buckets[from..to]
                .iter()
                .copied()
                .fold(Bucket::default(), Bucket::merge);
            let level = |value: f64| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
            peak.push(level(f64::from(bucket.peak)));
            rms.push(level(if bucket.samples == 0 {
                0.0
            } else {
                (bucket.squares / bucket.samples as f64).sqrt()
            }));
        }
        Waveform {
            points: points as u32,
            peak: super::base64::base64(&peak),
            rms: super::base64::base64(&rms),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_audio_is_reduced_to_the_point_count() {
        let mut builder = WaveformBuilder::new();
        // Ten minutes, loud in the second half.
        let quiet = vec![0.1f32; 48_000 * 2];
        let loud = vec![0.8f32; 48_000 * 2];
        for second in 0..600 {
            builder.push(if second < 300 { &quiet } else { &loud });
        }
        let waveform = builder.finish();
        assert_eq!(waveform.points, POINTS as u32);
        let peak = super::super::base64::tests::decode_base64(&waveform.peak);
        assert_eq!(peak.len(), POINTS);
        assert_eq!(peak[0], 26);
        assert_eq!(peak[POINTS - 1], 204);
    }

    #[test]
    fn short_audio_keeps_one_point_per_bucket() {
        let mut builder = WaveformBuilder::new();
        builder.push(&vec![0.5; 4_800 * 2]);
        let waveform = builder.finish();
        assert_eq!(waveform.points, 10);
        assert_eq!(
            super::super::base64::tests::decode_base64(&waveform.rms),
            vec![128u8; 10]
        );
    }
}
