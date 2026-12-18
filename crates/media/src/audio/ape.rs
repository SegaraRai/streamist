//! Monkey's Audio input through the pure-Rust `ape-decoder` crate.

use std::{fs::File, io::BufReader, path::Path};

use ape_decoder::ApeDecoder;

use super::decode::pcm_to_f32;

pub(super) struct ApeSource {
    decoder: ApeDecoder<BufReader<File>>,
    pub sample_rate: u32,
    pub channels: usize,
    pub bits: u16,
    block_align: usize,
    blocks_per_frame: u64,
    next_frame: u32,
    /// Samples to drop from the front of the next frame after a seek.
    skip: usize,
}

impl ApeSource {
    pub fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
        let decoder = ApeDecoder::new(BufReader::new(file))
            .map_err(|error| format!("unsupported Monkey's Audio file: {error}"))?;
        let info = decoder.info();
        Ok(Self {
            sample_rate: info.sample_rate,
            channels: usize::from(info.channels),
            bits: info.bits_per_sample,
            block_align: usize::from(info.block_align),
            blocks_per_frame: u64::from(info.blocks_per_frame),
            next_frame: 0,
            skip: 0,
            decoder,
        })
    }
}

impl super::decode::Source for ApeSource {
    fn total_samples(&self) -> Option<u64> {
        Some(self.decoder.info().total_samples)
    }

    fn seek(&mut self, sample: u64) -> bool {
        match self.decoder.seek(sample) {
            Ok(position) => {
                self.next_frame = position.frame_index;
                self.skip = position.skip_samples as usize;
                true
            }
            Err(_) => false,
        }
    }

    fn next(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String> {
        if self.next_frame >= self.decoder.total_frames() {
            return Ok(None);
        }
        let frame = self.next_frame;
        let pcm = self
            .decoder
            .decode_frame(frame)
            .map_err(|error| format!("corrupt audio: {error}"))?;
        self.next_frame += 1;
        let skip = std::mem::take(&mut self.skip).min(pcm.len() / self.block_align);
        out.clear();
        pcm_to_f32(&pcm[skip * self.block_align..], self.bits, out)?;
        Ok(Some(u64::from(frame) * self.blocks_per_frame + skip as u64))
    }
}
