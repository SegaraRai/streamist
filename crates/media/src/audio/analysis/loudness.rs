//! Loudness of 48 kHz stereo: integrated loudness and gating blocks after ITU-R BS.1770-4,
//! loudness range after EBU Tech 3342.

use serde::{Deserialize, Serialize};

use crate::audio::SAMPLE_RATE;

/// Frames in a 100 ms sub-block; gating blocks and short-term windows are made of these.
const SUB_BLOCK: usize = SAMPLE_RATE as usize / 10;
/// Sub-blocks in a 400 ms gating block and a 3 s short-term window.
const MOMENTARY: usize = 4;
const SHORT_TERM: usize = 30;
const ABSOLUTE_GATE: f64 = -70.0;

/// Histogram bins: 0.1 LU wide from the absolute gate up to +5 LUFS.
pub const HISTOGRAM_FLOOR: f64 = ABSOLUTE_GATE;
pub const HISTOGRAM_STEP: f64 = 0.1;
pub const HISTOGRAM_BINS: u32 = 750;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Loudness {
    /// Gated integrated loudness; absent when no block passes the absolute gate.
    pub integrated_lufs: Option<f64>,
    pub true_peak_dbtp: Option<f64>,
    pub loudness_range_lu: Option<f64>,
    pub max_momentary_lufs: Option<f64>,
    pub max_short_term_lufs: Option<f64>,
    /// Gating blocks above the absolute gate, as `[bin, count]` pairs in bin order. Merging the
    /// histograms of several tracks and gating the sum measures them as one programme.
    pub histogram: Vec<[u32; 2]>,
}

/// A transposed direct form II biquad.
#[derive(Clone, Copy)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    state: [f64; 2],
}

impl Biquad {
    const fn new(b: [f64; 3], a: [f64; 2]) -> Self {
        Self {
            b,
            a,
            state: [0.0; 2],
        }
    }

    fn process(&mut self, input: f64) -> f64 {
        let output = self.b[0] * input + self.state[0];
        self.state[0] = self.b[1] * input - self.a[0] * output + self.state[1];
        self.state[1] = self.b[2] * input - self.a[1] * output;
        output
    }
}

/// The K-weighting pre-filter, with the 48 kHz coefficients of BS.1770-4 tables 1 and 2.
#[derive(Clone, Copy)]
struct KWeighting {
    shelf: Biquad,
    high_pass: Biquad,
}

impl KWeighting {
    const fn new() -> Self {
        Self {
            shelf: Biquad::new(
                [
                    1.535_124_859_586_97,
                    -2.691_696_189_406_38,
                    1.198_392_810_852_85,
                ],
                [-1.690_659_293_182_41, 0.732_480_774_215_85],
            ),
            high_pass: Biquad::new(
                [1.0, -2.0, 1.0],
                [-1.990_047_454_833_98, 0.990_072_250_366_21],
            ),
        }
    }

    fn process(&mut self, input: f32) -> f64 {
        self.high_pass.process(self.shelf.process(f64::from(input)))
    }
}

pub struct LoudnessMeter {
    filters: [KWeighting; 2],
    sum: f64,
    filled: usize,
    /// Sums of squared weighted samples over both channels, one per complete sub-block.
    sub_blocks: Vec<f64>,
}

impl LoudnessMeter {
    pub fn new() -> Self {
        Self {
            filters: [KWeighting::new(); 2],
            sum: 0.0,
            filled: 0,
            sub_blocks: Vec::new(),
        }
    }

    /// Feed interleaved stereo samples.
    pub fn push(&mut self, samples: &[f32]) {
        for frame in samples.as_chunks::<2>().0 {
            let left = self.filters[0].process(frame[0]);
            let right = self.filters[1].process(frame[1]);
            // Both channels weigh 1.0; the sum of channel mean squares is the block energy.
            self.sum += left * left + right * right;
            self.filled += 1;
            if self.filled == SUB_BLOCK {
                self.sub_blocks.push(self.sum);
                self.sum = 0.0;
                self.filled = 0;
            }
        }
    }

