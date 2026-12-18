use std::path::PathBuf;

use super::{analysis::Analysis, encode::opus};

/// A section of the source to encode, in source samples, with silence added around it in
/// output samples (CUE pregap and gap directives).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
    pub start: u64,
    pub end: Option<u64>,
    pub prepend: u64,
    pub append: u64,
}

impl Range {
    /// Convert a millisecond range.
    pub fn from_milliseconds(sample_rate: u32, start: u64, end: Option<u64>) -> Self {
        let source = |ms: u64| (u128::from(ms) * u128::from(sample_rate) / 1_000) as u64;
        Self {
            start: source(start),
            end: end.map(source),
            prepend: 0,
            append: 0,
        }
    }

    /// Convert a frame range with time base `time_base` (75 for CUE sheets).
    pub fn from_frames(
        sample_rate: u32,
        time_base: u16,
        start: u64,
        end: Option<u64>,
        prepend: u64,
        append: u64,
    ) -> Self {
        let source = |frames: u64| frames * u64::from(sample_rate) / u64::from(time_base);
        let output = |frames: u64| frames * u64::from(opus::SAMPLE_RATE) / u64::from(time_base);
        Self {
            start: source(start),
            end: end.map(source),
            prepend: output(prepend),
            append: output(append),
        }
    }
}

pub struct Variant {
    pub bitrate_kbps: u16,
    pub path: PathBuf,
}

/// One output group: every variant shares the decoded and resampled signal of its range.
pub struct Job {
    pub range: Option<Range>,
    pub variants: Vec<Variant>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Encoded {
    /// Playable 48 kHz samples, excluding encoder delay and padding.
    pub samples: u64,
    pub analysis: Analysis,
}

impl Encoded {
    pub fn duration_ms(&self) -> u64 {
        (self.samples * 1_000).div_ceil(u64::from(opus::SAMPLE_RATE))
    }
}

/// Resource bounds for [`encode`]; the defaults leave both unbounded for local runs.
#[derive(Clone, Copy, Debug, Default)]
pub struct Limits {
    /// Parallel jobs; defaults to half the available cores.
    pub workers: Option<usize>,
    /// Longest accepted source, in milliseconds.
    pub max_source_ms: Option<u64>,
}
