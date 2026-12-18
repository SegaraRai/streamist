//! TAK input through the `streamist-tak` crate.

use std::path::Path;

use streamist_tak::TakReader;
use symphonia::core::audio::{Channels, Position};

pub(super) struct TakSource {
    reader: TakReader,
    pub sample_rate: u32,
    pub channels: Channels,
    pub bit_depth: u8,
    scale: f32,
    frame: Vec<i32>,
}

impl TakSource {
    pub fn open(path: &Path) -> Result<Self, String> {
        let reader =
            TakReader::open(path).map_err(|error| format!("unsupported TAK file: {error}"))?;
        let info = reader.info();
        let channels = if info.channel_mask != 0 && info.channel_mask.count_ones() == info.channels
        {
            Channels::Positioned(Position::from_bits_truncate(info.channel_mask))
        } else {
            super::decode::wave_channels(info.channels as usize)
        };
        Ok(Self {
            sample_rate: info.sample_rate,
            bit_depth: u8::try_from(info.bps).unwrap_or(16),
            scale: 1.0 / (1u32 << (info.bps - 1)) as f32,
            channels,
            reader,
            frame: Vec::new(),
        })
    }
}

impl super::decode::Source for TakSource {
    fn total_samples(&self) -> Option<u64> {
        u64::try_from(self.reader.info().samples)
            .ok()
            .filter(|samples| *samples > 0)
    }

    fn seek(&mut self, sample: u64) -> bool {
        matches!(self.reader.seek(sample), Ok(Some(_)))
    }

    fn next(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String> {
        let position = self
            .reader
            .next_frame(&mut self.frame)
            .map_err(|error| format!("corrupt audio: {error}"))?;
        out.clear();
        out.extend(self.frame.iter().map(|&sample| sample as f32 * self.scale));
        Ok(position)
    }
}