    /// Measure everything pushed; a trailing partial sub-block does not count.
    pub fn finish(self, true_peak_dbtp: Option<f64>) -> Loudness {
        let energies = |width: usize| -> Vec<f64> {
            self.sub_blocks
                .windows(width)
                .map(|window| window.iter().sum::<f64>() / (width * SUB_BLOCK) as f64)
                .collect()
        };
        let momentary = energies(MOMENTARY);
        let short_term = energies(SHORT_TERM);
        let max = |blocks: &[f64]| {
            blocks
                .iter()
                .copied()
                .fold(None, |max: Option<f64>, energy| {
                    Some(max.map_or(energy, |max| max.max(energy)))
                })
                .and_then(to_lufs)
        };
        Loudness {
            integrated_lufs: gated_loudness(&momentary, -10.0),
            true_peak_dbtp,
            loudness_range_lu: loudness_range(&short_term),
            max_momentary_lufs: max(&momentary),
            max_short_term_lufs: max(&short_term),
            histogram: histogram(&momentary),
        }
    }
}

/// Loudness of a block energy; silence has none.
fn to_lufs(energy: f64) -> Option<f64> {
    (energy > 0.0).then(|| -0.691 + 10.0 * energy.log10())
}

fn to_energy(lufs: f64) -> f64 {
    10f64.powf((lufs + 0.691) / 10.0)
}

/// Mean energy of the blocks above the absolute gate and then above the relative gate,
/// `relative` LU below the loudness of the first mean.
fn gated_loudness(blocks: &[f64], relative: f64) -> Option<f64> {
    let gate = to_energy(ABSOLUTE_GATE);
    let mean = |threshold: f64| {
        let (sum, count) = blocks
            .iter()
            .filter(|&&energy| energy > threshold)
            .fold((0.0, 0usize), |(sum, count), energy| {
                (sum + energy, count + 1)
            });
        (count > 0).then(|| sum / count as f64)
    };
    let absolute = mean(gate)?;
    let relative_gate = to_energy(to_lufs(absolute)? + relative);
    mean(relative_gate.max(gate)).and_then(to_lufs)
}

/// EBU Tech 3342: the spread between the 10th and 95th percentiles of the short-term loudness
/// above an absolute gate and a relative gate 20 LU below their mean.
fn loudness_range(short_term: &[f64]) -> Option<f64> {
    let gate = to_energy(ABSOLUTE_GATE);
    let above: Vec<f64> = short_term
        .iter()
        .copied()
        .filter(|&energy| energy > gate)
        .collect();
    if above.is_empty() {
        return None;
    }
    let mean = above.iter().sum::<f64>() / above.len() as f64;
    let relative_gate = to_lufs(mean)? - 20.0;
    let mut levels: Vec<f64> = above
        .into_iter()
        .filter_map(to_lufs)
        .filter(|&lufs| lufs > relative_gate)
        .collect();
    if levels.is_empty() {
        return None;
    }
    levels.sort_by(f64::total_cmp);
    let percentile =
        |fraction: f64| levels[((levels.len() - 1) as f64 * fraction).round() as usize];
    Some(percentile(0.95) - percentile(0.10))
}

fn histogram(momentary: &[f64]) -> Vec<[u32; 2]> {
    let mut counts = vec![0u32; HISTOGRAM_BINS as usize];
    for lufs in momentary.iter().copied().filter_map(to_lufs) {
        if lufs > ABSOLUTE_GATE {
            let bin = ((lufs - HISTOGRAM_FLOOR) / HISTOGRAM_STEP).floor() as i64;
            counts[bin.clamp(0, i64::from(HISTOGRAM_BINS) - 1) as usize] += 1;
        }
    }
    counts
        .into_iter()
        .enumerate()
        .filter(|&(_, count)| count > 0)
        .map(|(bin, count)| [bin as u32, count])
        .collect()
}

