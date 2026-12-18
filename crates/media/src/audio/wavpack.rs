//! WavPack input through the statically linked libwavpack.

use std::{ffi::CString, path::Path};

use streamist_media_sys as sys;
use symphonia::core::audio::{Channels, Position};

/// Samples per channel decoded per call.
const CHUNK: u32 = 4096;

pub(super) struct WavpackSource {
    path: CString,
    context: *mut sys::WavpackContext,
    pub sample_rate: u32,
    pub channels: Channels,
    pub bit_depth: u8,
    count: usize,
    float: bool,
    scale: f32,
    buffer: Vec<i32>,
}

// The context is owned by this source and only used from one thread at a time.
unsafe impl Send for WavpackSource {}

fn open(path: &CString) -> Result<*mut sys::WavpackContext, String> {
    let mut error = [0 as std::ffi::c_char; 81];
    let flags = sys::OPEN_WVC | sys::OPEN_NORMALIZE | sys::OPEN_FILE_UTF8 | sys::OPEN_DSD_AS_PCM;
    let context = unsafe { sys::WavpackOpenFileInput(path.as_ptr(), error.as_mut_ptr(), flags, 0) };
    if context.is_null() {
        let message = unsafe { std::ffi::CStr::from_ptr(error.as_ptr()) };
        return Err(format!(
            "unsupported WavPack file: {}",
            message.to_string_lossy()
        ));
    }
    Ok(context)
}

impl WavpackSource {
    pub fn open(path: &Path) -> Result<Self, String> {
        let path = CString::new(path.to_str().ok_or("input path is not UTF-8")?)
            .map_err(|_| "input path contains NUL")?;
        let context = open(&path)?;
        let (rate, count, mask, bytes, mode) = unsafe {
            (
                sys::WavpackGetSampleRate(context),
                sys::WavpackGetNumChannels(context),
                sys::WavpackGetChannelMask(context),
                sys::WavpackGetBytesPerSample(context),
                sys::WavpackGetMode(context),
            )
        };
        let mut source = Self {
            path,
            context,
            sample_rate: rate,
            channels: Channels::Discrete(0),
            bit_depth: (bytes.clamp(1, 4) * 8) as u8,
            count: usize::try_from(count).unwrap_or(0),
            float: mode & sys::MODE_FLOAT != 0,
            scale: 1.0 / (1u64 << (bytes.clamp(1, 4) * 8 - 1)) as f32,
            buffer: Vec::new(),
        };
        if source.count == 0 || rate == 0 {
            return Err("invalid WavPack stream".into());
        }
        let mask = mask as u32 as u64;
        source.channels = if mask != 0 && mask.count_ones() as usize == source.count {
            Channels::Positioned(Position::from_bits_truncate(mask))
        } else {
            super::decode::wave_channels(source.count)
        };
        Ok(source)
    }
}

impl Drop for WavpackSource {
    fn drop(&mut self) {
        unsafe { sys::WavpackCloseFile(self.context) };
    }
}

impl super::decode::Source for WavpackSource {
    fn total_samples(&self) -> Option<u64> {
        if self.context.is_null() {
            return None;
        }
        u64::try_from(unsafe { sys::WavpackGetNumSamples64(self.context) }).ok()
    }

    fn seek(&mut self, sample: u64) -> bool {
        let Ok(sample) = i64::try_from(sample) else {
            return false;
        };
        if unsafe { sys::WavpackSeekSample64(self.context, sample) } != 0 {
            return true;
        }
        // A failed seek leaves the context unusable, so start over from the beginning.
        unsafe { sys::WavpackCloseFile(self.context) };
        match open(&self.path) {
            Ok(context) => self.context = context,
            Err(_) => self.context = std::ptr::null_mut(),
        }
        false
    }

    fn next(&mut self, out: &mut Vec<f32>) -> Result<Option<u64>, String> {
        if self.context.is_null() {
            return Err("cannot reopen WavPack input".into());
        }
        self.buffer.resize(CHUNK as usize * self.count, 0);
        let start = unsafe { sys::WavpackGetSampleIndex64(self.context) };
        let frames =
            unsafe { sys::WavpackUnpackSamples(self.context, self.buffer.as_mut_ptr(), CHUNK) };
        if unsafe { sys::WavpackGetNumErrors(self.context) } != 0 {
            return Err("corrupt audio: WavPack checksum mismatch".into());
        }
        if frames == 0 {
            return Ok(None);
        }
        let samples = &self.buffer[..frames as usize * self.count];
        out.clear();
        if self.float {
            out.extend(samples.iter().map(|&bits| f32::from_bits(bits as u32)));
        } else {
            out.extend(samples.iter().map(|&sample| sample as f32 * self.scale));
        }
        Ok(Some(u64::try_from(start).unwrap_or(0)))
    }
}
