//! TTA input through the `streamist-tta` crate.

use std::path::Path;

use streamist_tta::TtaReader;
use symphonia::core::audio::{Channels, Position};

pub(super) struct TtaSource {
    reader: TtaReader,
    pub sample_rate: u32,
    pub channels: Channels,
    pub bit_depth: u8,
    scale: f32,
    frame: Vec<i32>,
}

impl TtaSource {
    pub fn open(path: &Path) -> Result<Self, String> {
        let reader =
            TtaReader::open(path).map_err(|error| format!("unsupported TTA file: {error}"))?;
        let info = reader.info();
        // FFmpeg's channel layouts by channel count; five channels has none.
        let mask = match info.channels {
            2 => 0x3,
            3 => 0xb,
            4 => 0x33,
            6 => 0x3f,
            7 => 0x13f,
            8 => 0xff,
            _ => 0,
        };
        let channels = if mask == 0 {
            super::decode::wave_channels(info.channels as usize)
        } else {
            Channels::Positioned(Position::from_bits_truncate(mask))
        };
        Ok(Self {
            sample_rate: info.sample_rate,
            bit_depth: u8::try_from(info.bits_per_sample).unwrap_or(16),
            scale: 1.0 / (1u32 << (info.bits_per_sample.div_ceil(8) * 8 - 1)) as f32,
            channels,
            reader,
            frame: Vec::new(),
        })
    }
}

impl super::decode::Source for TtaSource {
    fn total_samples(&self) -> Option<u64> {
        Some(self.reader.info().samples)
    }

    fn seek(&mut self, sample: u64) -> bool {
        self.reader.seek(sample).is_some()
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
