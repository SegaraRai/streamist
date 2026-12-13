//! TTA decoder. See README.md for provenance and licensing.

use std::{
    fmt,
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
    path::Path,
};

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

fn io(error: std::io::Error) -> Error {
    Error(format!("cannot read: {error}"))
}

const SHIFT_1: [u32; 41] = [
    0x00000001, 0x00000002, 0x00000004, 0x00000008, 0x00000010, 0x00000020, 0x00000040, 0x00000080,
    0x00000100, 0x00000200, 0x00000400, 0x00000800, 0x00001000, 0x00002000, 0x00004000, 0x00008000,
    0x00010000, 0x00020000, 0x00040000, 0x00080000, 0x00100000, 0x00200000, 0x00400000, 0x00800000,
    0x01000000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000, 0x80000000,
    0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000, 0x80000000,
    0xFFFFFFFF,
];
const FILTER_CONFIGS: [u32; 4] = [10, 9, 10, 12];
const MIN_CACHE_BITS: u32 = 25;

fn shift_16(k: u32) -> u32 {
    SHIFT_1.get(k as usize + 4).copied().unwrap_or(u32::MAX)
}

/// CRC-32 (IEEE, reflected), as TTA uses for its header and seek table.
fn crc32(data: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & (crc & 1).wrapping_neg());
        }
    }
    !crc
}

#[derive(Clone, Debug)]
pub struct StreamInfo {
    pub channels: u32,
    pub bits_per_sample: u32,
    pub sample_rate: u32,
    pub samples: u64,
    pub frame_samples: u32,
}

#[derive(Default, Clone)]
struct Filter {
    shift: u32,
    round: i32,
    error: i32,
    qm: [i32; 8],
    dx: [i32; 8],
    dl: [i32; 8],
}

impl Filter {
    fn new(shift: u32) -> Self {
        Self {
            shift,
            round: SHIFT_1[shift as usize - 1] as i32,
            ..Self::default()
        }
    }

    fn process(&mut self, value: &mut i32) {
        let (qm, dx, dl) = (&mut self.qm, &mut self.dx, &mut self.dl);
        if self.error < 0 {
            for i in 0..8 {
                qm[i] = qm[i].wrapping_sub(dx[i]);
            }
        } else if self.error > 0 {
            for i in 0..8 {
                qm[i] = qm[i].wrapping_add(dx[i]);
            }
        }
        let mut round = self.round;
        for i in 0..8 {
            round = round.wrapping_add(dl[i].wrapping_mul(qm[i]));
        }
        dx.copy_within(1..5, 0);
        dl.copy_within(1..5, 0);
        dx[4] = (dl[4] >> 30) | 1;
        dx[5] = ((dl[5] >> 30) | 2) & !1;
        dx[6] = ((dl[6] >> 30) | 2) & !1;
        dx[7] = ((dl[7] >> 30) | 4) & !3;
        self.error = *value;
        *value = value.wrapping_add(round >> self.shift);
        dl[4] = dl[5].wrapping_neg();
        dl[5] = dl[6].wrapping_neg();
        dl[6] = value.wrapping_sub(dl[7]);
        dl[7] = *value;
        dl[5] = dl[5].wrapping_add(dl[6]);
        dl[4] = dl[4].wrapping_add(dl[5]);
    }
}

struct Rice {
    k0: u32,
    k1: u32,
    sum0: u32,
    sum1: u32,
}

impl Rice {
    fn new() -> Self {
        Self {
            k0: 10,
            k1: 10,
            sum0: shift_16(10),
            sum1: shift_16(10),
        }
    }
}

struct Bits<'a> {
    data: &'a [u8],
    position: usize,
}

