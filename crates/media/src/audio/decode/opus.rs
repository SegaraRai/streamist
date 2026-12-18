//! Opus input through the statically linked libopus, for the containers symphonia demuxes.

use std::ffi::c_int;

use streamist_media_sys as sys;
use symphonia::core::audio::{Channels, Position};

use super::super::encode::opus::SAMPLE_RATE;

/// The longest packet, 120 ms, in samples per channel.
const MAX_FRAMES: usize = 5_760;

/// The speakers of mapping family 1 for each channel count, in the order streams hold them (RFC
/// 7845, section 5.1.1.2).
const LAYOUTS: [&[Position]; 8] = {
    const L: Position = Position::FRONT_LEFT;
    const R: Position = Position::FRONT_RIGHT;
    const C: Position = Position::FRONT_CENTER;
    const LFE: Position = Position::LFE1;
    const RL: Position = Position::REAR_LEFT;
    const RR: Position = Position::REAR_RIGHT;
    const RC: Position = Position::REAR_CENTER;
    const SL: Position = Position::SIDE_LEFT;
    const SR: Position = Position::SIDE_RIGHT;
    [
        &[C],
        &[L, R],
        &[L, C, R],
        &[L, R, RL, RR],
        &[L, C, R, RL, RR],
        &[L, C, R, RL, RR, LFE],
        &[L, C, R, SL, SR, RC, LFE],
        &[L, C, R, SL, SR, RL, RR, LFE],
    ]
};

pub(super) struct OpusDecoder {
    handle: *mut sys::OpusMSDecoder,
    pub channels: Channels,
    count: usize,
    /// Samples at the start that only prepare the decoder.
    pub pre_skip: u64,
}

// The decoder is owned by this value and only used from one thread at a time.
unsafe impl Send for OpusDecoder {}

impl OpusDecoder {
    /// `head` is the stream's `OpusHead`.
    pub fn new(head: &[u8]) -> Result<Self, String> {
        let unsupported = || "unsupported Opus stream".to_owned();
        if head.len() < 19 || !head.starts_with(b"OpusHead") {
            return Err(unsupported());
        }
        let count = usize::from(head[9]);
        let pre_skip = u64::from(u16::from_le_bytes([head[10], head[11]]));
        let gain = i16::from_le_bytes([head[16], head[17]]);
        let (streams, coupled, table) = match head[18] {
            0 if (1..=2).contains(&count) => (1, head[9] - 1, &[0u8, 1][..count]),
            1 if (1..=LAYOUTS.len()).contains(&count) => (
                *head.get(19).ok_or_else(unsupported)?,
                *head.get(20).ok_or_else(unsupported)?,
                head.get(21..21 + count).ok_or_else(unsupported)?,
            ),
            _ => return Err(unsupported()),
        };
        // Decode into the order of the positions' bits, which every other source uses.
        let layout = LAYOUTS[count - 1];
        let mut order: Vec<usize> = (0..count).collect();
        order.sort_by_key(|&channel| layout[channel].bits());
        let mapping: Vec<u8> = order.iter().map(|&channel| table[channel]).collect();
        let channels = if count == 1 {
            Channels::Discrete(1)
        } else {
            Channels::Positioned(layout.iter().fold(Position::empty(), |mask, &p| mask | p))
        };
        let mut error: c_int = 0;
        // SAFETY: `mapping` holds `count` entries, and libopus checks them against the streams.
        let handle = unsafe {
            sys::opus_multistream_decoder_create(
                SAMPLE_RATE as i32,
                count as c_int,
                c_int::from(streams),
                c_int::from(coupled),
                mapping.as_ptr(),
                &mut error,
            )
        };
        if error != sys::OPUS_OK || handle.is_null() {
            return Err(unsupported());
        }
        let decoder = Self {
            handle,
            channels,
            count,
            pre_skip,
        };
        // SAFETY: the handle is valid and the request takes one 32-bit integer.
        let status = unsafe {
            sys::opus_multistream_decoder_ctl(handle, sys::OPUS_SET_GAIN_REQUEST, c_int::from(gain))
        };
        if status != sys::OPUS_OK {
            return Err(unsupported());
        }
        Ok(decoder)
    }

    /// Replace `out` with the packet's samples, interleaved.
    pub fn decode(&mut self, packet: &[u8], out: &mut Vec<f32>) -> Result<(), String> {
        out.resize(MAX_FRAMES * self.count, 0.0);
        let length = i32::try_from(packet.len()).map_err(|_| "corrupt audio: oversized packet")?;
        // SAFETY: `out` has room for `MAX_FRAMES` samples of every channel.
        let frames = unsafe {
            sys::opus_multistream_decode_float(
                self.handle,
                packet.as_ptr(),
                length,
                out.as_mut_ptr(),
                MAX_FRAMES as c_int,
                0,
            )
        };
        let frames = usize::try_from(frames)
            .map_err(|_| format!("corrupt audio: Opus decoding failed ({frames})"))?;
        out.truncate(frames * self.count);
        Ok(())
    }
}

impl Drop for OpusDecoder {
    fn drop(&mut self) {
        // SAFETY: the handle came from `opus_multistream_decoder_create` and is freed once.
        unsafe { sys::opus_multistream_decoder_destroy(self.handle) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(channels: u8, family: u8, table: &[u8]) -> Vec<u8> {
        let mut head = b"OpusHead\x01".to_vec();
        head.push(channels);
        head.extend(312u16.to_le_bytes());
        head.extend(48_000u32.to_le_bytes());
        head.extend(0i16.to_le_bytes());
        head.push(family);
        head.extend(table);
        head
    }

    #[test]
    fn opens_stereo_and_surround_streams() {
        let stereo = OpusDecoder::new(&head(2, 0, &[])).unwrap();
        assert_eq!((stereo.count, stereo.pre_skip), (2, 312));
        let surround = OpusDecoder::new(&head(6, 1, &[4, 2, 0, 4, 1, 2, 3, 5])).unwrap();
        assert_eq!(surround.channels.count(), 6);
    }

    #[test]
    fn rejects_malformed_headers() {
        for head in [
            head(0, 0, &[]),
            head(3, 0, &[]),
            head(6, 1, &[4, 2, 0]),
            head(2, 1, &[1, 1, 0, 9]),
            b"OpusHead".to_vec(),
        ] {
            assert!(OpusDecoder::new(&head).is_err());
        }
    }

    #[test]
    fn rejects_corrupt_packets() {
        let mut decoder = OpusDecoder::new(&head(2, 0, &[])).unwrap();
        assert!(decoder.decode(&[0xff, 0xff], &mut Vec::new()).is_err());
    }
}
