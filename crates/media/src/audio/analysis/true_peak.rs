//! True peak after ITU-R BS.1770-4 annex 2: the sample peak of the signal upsampled four
//! times, here through a 96-tap Kaiser-windowed sinc instead of the annex's 48-tap example.

const PHASES: usize = 4;
const TAPS: usize = 24;
/// Passband edge as a fraction of the input sample rate.
const CUTOFF: f64 = 0.45;
const KAISER_BETA: f64 = 8.0;

pub struct TruePeakMeter {
    coefficients: [[f64; TAPS]; PHASES],
    /// The last `TAPS` input samples of each channel, newest at `position`.
    history: [[f64; TAPS]; 2],
    position: usize,
    peak: f64,
}

impl TruePeakMeter {
    pub fn new() -> Self {
        let length = PHASES * TAPS;
        let centre = (length - 1) as f64 / 2.0;
        let cutoff = CUTOFF / PHASES as f64;
        let prototype: Vec<f64> = (0..length)
            .map(|n| {
                let offset = n as f64 - centre;
                let ratio = 2.0 * n as f64 / (length - 1) as f64 - 1.0;
                let window =
                    bessel_i0(KAISER_BETA * (1.0 - ratio * ratio).sqrt()) / bessel_i0(KAISER_BETA);
                2.0 * cutoff * sinc(2.0 * cutoff * offset) * window
            })
            .collect();
        let mut coefficients = [[0.0; TAPS]; PHASES];
        for (phase, row) in coefficients.iter_mut().enumerate() {
            for (tap, coefficient) in row.iter_mut().enumerate() {
                *coefficient = prototype[tap * PHASES + phase];
            }
            // Unity gain at DC in every phase.
            let sum: f64 = row.iter().sum();
            row.iter_mut().for_each(|coefficient| *coefficient /= sum);
        }
        Self {
            coefficients,
            history: [[0.0; TAPS]; 2],
            position: 0,
            peak: 0.0,
        }
    }

    /// Feed interleaved stereo samples.
    pub fn push(&mut self, samples: &[f32]) {
        for frame in samples.as_chunks::<2>().0 {
            self.position = (self.position + 1) % TAPS;
            for (channel, &sample) in frame.iter().enumerate() {
                self.history[channel][self.position] = f64::from(sample);
                self.peak = self.peak.max(f64::from(sample.abs()));
                for row in &self.coefficients {
                    let mut sum = 0.0;
                    for (tap, coefficient) in row.iter().enumerate() {
                        let index = (self.position + TAPS - tap) % TAPS;
                        sum += coefficient * self.history[channel][index];
                    }
                    self.peak = self.peak.max(sum.abs());
                }
            }
        }
    }

    /// The true peak in dBTP; silence has none.
    pub fn finish(self) -> Option<f64> {
        (self.peak > 0.0).then(|| 20.0 * self.peak.log10())
    }
}

fn sinc(x: f64) -> f64 {
    if x == 0.0 {
        1.0
    } else {
        let angle = std::f64::consts::PI * x;
        angle.sin() / angle
    }
}

/// The zeroth-order modified Bessel function of the first kind, by its power series.
fn bessel_i0(x: f64) -> f64 {
    let quarter_square = x * x / 4.0;
    let mut term = 1.0;
    let mut sum = 1.0;
    for k in 1..64 {
        term *= quarter_square / (k * k) as f64;
        sum += term;
        if term < sum * 1e-17 {
            break;
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;

    fn measure(samples: &[f32]) -> f64 {
        let mut meter = TruePeakMeter::new();
        meter.push(samples);
        meter.finish().unwrap()
    }

    #[test]
    fn finds_the_peak_between_samples() {
        // A quarter-rate sine sampled 45 degrees off its crests: every sample sits 3 dB below
        // the -6 dBFS peak of the waveform.
        let amplitude = 0.5f64;
        let samples: Vec<f32> = (0..48_000)
            .flat_map(|n| {
                let value = (amplitude
                    * (std::f64::consts::FRAC_PI_2 * n as f64 + std::f64::consts::FRAC_PI_4).sin())
                    as f32;
                [value, value]
            })
            .collect();
        let sample_peak = 20.0 * f64::from(samples[0].abs()).log10();
        assert!((sample_peak + 9.03).abs() < 0.01, "{sample_peak}");
        let true_peak = measure(&samples);
        assert!((true_peak + 6.02).abs() < 0.2, "{true_peak}");
    }

    #[test]
    fn low_frequencies_match_the_sample_peak() {
        let samples: Vec<f32> = (0..48_000)
            .flat_map(|n| {
                let value =
                    (0.25 * (std::f64::consts::TAU * 100.0 * n as f64 / 48_000.0).sin()) as f32;
                [value, -value]
            })
            .collect();
        let true_peak = measure(&samples);
        assert!(
            (true_peak - 20.0 * 0.25f64.log10()).abs() < 0.05,
            "{true_peak}"
        );
    }

    #[test]
    fn silence_has_no_peak() {
        let mut meter = TruePeakMeter::new();
        meter.push(&[0.0; 4_800]);
        assert_eq!(meter.finish(), None);
    }
}
