use std::{fs::File, path::Path};

use symphonia::core::{
    audio::Channels,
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

use super::{
    super::encode,
    Source,
    mp4::{self, Gapless},
    opus::OpusDecoder,
};

enum Codec {
    Symphonia(Box<dyn symphonia::core::codecs::audio::AudioDecoder>),
    Opus(OpusDecoder),
}

/// How far before a seek target decoding starts, in samples: lossy frames overlap, so the first
/// frame after a seek lacks what the one before it would add.
const PREROLL: u64 = 4_096;

pub(super) struct SymphoniaSource {
    format: Box<dyn FormatReader>,
    codec: Codec,
    pub(super) codec_name: String,
    pub(super) lossless: bool,
    pub(super) bit_depth: Option<u8>,
    track_id: u32,
    pub(super) sample_rate: u32,
    pub(super) channels: Channels,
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
    pub(super) fn open(path: &Path) -> Result<Self, String> {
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
                sample_rate: encode::opus::SAMPLE_RATE,
                channels: decoder.channels.clone(),
                // Ogg counts the samples before the recording in its length, and Matroska does not.
                total_samples: if ogg {
                    total_samples.map(|total| total.saturating_sub(decoder.pre_skip))
                } else {
                    total_samples
                },
                media_samples,
                // Containers disagree on whether timestamps include encoder delay, so track
                // position by decoded sample count and reach ranges by decoding sequentially.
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
    use super::super::{
        super::encode::{opus::Encoder, webm},
        Decoder,
    };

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
        // The tone starts immediately because the encoder pre-skip has been trimmed.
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
}
