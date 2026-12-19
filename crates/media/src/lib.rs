//! In-process media processing: audio transcoding, tags and artwork, and image variants.
//! Codecs are pure Rust or statically linked C libraries; nothing runs as a subprocess.

pub mod audio;
pub mod contract;
pub mod image;
pub mod tags;

pub fn encode_base64(bytes: &[u8]) -> String {
    audio::analysis::base64(bytes)
}