impl Bits<'_> {
    fn left(&self) -> isize {
        (self.data.len() * 8) as isize - self.position as isize
    }

    fn peek(&self) -> u64 {
        let byte = self.position >> 3;
        let word = match self.data.get(byte..byte + 8) {
            Some(bytes) => u64::from_le_bytes(bytes.try_into().expect("eight bytes")),
            None => {
                let mut bytes = [0; 8];
                if let Some(tail) = self.data.get(byte..) {
                    bytes[..tail.len()].copy_from_slice(tail);
                }
                u64::from_le_bytes(bytes)
            }
        };
        word >> (self.position & 7)
    }

    fn bits(&mut self, count: u32) -> u32 {
        if count == 0 {
            return 0;
        }
        let value = (self.peek() & ((1u64 << count) - 1)) as u32;
        self.position += count as usize;
        value
    }

    /// FFmpeg's `get_unary(gb, 0, limit)`: the number of one bits before a zero.
    fn ones(&mut self, limit: usize) -> usize {
        let mut count = 0;
        while count < limit {
            let run = ((!self.peek()) | (1 << 56)).trailing_zeros() as usize;
            let run = run.min(limit - count);
            count += run;
            self.position += run;
            if run < 56 && count < limit {
                self.position += 1;
                return count;
            }
        }
        count
    }
}

pub struct TtaReader {
    file: BufReader<File>,
    info: StreamInfo,
    bytes_per_sample: u32,
    /// Start of each frame known so far. With a valid seek table this holds every frame and the
    /// end of the last one; without one it grows as frames are decoded in order.
    offsets: Vec<u64>,
    seek_table: bool,
    total_frames: usize,
    next: usize,
    data_length_remainder: u32,
    buffer: Vec<u8>,
}

impl TtaReader {
    pub fn open(path: &Path) -> Result<Self> {
        let mut file = BufReader::new(File::open(path).map_err(io)?);
        let mut start = 0u64;
        let mut id3 = [0; 10];
        file.read_exact(&mut id3).map_err(io)?;
        if &id3[..3] == b"ID3" {
            let size = id3[6..10]
                .iter()
                .fold(0u64, |size, &byte| size << 7 | u64::from(byte & 0x7f));
            start = 10 + size + if id3[5] & 0x10 != 0 { 10 } else { 0 };
        }
        file.seek(SeekFrom::Start(start)).map_err(io)?;
        let mut header = [0; 22];
        file.read_exact(&mut header).map_err(io)?;
        if &header[..4] != b"TTA1" {
            return Err(invalid("not a TTA file"));
        }
        let field16 = |at: usize| u32::from(u16::from_le_bytes([header[at], header[at + 1]]));
        let field32 = |at: usize| u32::from_le_bytes(header[at..at + 4].try_into().expect("four"));
        if crc32(&header[..18]) != field32(18) {
            return Err(invalid("header checksum mismatch"));
        }
        let format = field16(4);
        if format == 2 {
            return Err(invalid("encrypted TTA files are not supported"));
        }
        if format != 1 {
            return Err(invalid("unsupported TTA format"));
        }
        let channels = field16(6);
        let bits_per_sample = field16(8);
        let sample_rate = field32(10);
        let samples = field32(14);
        let bytes_per_sample = bits_per_sample.div_ceil(8);
        if channels == 0 || channels > 16 {
            return Err(invalid("invalid channel count"));
        }
        if sample_rate == 0 || sample_rate > 1_000_000 {
            return Err(invalid("invalid sample rate"));
        }
        if !(1..=3).contains(&bytes_per_sample) {
            return Err(invalid("unsupported bit depth"));
        }
        if samples == 0 {
            return Err(invalid("empty stream"));
        }
        let frame_samples = 256 * sample_rate / 245;
        let total_frames = samples.div_ceil(frame_samples) as usize;
        let mut table = vec![0; total_frames * 4 + 4];
        file.read_exact(&mut table).map_err(io)?;
        let (sizes, crc) = table.split_at(total_frames * 4);
        let first = start + 22 + table.len() as u64;
        // Like the reference decoder, a damaged seek table only disables seeking: the frames are
        // then located by decoding them in order, each ending after its checksum.
        let seek_table = crc32(sizes) == u32::from_le_bytes(crc.try_into().expect("four"));
        let offsets = if seek_table {
            let mut offsets = Vec::with_capacity(total_frames + 1);
            offsets.push(first);
            for chunk in sizes.as_chunks::<4>().0 {
                let size = u32::from_le_bytes(*chunk);
                offsets.push(offsets.last().expect("first") + u64::from(size));
            }
            offsets
        } else {
            vec![first]
        };
        Ok(Self {
            file,
            info: StreamInfo {
                channels,
                bits_per_sample,
                sample_rate,
                samples: u64::from(samples),
                frame_samples,
            },
            bytes_per_sample,
            offsets,
            seek_table,
            total_frames,
            next: 0,
            data_length_remainder: samples % frame_samples,
            buffer: Vec::new(),
        })
    }

