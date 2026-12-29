//! Audio: decode any supported source, downmix to stereo, resample to 48 kHz with libsoxr,
//! encode Opus with libopus and mux WebM, for every requested range and bitrate, and analyse
//! each range once on the way.

pub mod analysis;
mod decode;
mod encode;
mod job;
mod pipeline;
mod resample;

pub use analysis::Analysis;
pub use decode::{Container, Decoder};
pub use encode::opus::SAMPLE_RATE;
pub use job::{Encoded, Job, Limits, Range, Variant};
pub use pipeline::{Input, encode, hash_pcm};

use encode::opus::Encoder;
use resample::Resampler;

/// Confirm the statically linked encoder and resampler initialise.
pub fn verify() -> Result<(), String> {
    Encoder::new(96)?;
    Resampler::new(44_100, SAMPLE_RATE, 2)?;
    Ok(())
}
