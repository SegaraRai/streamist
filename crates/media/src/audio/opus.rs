use std::ffi::c_int;

use streamist_media_sys as sys;

pub const SAMPLE_RATE: u32 = 48_000;
/// 20 ms frames at 48 kHz.
pub const FRAME_SAMPLES: usize = 960;
const MAX_PACKET_BYTES: usize = 4_000;

/// Stereo libopus encoder configured exactly like the FFmpeg command it replaces:
/// unconstrained VBR, `application=audio`, 20 ms frames and complexity 10.
pub struct Encoder {
    handle: *mut sys::OpusEncoder,
    pending: Vec<f32>,
    lookahead: usize,
}

unsafe impl Send for Encoder {}

impl Encoder {
    pub fn new(bitrate_kbps: u16) -> Result<Self, String> {
        let mut error: c_int = 0;
        let handle = unsafe {
            sys::opus_encoder_create(
                SAMPLE_RATE as i32,
                2,
                sys::OPUS_APPLICATION_AUDIO,
                &mut error,
            )
        };
        if error != sys::OPUS_OK || handle.is_null() {
            return Err("cannot create Opus encoder".into());
        }
        let mut encoder = Self {
            handle,
            pending: Vec::new(),
            lookahead: 0,
        };
        encoder.ctl(
            sys::OPUS_SET_BITRATE_REQUEST,
            i32::from(bitrate_kbps) * 1_000,
        )?;
        encoder.ctl(sys::OPUS_SET_VBR_REQUEST, 1)?;
        encoder.ctl(sys::OPUS_SET_VBR_CONSTRAINT_REQUEST, 0)?;
        encoder.ctl(sys::OPUS_SET_COMPLEXITY_REQUEST, 10)?;
        encoder.ctl(
            sys::OPUS_SET_EXPERT_FRAME_DURATION_REQUEST,
            sys::OPUS_FRAMESIZE_20_MS,
        )?;
        let mut lookahead: i32 = 0;
        if unsafe { sys::opus_encoder_ctl(handle, sys::OPUS_GET_LOOKAHEAD_REQUEST, &mut lookahead) }
            != sys::OPUS_OK
        {
            return Err("cannot read Opus lookahead".into());
        }
        encoder.lookahead = lookahead as usize;
        Ok(encoder)
    }

    fn ctl(&mut self, request: c_int, value: i32) -> Result<(), String> {
        if unsafe { sys::opus_encoder_ctl(self.handle, request, value) } == sys::OPUS_OK {
            Ok(())
        } else {
            Err(format!("Opus encoder rejected request {request}"))
        }
    }

    /// Encoder delay in 48 kHz samples; the Opus pre-skip.
    pub fn lookahead(&self) -> usize {
        self.lookahead
    }

    /// Queue interleaved stereo samples and return every complete packet.
    pub fn push(&mut self, samples: &[f32], packets: &mut Vec<Vec<u8>>) -> Result<(), String> {
        self.pending.extend_from_slice(samples);
        let whole = self.pending.len() / (FRAME_SAMPLES * 2) * FRAME_SAMPLES * 2;
        for frame in self.pending[..whole].as_chunks::<{ FRAME_SAMPLES * 2 }>().0 {
            packets.push(encode(self.handle, frame)?);
        }
        self.pending.drain(..whole);
        Ok(())
    }

    /// Pad the tail with silence, including enough to flush the lookahead, and return the
    /// final packets.
    pub fn finish(mut self, packets: &mut Vec<Vec<u8>>) -> Result<(), String> {
        let silence = vec![0.0; self.lookahead * 2];
        self.push(&silence, packets)?;
        if !self.pending.is_empty() {
            self.pending.resize(FRAME_SAMPLES * 2, 0.0);
            packets.push(encode(self.handle, &self.pending)?);
            self.pending.clear();
        }
        Ok(())
    }
}

fn encode(handle: *mut sys::OpusEncoder, frame: &[f32]) -> Result<Vec<u8>, String> {
    let mut packet = [0u8; MAX_PACKET_BYTES];
    let written = unsafe {
        sys::opus_encode_float(
            handle,
            frame.as_ptr(),
            FRAME_SAMPLES as c_int,
            packet.as_mut_ptr(),
            MAX_PACKET_BYTES as i32,
        )
    };
    if written < 0 {
        return Err(format!("Opus encoding failed ({written})"));
    }
    // Copy out at the exact size: a truncated 4 kB buffer per 20 ms packet would keep
    // gigabytes of capacity alive for a multi-hour track.
    Ok(packet[..written as usize].to_vec())
}

impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe { sys::opus_encoder_destroy(self.handle) };
    }
}
