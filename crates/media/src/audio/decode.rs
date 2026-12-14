use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use symphonia::core::{
    audio::{Channels, Position},
    codecs::{CodecParameters, audio::AudioDecoderOptions},
    errors::Error as SymphoniaError,
    formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType, probe::Hint},
    io::MediaSourceStream,
    meta::MetadataOptions,
    units::Timestamp,
};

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

/// Formats decoded outside symphonia. They are recognised by content, because downloaded
/// inputs carry no file name; symphonia probes everything else by content itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Container {
    Ape,
    Tak,
    Tta,
    WavPack,
    /// Anything symphonia demuxes: FLAC, WAV, AIFF, CAF, MP4/ALAC/AAC, MP3, Ogg, Matroska.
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
    matrix: Vec<[f32; 2]>,
    scratch: Vec<f32>,
}

impl Decoder {
    /// Stream duration, when the container records it.
    pub fn duration_ms(&self) -> Option<u64> {
        let samples = self.source.total_samples()?;
        Some((u128::from(samples) * 1000 / u128::from(self.sample_rate)) as u64)
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        Self::open_container(path, Container::detect(path)?)
    }

    pub(super) fn open_container(path: &Path, container: Container) -> Result<Self, String> {
        let (source, sample_rate, channels): (Box<dyn Source>, _, _) = match container {
            Container::Ape => {
                let source = super::ape::ApeSource::open(path)?;
                let (rate, channels) = (source.sample_rate, source.channels);
                (Box::new(source), rate, wave_channels(channels))
            }
            Container::WavPack => {
                let source = super::wavpack::WavpackSource::open(path)?;
                let (rate, channels) = (source.sample_rate, source.channels.clone());
                (Box::new(source), rate, channels)
            }
            Container::Tta => {
                let source = super::tta::TtaSource::open(path)?;
                let (rate, channels) = (source.sample_rate, source.channels.clone());
                (Box::new(source), rate, channels)
            }
            Container::Tak => {
                let source = super::tak::TakSource::open(path)?;
                let (rate, channels) = (source.sample_rate, source.channels.clone());
                (Box::new(source), rate, channels)
            }
            Container::Other => {
                let source = SymphoniaSource::open(path)?;
                let (rate, channels) = (source.sample_rate, source.channels.clone());
                (Box::new(source), rate, channels)
            }
        };
        Ok(Self {
            source,
            sample_rate,
            matrix: stereo_matrix(&channels),
            scratch: Vec::new(),
        })
    }

    pub(super) fn tags(&mut self, path: &Path) -> crate::tags::SourceTags {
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

struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::audio::AudioDecoder>,
    track_id: u32,
    sample_rate: u32,
    channels: Channels,
    total_samples: Option<u64>,
    /// Packet timestamps count samples, so positions survive seeking.
    sample_timestamps: bool,
    position: u64,
}

impl SymphoniaSource {
    fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
        let stream = MediaSourceStream::new(Box::new(file), Default::default());
        let hint = Hint::new();
        let format = symphonia::default::get_probe()
            .probe(
                &hint,
                stream,
                FormatOptions::default(),
                MetadataOptions::default(),
            )
            .map_err(|error| format!("unsupported audio container: {error}"))?;
        let track = format
            .default_track(TrackType::Audio)
            .ok_or("no audio track")?;
        let Some(CodecParameters::Audio(params)) = &track.codec_params else {
            return Err("no audio codec parameters".into());
        };
        let track_id = track.id;
        let sample_timestamps = track.time_base.is_some_and(|base| {
            base.numer.get() == 1
                && params
                    .sample_rate
                    .is_some_and(|rate| base.denom.get() == rate)
        });
        let params = params.clone();
        let sample_rate = params.sample_rate.ok_or("unknown sample rate")?;
        let total_samples = match (track.duration, track.time_base) {
            (Some(duration), Some(base)) => Some(
                (u128::from(duration.get())
                    * u128::from(base.numer.get())
                    * u128::from(sample_rate)
                    / u128::from(base.denom.get())) as u64,
            ),
            _ => track.num_frames,
        };
        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(&params, &AudioDecoderOptions::default())
            .map_err(|error| format!("unsupported audio codec: {error}"))?;
        Ok(Self {
            format,
            decoder,
            track_id,
            sample_rate,
            channels: params.channels.clone().ok_or("unknown channel layout")?,
            total_samples,
            sample_timestamps,
            position: 0,
        })
    }
}

impl Source for SymphoniaSource {
    fn format_reader(&mut self) -> Option<&mut dyn FormatReader> {
        Some(self.format.as_mut())
    }

    fn total_samples(&self) -> Option<u64> {
        self.total_samples
    }

    fn seek(&mut self, sample: u64) -> bool {
        if !self.sample_timestamps {
            return false;
        }
        let Ok(ts) = i64::try_from(sample) else {
            return false;
        };
        if self
            .format
            .seek(
                SeekMode::Accurate,
                SeekTo::Timestamp {
                    ts: Timestamp::new(ts),
                    track_id: self.track_id,
                },
            )
            .is_err()
        {
            return false;
        }
        self.decoder.reset();
        true
    }

    fn next(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(packet)) => packet,
                Ok(None) => return Ok(None),
                Err(SymphoniaError::ResetRequired) => {
                    return Err("audio stream parameters changed".into());
                }
                Err(error) => return Err(format!("cannot read audio: {error}")),
            };
            if packet.track_id != self.track_id {
                continue;
            }
            let buffer = match self.decoder.decode(&packet) {
                Ok(buffer) => buffer,
                Err(SymphoniaError::DecodeError(error)) => {
                    return Err(format!("corrupt audio: {error}"));
                }
                Err(error) => return Err(format!("cannot decode audio: {error}")),
            };
            if buffer.frames() == 0 {
                continue;
            }
            let start = if self.sample_timestamps {
                u64::try_from(packet.pts.get()).unwrap_or(0)
            } else {
                self.position
            };
            self.position = start + buffer.frames() as u64;
            out.clear();
            buffer.copy_to_vec_interleaved(out);
            return Ok(Some(start));
        }
    }
}

