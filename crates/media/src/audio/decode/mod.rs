//! Decoding every supported source container and codec to PCM.

mod ape;
mod decoder;
mod mp4;
mod opus;
mod pcm;
mod symphonia;
mod tak;
mod tta;
mod wavpack;

pub use decoder::{Container, Decoder};

use ::symphonia::core::formats::FormatReader;

/// Raw decoded audio in the source channel layout.
pub(super) trait Source: Send {
    fn format_reader(&mut self) -> Option<&mut dyn FormatReader> {
        None
    }

    /// Seek to at or before `sample`. Returns `false` when the source cannot seek, in which case
    /// decoding continues from the current position.
    fn seek(&mut self, sample: u64) -> bool;
    /// Replace `out` with the next chunk of interleaved samples and return the source sample it
    /// starts at, or `None` at the end of the stream.
    fn next(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String>;
    /// Samples per channel in the stream, when the container records it.
    fn total_samples(&self) -> Option<u64>;
}