    pub fn info(&self) -> &StreamInfo {
        &self.info
    }

    /// Whether the seek table was intact. Without it, `seek` only reaches frames already decoded.
    pub fn has_seek_table(&self) -> bool {
        self.seek_table
    }

    /// Position the reader at the frame containing `sample` and return the frame's first sample,
    /// or `None`, leaving the position unchanged, when that frame's location is not known yet.
    pub fn seek(&mut self, sample: u64) -> Option<u64> {
        let frame_samples = u64::from(self.info.frame_samples);
        let frame = ((sample / frame_samples) as usize).min(self.total_frames);
        if frame >= self.offsets.len() && frame < self.total_frames {
            return None;
        }
        self.next = frame;
        Some(frame as u64 * frame_samples)
    }

    /// Replace `out` with the next frame as interleaved samples at the stream's bit depth, and
    /// return the frame's first sample, or `None` at the end of the stream.
    pub fn next_frame(&mut self, out: &mut Vec<i32>) -> Result<Option<u64>> {
        let index = self.next;
        if index >= self.total_frames {
            return Ok(None);
        }
        let offset = self.offsets[index];
        // Only the final frame may be shorter; FFmpeg's bit-count heuristic alone also fires inside
        // earlier low-bitrate frames whose tail fits in a few bits, dropping their last samples.
        let last_frame_length = if index + 1 == self.total_frames {
            self.data_length_remainder
        } else {
            0
        };
        self.file.seek(SeekFrom::Start(offset)).map_err(io)?;
        let decoded = if self.seek_table {
            self.buffer
                .resize((self.offsets[index + 1] - offset) as usize, 0);
            self.file.read_exact(&mut self.buffer).map_err(io)?;
            decode_frame(
                &self.info,
                self.bytes_per_sample,
                last_frame_length,
                &self.buffer,
                out,
            )
        } else {
            // Read a window that usually holds the whole frame, and widen it if it does not.
            let mut window =
                u64::from(self.info.frame_samples * self.info.channels * self.bytes_per_sample)
                    + 4096;
            loop {
                self.buffer.clear();
                (&mut self.file)
                    .take(window)
                    .read_to_end(&mut self.buffer)
                    .map_err(io)?;
                let end_of_file = (self.buffer.len() as u64) < window;
                match decode_frame(
                    &self.info,
                    self.bytes_per_sample,
                    last_frame_length,
                    &self.buffer,
                    out,
                ) {
                    Err(FrameError::Truncated) if !end_of_file => {
                        window *= 2;
                        self.file.seek(SeekFrom::Start(offset)).map_err(io)?;
                    }
                    decoded => break decoded,
                }
            }
        };
        // A frame whose checksum fails still has a known length, so the reader moves past it and
        // the caller may carry on with the next frame.
        let length = match decoded {
            Ok(length) | Err(FrameError::Checksum(length)) => length,
            Err(error) => return Err(error.into_error()),
        };
        if self.offsets.len() == index + 1 {
            self.offsets.push(offset + length as u64);
        }
        self.next += 1;
        if let Err(error) = decoded {
            out.clear();
            return Err(error.into_error());
        }
        Ok(Some(index as u64 * u64::from(self.info.frame_samples)))
    }
}