/// Channel positions for a WAVE-style stream that carries only a channel count.
pub(super) fn wave_channels(count: usize) -> Channels {
    const ORDER: [Position; 11] = [
        Position::FRONT_LEFT,
        Position::FRONT_RIGHT,
        Position::FRONT_CENTER,
        Position::LFE1,
        Position::REAR_LEFT,
        Position::REAR_RIGHT,
        Position::FRONT_LEFT_CENTER,
        Position::FRONT_RIGHT_CENTER,
        Position::REAR_CENTER,
        Position::SIDE_LEFT,
        Position::SIDE_RIGHT,
    ];
    match count {
        1 => Channels::Discrete(1),
        2..=11 => Channels::Positioned(
            ORDER[..count]
                .iter()
                .fold(Position::empty(), |mask, position| mask | *position),
        ),
        _ => Channels::Discrete(count as u16),
    }
}

/// Convert little-endian integer PCM to `f32`, appending to `out`.
pub(super) fn pcm_to_f32(bytes: &[u8], bits: u16, out: &mut Vec<f32>) -> Result<(), String> {
    match bits {
        8 => out.extend(bytes.iter().map(|&byte| (f32::from(byte) - 128.0) / 128.0)),
        16 => out.extend(
            bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&b| f32::from(i16::from_le_bytes(b)) / 32_768.0),
        ),
        24 => out.extend(
            bytes
                .as_chunks::<3>()
                .0
                .iter()
                .map(|b| (i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8) as f32 / 8_388_608.0),
        ),
        32 => out.extend(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&b| i32::from_le_bytes(b) as f32 / 2_147_483_648.0),
        ),
        _ => return Err(format!("unsupported sample size: {bits} bits")),
    }
    Ok(())
}

/// Per-channel (left, right) gains for a stereo downmix.
///
/// Mirrors FFmpeg's default rematrixing: front channels pass through, centre and surround
/// channels contribute at -3 dB, LFE is dropped, and rows are normalised so the mix cannot
/// clip when every input is at full scale.
fn stereo_matrix(channels: &Channels) -> Vec<[f32; 2]> {
    const HALF: f32 = std::f32::consts::FRAC_1_SQRT_2;
    let count = channels.count();
    let mut matrix = match channels {
        Channels::Positioned(positions) if count > 2 => (0..32)
            .map(|bit| Position::from_bits_truncate(1 << bit))
            .filter(|position| !position.is_empty() && positions.contains(*position))
            .map(|position| {
                if position == Position::FRONT_LEFT {
                    [1.0, 0.0]
                } else if position == Position::FRONT_RIGHT {
                    [0.0, 1.0]
                } else if position.intersects(Position::LFE1 | Position::LFE2) {
                    [0.0, 0.0]
                } else if position.intersects(
                    Position::REAR_LEFT
                        | Position::SIDE_LEFT
                        | Position::FRONT_LEFT_CENTER
                        | Position::FRONT_LEFT_WIDE
                        | Position::TOP_FRONT_LEFT
                        | Position::TOP_REAR_LEFT
                        | Position::TOP_SIDE_LEFT
                        | Position::BOTTOM_FRONT_LEFT,
                ) {
                    [HALF, 0.0]
                } else if position.intersects(
                    Position::REAR_RIGHT
                        | Position::SIDE_RIGHT
                        | Position::FRONT_RIGHT_CENTER
                        | Position::FRONT_RIGHT_WIDE
                        | Position::TOP_FRONT_RIGHT
                        | Position::TOP_REAR_RIGHT
                        | Position::TOP_SIDE_RIGHT
                        | Position::BOTTOM_FRONT_RIGHT,
                ) {
                    [0.0, HALF]
                } else {
                    [HALF, HALF]
                }
            })
            .collect(),
        _ if count == 1 => vec![[1.0, 1.0]],
        _ => (0..count)
            .map(|index| match index {
                0 => [1.0, 0.0],
                1 => [0.0, 1.0],
                _ => [0.0, 0.0],
            })
            .collect(),
    };
    for side in 0..2 {
        let sum: f32 = matrix.iter().map(|gains| gains[side]).sum();
        if sum > 1.0 {
            for gains in &mut matrix {
                gains[side] /= sum;
            }
        }
    }
    matrix
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmix_keeps_stereo_and_normalises_surround() {
        let stereo = stereo_matrix(&Channels::Positioned(
            Position::FRONT_LEFT | Position::FRONT_RIGHT,
        ));
        assert_eq!(stereo, vec![[1.0, 0.0], [0.0, 1.0]]);
        assert_eq!(stereo_matrix(&Channels::Discrete(1)), vec![[1.0, 1.0]]);
        let surround = stereo_matrix(&Channels::Positioned(
            Position::FRONT_LEFT
                | Position::FRONT_RIGHT
                | Position::FRONT_CENTER
                | Position::LFE1
                | Position::SIDE_LEFT
                | Position::SIDE_RIGHT,
        ));
        let left: f32 = surround.iter().map(|gains| gains[0]).sum();
        assert!((left - 1.0).abs() < 1e-6);
        assert_eq!(surround[3], [0.0, 0.0]);
    }
}