/// Integrated loudness of merged histograms, each bin counted at its centre. Within 0.05 LU
/// of measuring the blocks themselves; the API gates album histograms the same way.
pub fn integrated_from_histogram(histogram: &[[u32; 2]]) -> Option<f64> {
    let centre = |bin: u32| HISTOGRAM_FLOOR + (f64::from(bin) + 0.5) * HISTOGRAM_STEP;
    let mean = |threshold: f64| {
        let (sum, count) = histogram
            .iter()
            .filter(|&&[bin, _]| centre(bin) > threshold)
            .fold((0.0, 0u64), |(sum, total), &[bin, count]| {
                (
                    sum + to_energy(centre(bin)) * f64::from(count),
                    total + u64::from(count),
                )
            });
        (count > 0).then(|| sum / count as f64)
    };
    let absolute = mean(ABSOLUTE_GATE)?;
    mean(to_lufs(absolute)? - 10.0).and_then(to_lufs)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stereo sine at `amplitude` dBFS peak for `seconds`.
    fn sine(frequency: f64, amplitude_db: f64, seconds: f64) -> Vec<f32> {
        let amplitude = 10f64.powf(amplitude_db / 20.0);
        let frames = (seconds * f64::from(SAMPLE_RATE)) as usize;
        (0..frames)
            .flat_map(|n| {
                let value = (amplitude
                    * (std::f64::consts::TAU * frequency * n as f64 / f64::from(SAMPLE_RATE)).sin())
                    as f32;
                [value, value]
            })
            .collect()
    }

    fn measure(parts: &[Vec<f32>]) -> Loudness {
        let mut meter = LoudnessMeter::new();
        for part in parts {
            meter.push(part);
        }
        meter.finish(None)
    }

    #[test]
    fn stereo_sine_at_minus_23_dbfs_measures_minus_23_lufs() {
        // EBU Tech 3341 test 1.
        let loudness = measure(&[sine(1_000.0, -23.0, 20.0)]);
        let integrated = loudness.integrated_lufs.unwrap();
        assert!((integrated + 23.0).abs() < 0.1, "{integrated}");
    }

    #[test]
    fn relative_gate_excludes_quiet_passages() {
        // EBU Tech 3341 test 3: the -36 dBFS parts fall below the relative gate.
        let loudness = measure(&[
            sine(1_000.0, -36.0, 10.0),
            sine(1_000.0, -23.0, 60.0),
            sine(1_000.0, -36.0, 10.0),
        ]);
        let integrated = loudness.integrated_lufs.unwrap();
        assert!((integrated + 23.0).abs() < 0.1, "{integrated}");
    }

    #[test]
    fn loudness_range_spans_two_levels() {
        // EBU Tech 3342 test 1: 20 s at -20 dBFS then 20 s at -30 dBFS.
        let loudness = measure(&[sine(1_000.0, -20.0, 20.0), sine(1_000.0, -30.0, 20.0)]);
        let range = loudness.loudness_range_lu.unwrap();
        assert!((range - 10.0).abs() < 1.0, "{range}");
    }

    #[test]
    fn histogram_reproduces_integrated_loudness() {
        let loudness = measure(&[
            sine(440.0, -14.0, 30.0),
            sine(3_000.0, -31.0, 15.0),
            sine(100.0, -20.0, 20.0),
        ]);
        let exact = loudness.integrated_lufs.unwrap();
        let binned = integrated_from_histogram(&loudness.histogram).unwrap();
        assert!((exact - binned).abs() < 0.05, "{exact} vs {binned}");
    }

    #[test]
    fn silence_has_no_loudness() {
        let loudness = measure(&[vec![0.0; 96_000 * 2]]);
        assert_eq!(loudness.integrated_lufs, None);
        assert_eq!(loudness.loudness_range_lu, None);
        assert!(loudness.histogram.is_empty());
    }
}
