use std::ptr;

use streamist_media_sys as sys;

/// Streaming interleaved-f32 resampler backed by libsoxr at its 20-bit "high quality" recipe,
/// the configuration FFmpeg's `aresample=resampler=soxr` uses by default.
pub struct Resampler {
    handle: sys::soxr_t,
    channels: usize,
    ratio: f64,
}

// The soxr handle is owned exclusively and only used through `&mut self`.
unsafe impl Send for Resampler {}

impl Resampler {
    pub fn new(input_rate: u32, output_rate: u32, channels: usize) -> Result<Self, String> {
        let mut error = ptr::null();
        let handle = unsafe {
            let io = sys::soxr_io_spec(sys::SOXR_FLOAT32_I, sys::SOXR_FLOAT32_I);
            let quality = sys::soxr_quality_spec(sys::SOXR_HQ, 0);
            sys::soxr_create(
                f64::from(input_rate),
                f64::from(output_rate),
                channels as u32,
                &mut error,
                &io,
                &quality,
                ptr::null(),
            )
        };
        if !error.is_null() || handle.is_null() {
            return Err("cannot create resampler".into());
        }
        Ok(Self {
            handle,
            channels,
            ratio: f64::from(output_rate) / f64::from(input_rate),
        })
    }

    /// Resample `input` (interleaved) and append the produced frames to `output`.
    /// An empty `input` flushes the remaining delayed frames.
    pub fn process(&mut self, input: &[f32], output: &mut Vec<f32>) -> Result<(), String> {
        let frames = input.len() / self.channels;
        let flushing = frames == 0;
        let mut consumed = 0;
        loop {
            let remaining = frames - consumed;
            let capacity = ((remaining as f64 * self.ratio) as usize + 1024).max(4096);
            let start = output.len();
            output.resize(start + capacity * self.channels, 0.0);
            let (mut idone, mut odone) = (0usize, 0usize);
            let error = unsafe {
                sys::soxr_process(
                    self.handle,
                    if flushing {
                        ptr::null()
                    } else {
                        input[consumed * self.channels..].as_ptr().cast()
                    },
                    remaining,
                    &mut idone,
                    output[start..].as_mut_ptr().cast(),
                    capacity,
                    &mut odone,
                )
            };
            output.truncate(start + odone * self.channels);
            if !error.is_null() {
                return Err("resampling failed".into());
            }
            consumed += idone;
            // Keep draining while the output buffer filled up completely.
            if odone < capacity && (flushing || consumed >= frames) {
                return Ok(());
            }
        }
    }
}

impl Drop for Resampler {
    fn drop(&mut self) {
        unsafe { sys::soxr_delete(self.handle) };
    }
}
