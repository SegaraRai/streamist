use super::{
    ALGORITHM, Analysis, Signal, loudness::LoudnessMeter, round, silence::SilenceDetector,
    source::SourceAnalysis, true_peak::TruePeakMeter, waveform::WaveformBuilder,
};

/// Measures the 48 kHz stereo output signal.
pub struct OutputAnalyzer {
    loudness: LoudnessMeter,
    true_peak: TruePeakMeter,
    silence: SilenceDetector,
    waveform: WaveformBuilder,
    side: f64,
    total: f64,
    sum_ll: f64,
    sum_rr: f64,
    sum_lr: f64,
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
            sum_ll: 0.0,
            sum_rr: 0.0,
            sum_lr: 0.0,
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
            self.sum_ll += left * left;
            self.sum_rr += right * right;
            self.sum_lr += left * right;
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
                effective_bit_depth: source.effective_bit_depth,
                stereo_correlation: (self.sum_ll > 0.0 && self.sum_rr > 0.0).then(|| {
                    round((self.sum_lr / (self.sum_ll * self.sum_rr).sqrt()).clamp(-1.0, 1.0))
                }),
            },
            spectrum: Some(source.spectrum),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{super::SourceAnalyzer, *};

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
        let analysis = analyzer.finish(48_000, SourceAnalyzer::new(1, 48_000).finish());
        assert!(analysis.signal.mono);
        assert_eq!(analysis.signal.stereo_correlation, Some(1.0));
        assert_eq!(analysis.algorithm, ALGORITHM);

        let mut inverted = OutputAnalyzer::new();
        let inv_samples: Vec<f32> = (0..4_800)
            .flat_map(|n| {
                let value = (n as f32 * 0.05).sin() * 0.3;
                [value, -value]
            })
            .collect();
        inverted.push(&inv_samples);
        assert_eq!(
            inverted
                .finish(48_000, SourceAnalyzer::new(2, 48_000).finish())
                .signal
                .stereo_correlation,
            Some(-1.0)
        );
    }
}