#[derive(Clone, Copy)]
enum FrameError {
    Truncated,
    Invalid(&'static str),
    /// The frame decoded but its checksum does not match; holds the frame's length.
    Checksum(usize),
}

impl FrameError {
    fn into_error(self) -> Error {
        match self {
            Self::Truncated => invalid("truncated frame"),
            Self::Invalid(message) => invalid(message),
            Self::Checksum(_) => invalid("frame checksum mismatch"),
        }
    }
}

/// Decode one frame from the start of `data` and return its length in bytes, checksum included.
/// `data` may run past the frame.
fn decode_frame(
    info: &StreamInfo,
    bps: u32,
    last_frame_length: u32,
    data: &[u8],
    out: &mut Vec<i32>,
) -> std::result::Result<usize, FrameError> {
    let channels = info.channels as usize;
    let mut framelen = info.frame_samples as usize;
    let mut bits = Bits { data, position: 0 };
    let mut predictors = vec![0i32; channels];
    let mut filters = vec![Filter::new(FILTER_CONFIGS[bps as usize - 1]); channels];
    let mut rices: Vec<Rice> = (0..channels).map(|_| Rice::new()).collect();
    out.clear();
    out.resize(framelen * channels, 0);
    let mut chan = 0;
    let mut frames_done = 0usize;
    let mut index = 0;
    while index < framelen * channels {
        let rice = &mut rices[chan];
        let limit = usize::try_from(bits.left()).unwrap_or(0);
        let mut unary = bits.ones(limit) as u32;
        let (depth, k) = if unary == 0 {
            (0, rice.k0)
        } else {
            unary -= 1;
            (1, rice.k1)
        };
        if bits.left() < k as isize {
            return Err(FrameError::Truncated);
        }
        let mut value = if k > 0 {
            if k > MIN_CACHE_BITS || unary > (i32::MAX as u32) >> k {
                return Err(FrameError::Invalid("invalid rice code"));
            }
            ((unary << k) + bits.bits(k)) as i32
        } else {
            unary as i32
        };
        if depth == 1 {
            rice.sum1 = rice
                .sum1
                .wrapping_add((value as u32).wrapping_sub(rice.sum1 >> 4));
            if rice.k1 > 0 && rice.sum1 < shift_16(rice.k1) {
                rice.k1 -= 1;
            } else if rice.sum1 > shift_16(rice.k1 + 1) {
                rice.k1 += 1;
            }
            value = value.wrapping_add(SHIFT_1[rice.k0 as usize] as i32);
        }
        rice.sum0 = rice
            .sum0
            .wrapping_add((value as u32).wrapping_sub(rice.sum0 >> 4));
        if rice.k0 > 0 && rice.sum0 < shift_16(rice.k0) {
            rice.k0 -= 1;
        } else if rice.sum0 > shift_16(rice.k0 + 1) {
            rice.k0 += 1;
        }
        let mut sample = 1i32.wrapping_add((value >> 1) ^ ((value & 1) - 1));
        filters[chan].process(&mut sample);
        let predictor = &mut predictors[chan];
        let pred = |x: i32, k: u32| {
            let wide = x as i64 as u64;
            ((wide << k).wrapping_sub(wide) >> k) as u32 as i32
        };
        sample = sample.wrapping_add(match bps {
            1 => pred(*predictor, 4),
            _ => pred(*predictor, 5),
        });
        *predictor = sample;
        out[index] = sample;
        if chan < channels - 1 {
            chan += 1;
        } else {
            if channels > 1 {
                let base = index + 1 - channels;
                let frame = &mut out[base..=index];
                frame[channels - 1] = frame[channels - 1].wrapping_add(frame[channels - 2] / 2);
                for r in (0..channels - 1).rev() {
                    frame[r] = frame[r + 1].wrapping_sub(frame[r]);
                }
            }
            chan = 0;
            frames_done += 1;
            if frames_done == last_frame_length as usize {
                framelen = last_frame_length as usize;
                out.truncate(framelen * channels);
                break;
            }
        }
        index += 1;
    }
    let end = bits.position.div_ceil(8);
    let Some(stored) = data.get(end..end + 4) else {
        return Err(FrameError::Truncated);
    };
    if crc32(&data[..end]) != u32::from_le_bytes(stored.try_into().expect("four")) {
        return Err(FrameError::Checksum(end + 4));
    }
    Ok(end + 4)
}
