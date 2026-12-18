use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use symphonia::core::{
    audio::{Channels, Position},
    codecs::{
        CodecParameters,
        audio::{AudioCodecId, AudioDecoderOptions, well_known},
    },
    errors::Error as SymphoniaError,
    formats::{FormatOptions, FormatReader, SeekMode, SeekTo, TrackType, probe::Hint},
    io::MediaSourceStream,
    meta::MetadataOptions,
    units::{Duration, TimeBase, Timestamp},
};

use crate::contract::SourceAudioInfo;

use super::{
    mp4::{self, Gapless},
    opus_input::OpusDecoder,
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

    pub(super) fn open_container(path: &Path, container: Container) -> Result<Self, String> {
        let (source, sample_rate, channels, codec, lossless, bit_depth): (
            Box<dyn Source>,
            _,
            _,
            String,
            bool,
            Option<u8>,
        ) = match container {
            Container::Ape => {
                let source = super::ape::ApeSource::open(path)?;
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
                let source = super::wavpack::WavpackSource::open(path)?;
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
                let source = super::tta::TtaSource::open(path)?;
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
                let source = super::tak::TakSource::open(path)?;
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

enum Codec {
    Symphonia(Box<dyn symphonia::core::codecs::audio::AudioDecoder>),
    Opus(OpusDecoder),
}

/// How far before a seek target decoding starts, in samples: lossy frames overlap, so the first
/// frame after a seek lacks what the one before it would add.
const PREROLL: u64 = 4_096;

struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    codec: Codec,
    codec_name: String,
    lossless: bool,
    bit_depth: Option<u8>,
    track_id: u32,
    sample_rate: u32,
    channels: Channels,
    total_samples: Option<u64>,
    /// The length of the whole file, for containers that do not time their tracks.
    media_samples: Option<u64>,
    /// Packet timestamps count samples, so positions survive seeking.
    sample_timestamps: bool,
    /// Decoded samples so far, including those before the recording.
    position: u64,
    /// Decoded samples before the recording, added by the encoder.
    delay: u64,
}

impl SymphoniaSource {
    fn open(path: &Path) -> Result<Self, String> {
        let file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
        let stream = MediaSourceStream::new(Box::new(file), Default::default());
        let hint = Hint::new();
        let mut format = symphonia::default::get_probe()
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
            (Some(duration), Some(base)) => Some(in_samples(duration, base, sample_rate)),
            _ => track.num_frames,
        };
        // Matroska times only the whole file, rounded: enough for limits, not to cut the end by.
        let media = format.media_info();
        let media_samples = media
            .time_base
            .zip(media.duration)
            .map(|(base, duration)| in_samples(duration, base, sample_rate));
        if params.codec == well_known::CODEC_ID_OPUS {
            let ogg = format.format_info().short_name == "ogg";
            let decoder = OpusDecoder::new(params.extra_data.as_deref().unwrap_or_default())?;
            return Ok(Self {
                format,
                codec_name: "opus".into(),
                lossless: false,
                bit_depth: None,
                track_id,
                sample_rate: super::opus::SAMPLE_RATE,
                channels: decoder.channels.clone(),
                // Ogg counts the samples before the recording in its length, and Matroska does not.
                total_samples: if ogg {
                    total_samples.map(|total| total.saturating_sub(decoder.pre_skip))
                } else {
                    total_samples
                },
                media_samples,
                // Timestamps count the delay in some containers and not in others, so positions
                // come from the samples, and a range is reached by decoding up to it.
                sample_timestamps: false,
                position: 0,
                delay: decoder.pre_skip,
                codec: Codec::Opus(decoder),
            });
        }
        let (codec_name, lossless) = symphonia_codec_info(params.codec);
        let bit_depth = if lossless {
            params
                .bits_per_sample
                .or(params.bits_per_coded_sample)
                .and_then(|bits| u8::try_from(bits).ok())
                .filter(|bits| *bits > 0)
        } else {
            None
        };
        let decoder = symphonia::default::get_codecs()
            .make_audio_decoder(&params, &AudioDecoderOptions::default())
            .map_err(|error| format!("unsupported audio codec: {error}"))?;
        let gapless = mp4::edit_list(path, track_id, sample_rate, total_samples)
            .filter(|gapless| gapless.delay > 0)
            .or_else(|| itunes_gapless(format.as_mut()));
        Ok(Self {
            format,
            codec: Codec::Symphonia(decoder),
            codec_name: codec_name.into(),
            lossless,
            bit_depth,
            track_id,
            sample_rate,
            channels: params.channels.clone().ok_or("unknown channel layout")?,
            total_samples: gapless.map_or(total_samples, |gapless| Some(gapless.samples)),
            media_samples,
            sample_timestamps,
            position: 0,
            delay: gapless.map_or(0, |gapless| gapless.delay),
        })
    }
}

fn in_samples(duration: Duration, base: TimeBase, sample_rate: u32) -> u64 {
    (u128::from(duration.get()) * u128::from(base.numer.get()) * u128::from(sample_rate)
        / u128::from(base.denom.get())) as u64
}

fn itunes_gapless(format: &mut dyn FormatReader) -> Option<Gapless> {
    format
        .metadata()
        .current()?
        .media
        .tags
        .iter()
        .find(|tag| tag.raw.key.ends_with("iTunSMPB"))
        .and_then(|tag| mp4::parse_itunsmpb(&tag.raw.value.to_string()))
}

impl Source for SymphoniaSource {
    fn format_reader(&mut self) -> Option<&mut dyn FormatReader> {
        Some(self.format.as_mut())
    }

    fn total_samples(&self) -> Option<u64> {
        self.total_samples.or(self.media_samples)
    }

    fn seek(&mut self, sample: u64) -> bool {
        if !self.sample_timestamps {
            return false;
        }
        let target = (sample + self.delay).saturating_sub(PREROLL);
        let Ok(ts) = i64::try_from(target) else {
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
        if let Codec::Symphonia(decoder) = &mut self.codec {
            decoder.reset();
        }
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
            out.clear();
            match &mut self.codec {
                Codec::Symphonia(decoder) => match decoder.decode(&packet) {
                    Ok(buffer) => buffer.copy_to_vec_interleaved(out),
                    Err(SymphoniaError::DecodeError(error)) => {
                        return Err(format!("corrupt audio: {error}"));
                    }
                    Err(error) => return Err(format!("cannot decode audio: {error}")),
                },
                Codec::Opus(decoder) => decoder.decode(&packet.data, out)?,
            }
            let channels = self.channels.count();
            let start = if self.sample_timestamps {
                u64::try_from(packet.pts.get()).unwrap_or(0)
            } else {
                self.position
            };
            self.position = start + (out.len() / channels) as u64;
            // Keep only the recording: the encoder added samples before it, and after it to fill
            // its last packet.
            if self.delay > 0 {
                let end = self
                    .total_samples
                    .map_or(u64::MAX, |total| self.delay.saturating_add(total));
                let kept = end.saturating_sub(start).min((out.len() / channels) as u64);
                out.truncate(kept as usize * channels);
                let before = self.delay.saturating_sub(start) as usize * channels;
                out.drain(..before.min(out.len()));
            }
            if out.is_empty() {
                continue;
            }
            let start = start.max(self.delay) - self.delay;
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

fn symphonia_codec_info(codec: AudioCodecId) -> (&'static str, bool) {
    match codec {
        well_known::CODEC_ID_FLAC => ("flac", true),
        well_known::CODEC_ID_ALAC => ("alac", true),
        well_known::CODEC_ID_MP1 => ("mp1", false),
        well_known::CODEC_ID_MP2 => ("mp2", false),
        well_known::CODEC_ID_MP3 => ("mp3", false),
        well_known::CODEC_ID_AAC => ("aac", false),
        well_known::CODEC_ID_VORBIS => ("vorbis", false),
        well_known::CODEC_ID_OPUS => ("opus", false),
        well_known::CODEC_ID_PCM_S8
        | well_known::CODEC_ID_PCM_U8
        | well_known::CODEC_ID_PCM_S16LE
        | well_known::CODEC_ID_PCM_S16BE
        | well_known::CODEC_ID_PCM_U16LE
        | well_known::CODEC_ID_PCM_U16BE
        | well_known::CODEC_ID_PCM_S24LE
        | well_known::CODEC_ID_PCM_S24BE
        | well_known::CODEC_ID_PCM_U24LE
        | well_known::CODEC_ID_PCM_U24BE
        | well_known::CODEC_ID_PCM_S32LE
        | well_known::CODEC_ID_PCM_S32BE
        | well_known::CODEC_ID_PCM_U32LE
        | well_known::CODEC_ID_PCM_U32BE
        | well_known::CODEC_ID_PCM_F32LE
        | well_known::CODEC_ID_PCM_F32BE
        | well_known::CODEC_ID_PCM_F64LE
        | well_known::CODEC_ID_PCM_F64BE => ("pcm", true),
        _ => ("unknown", false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::{opus::Encoder, webm};

    /// One second of a tone as Opus packets, with the encoder delay.
    fn opus_second() -> (usize, Vec<Vec<u8>>) {
        let mut encoder = Encoder::new(96).unwrap();
        let samples: Vec<f32> = (0..48_000)
            .flat_map(|n| [(n as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.5; 2])
            .collect();
        let mut packets = Vec::new();
        encoder.push(&samples, &mut packets).unwrap();
        let delay = encoder.lookahead();
        encoder.finish(&mut packets).unwrap();
        (delay, packets)
    }

    fn ogg_page(sequence: u32, flags: u8, granule: u64, packet: &[u8]) -> Vec<u8> {
        let mut page = b"OggS\0".to_vec();
        page.push(flags);
        page.extend(granule.to_le_bytes());
        page.extend(1u32.to_le_bytes());
        page.extend(sequence.to_le_bytes());
        page.extend([0; 4]);
        page.push((packet.len() / 255 + 1) as u8);
        page.extend(std::iter::repeat_n(255, packet.len() / 255));
        page.push((packet.len() % 255) as u8);
        page.extend(packet);
        let crc = page.iter().fold(0u32, |crc, byte| {
            (0..8).fold(crc ^ (u32::from(*byte) << 24), |crc, _| {
                (crc << 1) ^ if crc >> 31 == 1 { 0x04c1_1db7 } else { 0 }
            })
        });
        page[22..26].copy_from_slice(&crc.to_le_bytes());
        page
    }

    fn ogg(delay: usize, packets: &[Vec<u8>]) -> Vec<u8> {
        let mut head = b"OpusHead\x01\x02".to_vec();
        head.extend((delay as u16).to_le_bytes());
        head.extend(48_000u32.to_le_bytes());
        head.extend([0; 3]);
        let mut out = ogg_page(0, 2, 0, &head);
        out.extend(ogg_page(1, 0, 0, b"OpusTags\0\0\0\0\0\0\0\0"));
        for (index, packet) in packets.iter().enumerate() {
            let last = index + 1 == packets.len();
            let end = (delay + 48_000) as u64;
            let granule = ((index + 1) * 960) as u64;
            out.extend(ogg_page(
                index as u32 + 2,
                if last { 4 } else { 0 },
                if last { end } else { granule },
                packet,
            ));
        }
        out
    }

    fn decoded_frames(name: &str, bytes: &[u8]) -> (u64, usize) {
        let path = std::env::temp_dir().join(format!("streamist-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let mut decoder = Decoder::open(&path).unwrap();
        let duration = decoder.duration_ms().unwrap();
        let mut samples = Vec::new();
        let mut expected = 0;
        while let Some(start) = decoder.next_chunk(&mut samples).unwrap() {
            assert_eq!(start, expected);
            expected = (samples.len() / 2) as u64;
        }
        drop(decoder);
        std::fs::remove_file(&path).unwrap();
        // The tone starts at once: what prepares the decoder is gone.
        assert!(samples[..200].iter().any(|sample| sample.abs() > 0.3));
        (duration, samples.len() / 2)
    }

    #[test]
    fn decodes_the_recording_of_an_ogg_opus_file() {
        let (delay, packets) = opus_second();
        assert_eq!(
            decoded_frames("input.opus", &ogg(delay, &packets)),
            (1_000, 48_000)
        );
    }

    #[test]
    fn decodes_webm_opus_up_to_its_last_packet() {
        let (delay, packets) = opus_second();
        let mut bytes = Vec::new();
        webm::mux_to(&mut bytes, &packets, delay, 48_000).unwrap();
        let (duration, frames) = decoded_frames("input.webm", &bytes);
        assert!((1_000..=1_020).contains(&duration), "{duration}");
        assert!((48_000..48_960).contains(&frames), "{frames}");
    }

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
