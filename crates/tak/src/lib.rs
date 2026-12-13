//! TAK decoder. See README.md for provenance and licensing.

mod bits;
mod codec0;
mod frame;

use std::{
    fmt,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use bits::Bits;
use frame::{FrameDecoder, crc24, parse_header, parse_streaminfo};

pub use frame::StreamInfo;

#[derive(Debug)]
pub struct Error(String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

fn invalid(message: &str) -> Error {
    Error(message.to_owned())
}

const METADATA_END: u8 = 0;
const METADATA_STREAMINFO: u8 = 1;
const METADATA_LAST_FRAME: u8 = 7;
const FRAME_NUMBER_BITS: u32 = 21;
/// Largest frame header, including a stream info block and its padding.
const MAX_HEADER_BYTES: usize = 64;
const READ_CHUNK: usize = 4 << 20;

/// A TAK file opened for sequential decoding with seeking.
pub struct TakReader {
    file: File,
    info: StreamInfo,
    data_start: u64,
    data_end: u64,
    buffer: Vec<u8>,
    buffer_start: u64,
    next: u64,
    /// Full index of the frame expected at `next`, to extend the 21-bit frame number.
    next_frame: u64,
    decoder: FrameDecoder,
}

impl TakReader {
    pub fn open(path: &Path) -> Result<Self> {
        let mut file = File::open(path).map_err(|error| Error(format!("cannot open: {error}")))?;
        let file_len = file
            .metadata()
            .map_err(|error| Error(format!("cannot stat: {error}")))?
            .len();
        let mut magic = [0; 4];
        read_exact(&mut file, &mut magic)?;
        if &magic != b"tBaK" {
            return Err(invalid("not a TAK file"));
        }
        let mut info = None;
        // Relative to the start of the audio data.
        let mut last_frame_end = None;
        let mut position = 4u64;
        loop {
            let mut head = [0; 4];
            read_exact(&mut file, &mut head)?;
            position += 4;
            let kind = head[0] & 0x7f;
            let size = u64::from(u32::from_le_bytes([head[1], head[2], head[3], 0]));
            match kind {
                METADATA_END => break,
                METADATA_STREAMINFO | METADATA_LAST_FRAME => {
                    if size <= 3 || size > 1 << 16 {
                        return Err(invalid("invalid metadata block"));
                    }
                    let mut block = vec![0; size as usize];
                    read_exact(&mut file, &mut block)?;
                    let (body, crc) = block.split_at(block.len() - 3);
                    if crc24(body) != u32::from_le_bytes([crc[0], crc[1], crc[2], 0]) {
                        return Err(invalid("metadata block checksum mismatch"));
                    }
                    let mut bits = Bits::new(body);
                    if kind == METADATA_STREAMINFO {
                        info = Some(parse_streaminfo(&mut bits)?);
                    } else if size == 11 {
                        last_frame_end = Some(bits.bits64(40) + u64::from(bits.bits(24)));
                    }
                }
                _ => {
                    file.seek(SeekFrom::Current(size as i64))
                        .map_err(|error| Error(format!("cannot seek: {error}")))?;
                }
            }
            position += size;
        }
        let info = info.ok_or_else(|| invalid("missing stream info"))?;
        let data_end = last_frame_end.map_or(file_len, |end| (position + end).min(file_len));
        Ok(Self {
            file,
            decoder: FrameDecoder::new(&info),
            info,
            data_start: position,
            data_end,
            buffer: Vec::new(),
            buffer_start: position,
            next: position,
            next_frame: 0,
        })
    }

    pub fn info(&self) -> &StreamInfo {
        &self.info
    }

    /// Upper bound on the encoded size of one frame.
    fn max_frame_bytes(&self) -> usize {
        let samples = self.info.frame_samples.max(16384) as usize;
        samples * self.info.channels as usize * (self.info.bps as usize + 8) / 8 * 2
            + MAX_HEADER_BYTES
            + 1024
    }

    /// Bytes from `offset` up to `len` long, clipped to the end of the audio data.
    fn window(&mut self, offset: u64, len: usize) -> Result<&[u8]> {
        let range = self.load(offset, len)?;
        Ok(&self.buffer[range])
    }

    /// Make the bytes from `offset` up to `len` long resident and return their range in
    /// `self.buffer`.
    fn load(&mut self, offset: u64, len: usize) -> Result<std::ops::Range<usize>> {
        let end = (offset + len as u64).min(self.data_end);
        let buffer_end = self.buffer_start + self.buffer.len() as u64;
        if offset < self.buffer_start || end > buffer_end {
            let read_end = (offset + len.max(READ_CHUNK) as u64).min(self.data_end);
            self.buffer.resize((read_end - offset) as usize, 0);
            self.file
                .seek(SeekFrom::Start(offset))
                .map_err(|error| Error(format!("cannot seek: {error}")))?;
            read_exact(&mut self.file, &mut self.buffer)?;
            self.buffer_start = offset;
        }
        let start = (offset - self.buffer_start) as usize;
        Ok(start..start + (end - offset) as usize)
    }

    /// The first valid frame header at or after `from`: its offset and 21-bit frame number.
    fn find_header(&mut self, mut from: u64) -> Result<Option<(u64, u32)>> {
        let info = self.info.clone();
        while from < self.data_end {
            let window = self.window(from, 1 << 16)?;
            let scan = window.len().saturating_sub(1);
            let found = (0..scan).find_map(|index| {
                if window[index] != 0xff || window[index + 1] != 0xa0 {
                    return None;
                }
                let mut bits = Bits::new(&window[index..]);
                let mut candidate = info.clone();
                let header = parse_header(&mut bits, &mut candidate).ok()?;
                let size = bits.position() / 8;
                let bytes = window.get(index..index + size)?;
                let (body, crc) = bytes.split_at(size - 3);
                (crc24(body) == u32::from_le_bytes([crc[0], crc[1], crc[2], 0]))
                    .then_some((from + index as u64, header.frame_number))
            });
            if found.is_some() {
                return Ok(found);
            }
            if window.len() < 1 << 16 {
                return Ok(None);
            }
            // Overlap so a header straddling the window edge is still found.
            from += (scan - MAX_HEADER_BYTES) as u64;
        }
        Ok(None)
    }

    /// Position the reader at the frame containing `sample`. Returns the first sample of that
    /// frame, or `None` when the file cannot be searched by frame number.
    pub fn seek(&mut self, sample: u64) -> Result<Option<u64>> {
        let frame_samples = u64::from(self.info.frame_samples);
        let total_frames = (self.info.samples.max(0) as u64).div_ceil(frame_samples);
        if total_frames > 1 << FRAME_NUMBER_BITS {
            return Ok(None);
        }
        let target = (sample / frame_samples).min(total_frames.saturating_sub(1)) as u32;
        let (mut low, mut high) = (self.data_start, self.data_end);
        while high - low > 1 << 16 {
            let middle = low + (high - low) / 2;
            match self.find_header(middle)? {
                Some((offset, number)) if number <= target && offset < high => low = offset,
                _ => high = middle,
            }
        }
        let mut from = low;
        loop {
            let Some((offset, number)) = self.find_header(from)? else {
                return Ok(None);
            };
            if number == target {
                self.next = offset;
                self.next_frame = u64::from(number);
                return Ok(Some(u64::from(number) * frame_samples));
            }
            if number > target {
                return Ok(None);
            }
            from = offset + 1;
        }
    }

    /// Replace `out` with the next frame as interleaved integer samples at the stream's bit
    /// depth, and return the frame's first sample, or `None` at the end of the stream.
    pub fn next_frame(&mut self, out: &mut Vec<i32>) -> Result<Option<u64>> {
        if self.next >= self.data_end {
            return Ok(None);
        }
        let len = self.max_frame_bytes();
        let start = self.next;
        let window = self.window(start, len)?;
        if window.len() < 2 || window[0] != 0xff || window[1] != 0xa0 {
            let Some((offset, number)) = self.find_header(start)? else {
                self.next = self.data_end;
                return Ok(None);
            };
            self.next = offset;
            self.next_frame = self.extend_frame_number(number);
            return self.next_frame(out);
        }
        let range = self.load(start, len)?;
        let window = &self.buffer[range];
        let mut bits = Bits::new(window);
        let header = self.decoder.decode(&mut bits, out)?;
        let consumed = bits.position() / 8;
        if bits.position() > window.len() * 8 {
            return Err(invalid("truncated frame"));
        }
        let number = self.extend_frame_number(header.frame_number);
        self.next = start + consumed as u64;
        self.next_frame = number + 1;
        if header.last {
            self.next = self.data_end;
        }
        Ok(Some(number * u64::from(self.info.frame_samples)))
    }

    /// Widen a 21-bit frame number to the full index nearest the one expected next.
    fn extend_frame_number(&self, number: u32) -> u64 {
        let period = 1u64 << FRAME_NUMBER_BITS;
        let base = self.next_frame & !(period - 1);
        let candidate = base | u64::from(number);
        if candidate + period / 2 < self.next_frame {
            candidate + period
        } else {
            candidate
        }
    }
}

fn read_exact(file: &mut File, buffer: &mut [u8]) -> Result<()> {
    file.read_exact(buffer)
        .map_err(|error| Error(format!("cannot read: {error}")))
}
