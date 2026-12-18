use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use crate::contract::SourceAudioInfo;

use super::{
    Source, ape,
    pcm::{stereo_matrix, wave_channels},
    symphonia::SymphoniaSource,
    tak, tta, wavpack,
};

/// Formats decoded outside symphonia. They are recognised by content, because downloaded
/// inputs carry no file name; symphonia probes everything else by content itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Container {
    Ape,
    Tak,
    Tta,
    WavPack,
    /// Anything symphonia demuxes: FLAC, WAV, AIFF, CAF, MP4/ALAC/AAC, MP3, Ogg, Matroska.
    /// Opus in them is decoded by libopus.
    Other,
}

impl Container {
    /// Read the format's magic, after a leading ID3v2 tag if there is one.
    pub fn detect(path: &Path) -> Result<Self, String> {
        let mut file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
        let mut head = [0u8; 10];
        let read = read_up_to(&mut file, &mut head)?;
        if read == head.len() && &head[..3] == b"ID3" {
            let size = head[6..10]
                .iter()
                .fold(0u64, |size, byte| (size << 7) | u64::from(byte & 0x7f));
            let footer = if head[5] & 0x10 != 0 { 10 } else { 0 };
            file.seek(SeekFrom::Start(10 + size + footer))
                .map_err(|error| format!("cannot read input: {error}"))?;
            if read_up_to(&mut file, &mut head[..4])? < 4 {
                return Ok(Self::Other);
            }
        } else if read < 4 {
            return Ok(Self::Other);
        }
        Ok(match &head[..4] {
            b"MAC " => Self::Ape,
            b"tBaK" => Self::Tak,
            b"TTA1" => Self::Tta,
            b"wvpk" => Self::WavPack,
            _ => Self::Other,
        })
    }
}

fn read_up_to(file: &mut File, buffer: &mut [u8]) -> Result<usize, String> {
    let mut filled = 0;
    while filled < buffer.len() {
        match file.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(read) => filled += read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(format!("cannot read input: {error}")),
        }
    }
    Ok(filled)
}

/// Sequential decoder producing interleaved stereo `f32` at the source sample rate.
pub struct Decoder {
    source: Box<dyn Source>,
    pub sample_rate: u32,
    codec: String,
    lossless: bool,
    bit_depth: Option<u8>,
    matrix: Vec<[f32; 2]>,
    scratch: Vec<f32>,
}

impl Decoder {
    /// Stream duration, when the container records it.
    pub fn duration_ms(&self) -> Option<u64> {
        let samples = self.source.total_samples()?;
        Some((u128::from(samples) * 1000 / u128::from(self.sample_rate)) as u64)
    }

    pub fn audio_info(&self, file_bytes: u64) -> SourceAudioInfo {
        let bitrate_kbps = self.duration_ms().and_then(|ms| {
            (ms > 0 && file_bytes > 0).then(|| {
                let kbps = (u128::from(file_bytes) * 8) / u128::from(ms);
                u32::try_from(kbps).unwrap_or(u32::MAX)
            })
        });
        SourceAudioInfo {
            codec: self.codec.clone(),
            lossless: self.lossless,
            sample_rate: self.sample_rate,
            bit_depth: self.bit_depth,
            channels: u16::try_from(self.matrix.len()).unwrap_or(2),
            bitrate_kbps,
        }
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        Self::open_container(path, Container::detect(path)?)
    }

    pub(in crate::audio) fn open_container(
        path: &Path,
        container: Container,
    ) -> Result<Self, String> {
        let (source, sample_rate, channels, codec, lossless, bit_depth): (
            Box<dyn Source>,
            _,
            _,
            String,
            bool,
            Option<u8>,
        ) = match container {
            Container::Ape => {
                let source = ape::ApeSource::open(path)?;
                let (rate, channels, bits) = (
                    source.sample_rate,
                    source.channels,
                    u8::try_from(source.bits).ok(),
                );
                (
                    Box::new(source),
                    rate,
                    wave_channels(channels),
                    "ape".into(),
                    true,
                    bits,
                )
            }
            Container::WavPack => {
                let source = wavpack::WavpackSource::open(path)?;
                let (rate, channels, bits) = (
                    source.sample_rate,
                    source.channels.clone(),
                    source.bit_depth,
                );
                (
                    Box::new(source),
                    rate,
                    channels,
                    "wavpack".into(),
                    true,
                    Some(bits),
                )
            }
            Container::Tta => {
                let source = tta::TtaSource::open(path)?;
                let (rate, channels, bits) = (
                    source.sample_rate,
                    source.channels.clone(),
                    source.bit_depth,
                );
                (
                    Box::new(source),
                    rate,
                    channels,
                    "tta".into(),
                    true,
                    Some(bits),
                )
            }
            Container::Tak => {
                let source = tak::TakSource::open(path)?;
                let (rate, channels, bits) = (
                    source.sample_rate,
                    source.channels.clone(),
                    source.bit_depth,
                );
                (
                    Box::new(source),
                    rate,
                    channels,
                    "tak".into(),
                    true,
                    Some(bits),
                )
            }
            Container::Other => {
                let source = SymphoniaSource::open(path)?;
                let (rate, channels, codec, lossless, bits) = (
                    source.sample_rate,
                    source.channels.clone(),
                    source.codec_name.clone(),
                    source.lossless,
                    source.bit_depth,
                );
                (Box::new(source), rate, channels, codec, lossless, bits)
            }
        };
        Ok(Self {
            source,
            sample_rate,
            codec,
            lossless,
            bit_depth,
            matrix: stereo_matrix(&channels),
            scratch: Vec::new(),
        })
    }

    pub(in crate::audio) fn tags(&mut self, path: &Path) -> crate::tags::SourceTags {
        crate::tags::read_open(path, self.source.format_reader())
    }

    /// Seek to at or before `sample`; see [`Source::seek`].
    pub fn seek(&mut self, sample: u64) -> bool {
        sample != 0 && self.source.seek(sample)
    }

    /// Channels in the source layout.
    pub fn source_channels(&self) -> usize {
        self.matrix.len()
    }

    /// The samples behind the last chunk, interleaved in the source channel layout.
    pub fn source_samples(&self) -> &[f32] {
        &self.scratch
    }

    /// Append the next decoded chunk as interleaved stereo and return the source sample it
    /// starts at, or `None` at the end of the stream.
    pub fn next_chunk(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String> {
        let Some(start) = self.source.next(&mut self.scratch)? else {
            return Ok(None);
        };
        let channels = self.matrix.len();
        out.reserve(self.scratch.len() / channels * 2);
        for frame in self.scratch.chunks_exact(channels) {
            let (mut left, mut right) = (0.0, 0.0);
            for (sample, [to_left, to_right]) in frame.iter().zip(&self.matrix) {
                left += sample * to_left;
                right += sample * to_right;
            }
            out.push(left);
            out.push(right);
        }
        Ok(Some(start))
    }
}
