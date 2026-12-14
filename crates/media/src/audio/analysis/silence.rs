//! Where the audible part of a track starts and ends, and the long silences inside it.

use serde::{Deserialize, Serialize};

use crate::audio::SAMPLE_RATE;

/// 10 ms windows; a window is audible when its sample peak exceeds -60 dBFS.
const WINDOW: usize = SAMPLE_RATE as usize / 100;
const THRESHOLD: f32 = 0.001;
/// Inner silences at least this long are reported, at most `MAX_GAPS` of them.
const MIN_GAP_WINDOWS: u64 = 200;
const MAX_GAPS: usize = 32;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Silence {
    /// Start of the first audible window; absent when nothing is audible.
    pub audible_start_ms: Option<u64>,
    /// End of the last audible window.
    pub audible_end_ms: Option<u64>,
    /// Silences of two seconds or more between audible windows, in order.
    pub gaps: Vec<Gap>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gap {
    pub start_ms: u64,
    pub end_ms: u64,
}

pub struct SilenceDetector {
    peak: f32,
    filled: usize,
    window: u64,
    first_audible: Option<u64>,
    last_audible: Option<u64>,
    gaps: Vec<Gap>,
}

impl SilenceDetector {
    pub fn new() -> Self {
        Self {
            peak: 0.0,
            filled: 0,
            window: 0,
            first_audible: None,
            last_audible: None,
            gaps: Vec::new(),
        }
    }

    /// Feed interleaved stereo samples.
    pub fn push(&mut self, samples: &[f32]) {
        for frame in samples.as_chunks::<2>().0 {
            self.peak = self.peak.max(frame[0].abs()).max(frame[1].abs());
            self.filled += 1;
            if self.filled == WINDOW {
                self.close_window();
            }
        }
    }

    fn close_window(&mut self) {
        if self.peak > THRESHOLD {
            if let Some(last) = self.last_audible
                && self.window - last > MIN_GAP_WINDOWS
                && self.gaps.len() < MAX_GAPS
            {
                self.gaps.push(Gap {
                    start_ms: window_ms(last + 1),
                    end_ms: window_ms(self.window),
                });
            }
            self.first_audible.get_or_insert(self.window);
            self.last_audible = Some(self.window);
        }
        self.window += 1;
        self.peak = 0.0;
        self.filled = 0;
    }

    pub fn finish(mut self) -> Silence {
        let total_frames = self.window * WINDOW as u64 + self.filled as u64;
        if self.filled > 0 {
            self.close_window();
        }
        let end_of = |window: u64| {
            ((window + 1) * WINDOW as u64).min(total_frames) * 1_000 / u64::from(SAMPLE_RATE)
        };
        Silence {
            audible_start_ms: self.first_audible.map(window_ms),
            audible_end_ms: self.last_audible.map(end_of),
            gaps: self.gaps,
        }
    }
}

fn window_ms(window: u64) -> u64 {
    window * 10
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(value: f32, seconds: f32) -> Vec<f32> {
        vec![value; (seconds * SAMPLE_RATE as f32) as usize * 2]
    }

    #[test]
    fn finds_audible_bounds_and_hidden_track_gap() {
        let mut detector = SilenceDetector::new();
        for part in [
            seconds(0.0, 1.5),
            seconds(0.2, 3.0),
            seconds(0.0001, 5.0),
            seconds(0.2, 1.0),
            seconds(0.0, 0.25),
        ] {
            detector.push(&part);
        }
        let silence = detector.finish();
        assert_eq!(silence.audible_start_ms, Some(1_500));
        assert_eq!(silence.audible_end_ms, Some(10_500));
        assert_eq!(
            silence.gaps,
            vec![Gap {
                start_ms: 4_500,
                end_ms: 9_500
            }]
        );
    }

    #[test]
    fn short_pauses_are_not_gaps() {
        let mut detector = SilenceDetector::new();
        for part in [seconds(0.2, 1.0), seconds(0.0, 1.0), seconds(0.2, 1.0)] {
            detector.push(&part);
        }
        let silence = detector.finish();
        assert!(silence.gaps.is_empty());
        assert_eq!(silence.audible_end_ms, Some(3_000));
    }

    #[test]
    fn silence_has_no_audible_part() {
        let mut detector = SilenceDetector::new();
        detector.push(&seconds(0.0, 2.0));
        let silence = detector.finish();
        assert_eq!(silence.audible_start_ms, None);
        assert_eq!(silence.audible_end_ms, None);
    }
}
