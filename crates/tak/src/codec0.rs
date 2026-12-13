//! Decoder for TAK codec 0, the format written by TAK 1.0.x (2007-2008). FFmpeg does not
//! support it. Reconstructed from the reference decoder's behaviour; see README.md.
//!
//! The codec decodes every channel as first differences: each channel carries its first
//! sample verbatim, then subframes of residues (optionally LPC-predicted). Stereo
//! decorrelation, an optional per-channel prefilter and a sample shift all operate on the
//! differences, and a final running sum restores the samples.

use crate::{Result, bits::Bits, invalid};

/// Segments per second at each level of the segment grid.
const GRID_RATES: [i32; 4] = [64, 128, 256, 512];
const LPC_ORDERS: [usize; 16] = [
    4, 8, 12, 16, 24, 32, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256,
];
const MAX_RESIDUE_MODE: u32 = 50;
const JOINT_ORDER: usize = 8;
const PREFILTER_ORDER: usize = 4;

/// Small residue codes, by mode 1 to 3: (code bits, positive range, escape bias).
const SMALL_CODES: [(u32, u32, u32); 3] = [(1, 1, 4), (2, 2, 5), (3, 4, 7)];

/// Residue codes for modes 4 to 50: (code bits, escape threshold, direct threshold, unary
/// base, unary step, long escape base).
#[rustfmt::skip]
const CODES: [[u32; 6]; 47] = [
    [3, 6, 4, 8, 4, 44],
    [4, 14, 10, 18, 4, 54],
    [4, 12, 4, 20, 8, 92],
    [5, 28, 22, 34, 8, 106],
    [5, 26, 12, 40, 12, 148],
    [6, 56, 44, 68, 16, 212],
    [6, 52, 24, 80, 24, 296],
    [7, 112, 88, 136, 32, 424],
    [7, 104, 48, 160, 48, 592],
    [8, 224, 176, 272, 64, 848],
    [8, 208, 96, 320, 96, 1184],
    [9, 448, 352, 544, 128, 1696],
    [9, 416, 192, 640, 192, 2368],
    [10, 896, 704, 1088, 256, 3392],
    [10, 832, 384, 1280, 384, 4736],
    [11, 1792, 1408, 2176, 512, 6784],
    [11, 1664, 768, 2560, 768, 9472],
    [12, 3584, 2816, 4352, 1024, 13568],
    [12, 3328, 1536, 5120, 1536, 18944],
    [13, 7168, 5632, 8704, 2048, 27136],
    [13, 6656, 3072, 10240, 3072, 37888],
    [14, 14336, 11264, 17408, 4096, 54272],
    [14, 13312, 6144, 20480, 6144, 75776],
    [15, 28672, 22528, 34816, 8192, 108544],
    [15, 26624, 12288, 40960, 12288, 151552],
    [16, 57344, 45056, 69632, 16384, 217088],
    [16, 53248, 24576, 81920, 24576, 303104],
    [17, 114688, 90112, 139264, 32768, 434176],
    [17, 106496, 49152, 163840, 49152, 606208],
    [18, 229376, 180224, 278528, 65536, 868352],
    [18, 212992, 98304, 327680, 98304, 1212416],
    [19, 458752, 360448, 557056, 131072, 1736704],
    [19, 425984, 196608, 655360, 196608, 2424832],
    [20, 917504, 720896, 1114112, 262144, 3473408],
    [20, 851968, 393216, 1310720, 393216, 4849664],
    [21, 1835008, 1441792, 2228224, 524288, 6946816],
    [21, 1703936, 786432, 2621440, 786432, 9699328],
    [22, 3670016, 2883584, 4456448, 1048576, 13893632],
    [22, 3407872, 1572864, 5242880, 1572864, 19398656],
    [23, 7340032, 5767168, 8912896, 2097152, 27787264],
    [23, 6815744, 3145728, 10485760, 3145728, 38797312],
    [24, 14680064, 11534336, 17825792, 4194304, 55574528],
    [24, 13631488, 6291456, 20971520, 6291456, 77594624],
    [25, 29360128, 23068672, 35651584, 8388608, 111149056],
    [25, 27262976, 12582912, 41943040, 12582912, 155189248],
    [26, 58720256, 46137344, 71303168, 16777216, 222298112],
    [26, 54525952, 25165824, 83886080, 25165824, 310378496],
];

fn esc4(bits: &mut Bits) -> u32 {
    if bits.bit() { bits.bits(4) + 1 } else { 0 }
}

/// Bits needed to count to `x`, with the reference's quirk that 1 needs one bit.
fn bit_length(x: i32) -> i32 {
    if x <= 1 {
        i32::from(x == 1)
    } else {
        32 - (x - 1).leading_zeros() as i32
    }
}

/// Division by a power of two rounding toward zero.
fn shift_toward_zero(x: i32, shift: u32) -> i32 {
    x.wrapping_add((x >> 31) & ((1 << shift) - 1)) >> shift
}

/// The reference predictor's rounding: symmetric about zero and clamped to 13 bits.
fn round_prediction(sum: i32, q: u32) -> i32 {
    let sign = sum >> 31;
    let magnitude = ((sum ^ sign).wrapping_sub(sign) as u32).wrapping_add(1 << (q - 1)) >> q;
    let magnitude = magnitude.min(0x1fff) as i32;
    (magnitude ^ sign).wrapping_sub(sign)
}

fn running_sum(samples: &mut [i32]) {
    for i in 1..samples.len() {
        samples[i] = samples[i].wrapping_add(samples[i - 1]);
    }
}

fn integrate(samples: &mut [i32], mode: u32) {
    match mode {
        1 => running_sum(samples),
        2 if samples.len() > 1 => {
            let mut slope = samples[1];
            let mut value = samples[0].wrapping_add(slope);
            samples[1] = value;
            for sample in &mut samples[2..] {
                slope = slope.wrapping_add(*sample);
                value = value.wrapping_add(slope);
                *sample = value;
            }
        }
        _ => {}
    }
}

/// A grid of segment boundaries over a frame, at multiples of `unit` samples.
struct Grid {
    positions: Vec<i32>,
    count: usize,
    level: u32,
    min_segment: i32,
}

/// The segments a run of samples is split into.
struct Segments<'a> {
    grid: &'a Grid,
    shift: u32,
    len: i32,
    count: usize,
}

impl Grid {
    fn new(
        rate: u32,
        frame_len: u32,
        unit: i32,
        min_segment: i32,
        max_count: usize,
        max_level: u32,
    ) -> Self {
        let rate = rate as i32;
        let frame_len = frame_len as i32;
        let min_segment = min_segment.max(4).max(unit);
        let mut level = 3;
        while level > 0 && min_segment > rate / GRID_RATES[level] {
            level -= 1;
        }
        let level = (level as u32).min(max_level);
        let divisor = GRID_RATES[level as usize];
        let mut positions = vec![0; max_count + 1];
        let mut index = 0;
        loop {
            index += 1;
            positions[index] = (rate.wrapping_mul(index as i32) / divisor + unit / 2) & !(unit - 1);
            if positions[index] >= frame_len || index == max_count {
                break;
            }
        }
        if frame_len > positions[index] {
            positions[index] = frame_len;
        } else if frame_len < positions[index] {
            positions[index] = frame_len;
            if positions[index] - positions[index - 1] < min_segment {
                index -= 1;
                positions[index] = frame_len;
            }
        }
        Self {
            positions,
            count: index,
            level,
            min_segment,
        }
    }

    fn segments(&self, len: usize, level: u32) -> Segments<'_> {
        let len = len as i32;
        let shift = self.level - level;
        let mut index = self.count;
        while index > 0 && len < self.positions[index] {
            index -= 1;
        }
        let mut count = index >> shift;
        if count == 0 || len - self.positions[count << shift] >= self.min_segment {
            count += 1;
        }
        Segments {
            grid: self,
            shift,
            len,
            count,
        }
    }
}

impl Segments<'_> {
    fn start(&self, index: usize) -> i32 {
        if index < self.count {
            self.grid.positions[index << self.shift]
        } else {
            self.len
        }
    }

    fn len(&self, index: usize) -> usize {
        let end = if index + 1 < self.count {
            self.grid.positions[(index + 1) << self.shift]
        } else {
            self.len
        };
        (end - self.grid.positions[index << self.shift]) as usize
    }
}

/// Predictor coefficients with their quantisation.
#[derive(Default)]
struct Filter {
    coeffs: Vec<i32>,
    qbits: u32,
}

impl Filter {
    fn read(bits: &mut Bits, order: usize) -> Result<Self> {
        let qbits = bits.bits(3);
        let cumulative = order >= 12 && bits.bit();
        let mut coeffs = Vec::with_capacity(order);
        if order <= 16 {
            for _ in 0..order / 4 {
                let width = bits.bits(4);
                if width < 1 {
                    return Err(invalid("invalid filter coefficient width"));
                }
                coeffs.extend((0..4).map(|_| bits.sbits(width)));
            }
        } else {
            let base = bits.bits(4) as i32;
            let step_bits = bits.bits(1) + 2;
            for _ in 0..order / 4 {
                let width = base - bits.bits(step_bits) as i32;
                if width < 1 {
                    return Err(invalid("invalid filter coefficient width"));
                }
                coeffs.extend((0..4).map(|_| bits.sbits(width as u32)));
            }
        }
        if cumulative {
            for i in 1..order {
                coeffs[i] = coeffs[i].wrapping_sub(coeffs[i - 1]);
            }
            if coeffs.iter().any(|c| c.unsigned_abs() > 0x1fff) {
                return Err(invalid("filter coefficient out of range"));
            }
        }
        Ok(Self { coeffs, qbits })
    }

    /// Replace each sample after the first `order` with its prediction from the preceding
    /// samples, scaled by `shift`, minus the coded value.
    fn predict(&self, samples: &mut [i32], shift: u32, history: &mut Vec<i32>) {
        let order = self.coeffs.len();
        let q = 10 - self.qbits;
        history.clear();
        // The reference keeps the history in 16 bits, saturating the warm-up samples.
        history.extend(
            samples[..order]
                .iter()
                .map(|&x| i32::from(shift_toward_zero(x, shift).clamp(-0x8000, 0x7fff) as i16)),
        );
        for i in order..samples.len() {
            let window = &history[i - order..i];
            let sum = window
                .iter()
                .zip(&self.coeffs)
                .fold(0i32, |sum, (&h, &c)| sum.wrapping_add(h.wrapping_mul(c)));
            let value = (round_prediction(sum, q) << shift).wrapping_sub(samples[i]);
            samples[i] = value;
            history.push(i32::from(shift_toward_zero(value, shift) as i16));
        }
    }
}

struct Joint {
    add_head: bool,
    add_tail: bool,
    shift: u32,
    filter: Filter,
}

/// Per-channel state carried from bitstream parsing to reconstruction.
#[derive(Default)]
struct Channel {
    shift: u32,
    prefilter: Option<(u32, Filter)>,
}

pub(crate) struct Codec0 {
    rate: u32,
    bps: u32,
    frame_len: u32,
    frame_grid: Grid,
    residue_grid: Grid,
    residue_level: u32,
    history: Vec<i32>,
    modes: Vec<u32>,
}

impl Codec0 {
    pub fn new(rate: u32, bps: u32, frame_len: u32) -> Self {
        let frame_grid = Grid::new(rate, frame_len, 8, 8, 0x40, 2);
        let residue_grid = Grid::new(rate, frame_len, 4, 4, 0x80, 3);
        let thresholds: &[u32] = match bps {
            8 => &[48000, 32000, 16000],
            16..=24 => &[44100, 22050, 11025],
            _ => &[],
        };
        let rate_level = thresholds
            .iter()
            .position(|&t| rate >= t)
            .map_or(0, |index| 3 - index as u32);
        Self {
            rate,
            bps,
            frame_len,
            residue_level: rate_level.min(residue_grid.level),
            frame_grid,
            residue_grid,
            history: Vec::new(),
            modes: Vec::new(),
        }
    }

    pub fn matches(&self, rate: u32, bps: u32, frame_len: u32) -> bool {
        self.rate == rate && self.bps == bps && self.frame_len == frame_len
    }

    /// Decode the body of a frame of at least 16 samples into `channels`, each already sized
    /// to the frame.
    pub fn decode(&mut self, bits: &mut Bits, channels: &mut [Vec<i32>]) -> Result<()> {
        match channels {
            [mono] => {
                let channel = self.decode_channel(bits, mono)?;
                Self::reconstruct(mono, &channel, &mut self.history);
            }
            [left, right] => {
                let mode = bits.bits(3);
                if mode > 5 {
                    return Err(invalid("invalid stereo mode"));
                }
                let swap = mode == 2 || mode == 4;
                let first =
                    self.decode_channel(bits, if swap { &mut *right } else { &mut *left })?;
                let joint = if mode == 1 || mode == 2 {
                    Some(Self::read_joint(bits)?)
                } else {
                    None
                };
                let second =
                    self.decode_channel(bits, if swap { &mut *left } else { &mut *right })?;
                let (left_channel, right_channel) = if swap {
                    (second, first)
                } else {
                    (first, second)
                };
                if mode >= 3
                    && (left_channel.prefilter.is_some() || right_channel.prefilter.is_some())
                {
                    return Err(invalid("prefilter with fixed stereo mode"));
                }
                let (a, b) = (&mut left[1..], &mut right[1..]);
                match mode {
                    1 => self.joint_filter(joint.as_ref().expect("read above"), a, b)?,
                    2 => self.joint_filter(joint.as_ref().expect("read above"), b, a)?,
                    3 => b
                        .iter_mut()
                        .zip(a.iter())
                        .for_each(|(b, &a)| *b = b.wrapping_add(a)),
                    4 => a
                        .iter_mut()
                        .zip(b.iter())
                        .for_each(|(a, &b)| *a = b.wrapping_sub(*a)),
                    5 => {
                        for (a, b) in a.iter_mut().zip(b.iter_mut()) {
                            let sum = a.wrapping_mul(2).wrapping_add(*b & 1);
                            *a = sum.wrapping_sub(*b) >> 1;
                            *b = sum.wrapping_add(*b) >> 1;
                        }
                    }
                    _ => {}
                }
                Self::reconstruct(left, &left_channel, &mut self.history);
                Self::reconstruct(right, &right_channel, &mut self.history);
            }
            _ => return Err(invalid("codec 0 supports one or two channels")),
        }
        Ok(())
    }

    fn reconstruct(samples: &mut [i32], channel: &Channel, history: &mut Vec<i32>) {
        if let Some((shift, filter)) = &channel.prefilter {
            filter.predict(&mut samples[1..], *shift, history);
        }
        if channel.shift > 0 {
            for sample in &mut samples[1..] {
                *sample = sample.wrapping_shl(channel.shift);
            }
        }
        running_sum(samples);
    }

    fn read_joint(bits: &mut Bits) -> Result<Joint> {
        let add_head = bits.bit();
        let add_tail = bits.bit();
        let shift = bits.bits(4);
        if bits.bits(2) != 1 {
            return Err(invalid("invalid stereo filter type"));
        }
        let filter = Filter::read(bits, JOINT_ORDER)?;
        Ok(Joint {
            add_head,
            add_tail,
            shift,
            filter,
        })
    }

    /// Predict `dst` from `src` with the stereo filter.
    fn joint_filter(&mut self, joint: &Joint, src: &[i32], dst: &mut [i32]) -> Result<()> {
        let len = dst.len();
        if len < 256 {
            return Err(invalid("stereo filter run too short"));
        }
        let half = JOINT_ORDER / 2;
        let run = len - JOINT_ORDER + 1;
        if joint.add_head {
            for i in 0..half {
                dst[i] = dst[i].wrapping_add(src[i]);
            }
        }
        if joint.add_tail {
            for i in half + run..len {
                dst[i] = dst[i].wrapping_add(src[i]);
            }
        }
        let q = 10 - joint.filter.qbits;
        let coeffs = &joint.filter.coeffs;
        self.history.clear();
        self.history.extend(
            src.iter().map(|&x| {
                i32::from(shift_toward_zero(x, joint.shift).clamp(-0x8000, 0x7fff) as i16)
            }),
        );
        for i in 0..run {
            let sum = self.history[i..i + JOINT_ORDER]
                .iter()
                .zip(coeffs)
                .fold(0i32, |sum, (&h, &c)| sum.wrapping_add(h.wrapping_mul(c)));
            let target = &mut dst[half + i];
            *target = (round_prediction(sum, q) << joint.shift).wrapping_sub(*target);
        }
        Ok(())
    }

    fn decode_channel(&mut self, bits: &mut Bits, samples: &mut [i32]) -> Result<Channel> {
        let n = samples.len();
        let shift = esc4(bits);
        if shift >= self.bps {
            return Err(invalid("invalid sample shift"));
        }
        samples[0] = bits.sbits(self.bps - shift).wrapping_shl(shift);
        let prefilter = if bits.bit() {
            let shift = bits.bits(4);
            if bits.bits(2) != 0 {
                return Err(invalid("invalid prefilter type"));
            }
            Some((shift, Filter::read(bits, PREFILTER_ORDER)?))
        } else {
            None
        };

        let count = bits.bits(3) as usize + 1;
        if count > 5 {
            return Err(invalid("invalid subframe count"));
        }
        let mut marks = [0usize; 5];
        for i in 1..count {
            marks[i] = bits.bits(6) as usize;
            if marks[i] <= marks[i - 1] {
                return Err(invalid("invalid subframe boundaries"));
            }
        }
        let grid = &self.frame_grid;
        let segments = grid.segments(n, grid.level);
        if marks[count - 1] >= segments.count {
            return Err(invalid("subframe boundary out of range"));
        }
        let mut starts = [0usize; 5];
        for i in 1..count {
            starts[i] = segments.start(marks[i]) as usize;
        }
        let mut position = 1;
        for i in 0..count {
            let end = if i + 1 < count { starts[i + 1] } else { n - 1 };
            let len = end
                .checked_sub(starts[i])
                .ok_or_else(|| invalid("invalid subframe length"))?;
            let subframe = samples
                .get_mut(position..position + len)
                .ok_or_else(|| invalid("subframe out of range"))?;
            self.decode_subframe(bits, subframe)?;
            position += len;
        }
        Ok(Channel { shift, prefilter })
    }

    fn decode_subframe(&mut self, bits: &mut Bits, samples: &mut [i32]) -> Result<()> {
        if !bits.bit() {
            return self.decode_plain(bits, samples);
        }
        let shift = bits.bits(4);
        let order = LPC_ORDERS[bits.bits(4) as usize];
        if order > samples.len() {
            return Err(invalid("filter order exceeds subframe"));
        }
        self.decode_plain(bits, &mut samples[..order])?;
        let filter = Filter::read(bits, order)?;
        self.decode_residues(bits, &mut samples[order..])?;
        filter.predict(samples, shift, &mut self.history);
        Ok(())
    }

    /// Residues followed by zero, one or two integrations.
    fn decode_plain(&mut self, bits: &mut Bits, samples: &mut [i32]) -> Result<()> {
        let mode = bits.bits(2);
        if mode > 2 {
            return Err(invalid("invalid integration mode"));
        }
        self.decode_residues(bits, samples)?;
        integrate(samples, mode);
        Ok(())
    }

    fn decode_residues(&mut self, bits: &mut Bits, out: &mut [i32]) -> Result<()> {
        if out.len() > self.frame_len as usize {
            return Err(invalid("residue run too long"));
        }
        if !bits.bit() {
            let mode = bits.bits(6);
            if mode > MAX_RESIDUE_MODE {
                return Err(invalid("invalid residue mode"));
            }
            if mode == 0 {
                out.fill(0);
                return Ok(());
            }
            let param = bits.bits(5);
            if param == 0 || param > 28 {
                return Err(invalid("invalid residue parameter"));
            }
            return decode_run(bits, mode, param, out);
        }
        let segments = self.residue_grid.segments(out.len(), self.residue_level);
        if segments.count <= 1 {
            return Err(invalid("invalid residue segmentation"));
        }
        read_modes(bits, segments.count, &mut self.modes)?;
        let param = bits.bits(5);
        if param > 28 {
            return Err(invalid("invalid residue parameter"));
        }
        let scale = if param > 0 { 1i32 << param } else { 0 };
        let (mut index, mut offset) = (0, 0);
        while index < segments.count {
            let mode = self.modes[index];
            let mut len = 0;
            loop {
                len += segments.len(index);
                index += 1;
                if index == segments.count || self.modes[index] != mode {
                    break;
                }
            }
            let run = out
                .get_mut(offset..offset + len)
                .ok_or_else(|| invalid("residue run out of range"))?;
            decode_run(bits, mode, run_param(scale, mode), run)?;
            offset += len;
        }
        Ok(())
    }
}

/// The escape parameter for an adaptively coded run.
fn run_param(scale: i32, mode: u32) -> u32 {
    match mode {
        1..=3 => {
            let bias = SMALL_CODES[mode as usize - 1].2 as i32;
            if scale > bias {
                bit_length(scale - bias) as u32 + 1
            } else {
                1
            }
        }
        4..=MAX_RESIDUE_MODE => {
            let code = CODES[mode as usize - 4];
            let (step, base) = (code[4] as i32, code[5] as i32);
            let doubled = scale.wrapping_mul(2);
            if doubled >= base + step {
                (bit_length((doubled - base) / step + 1) + 10) as u32
            } else {
                10
            }
        }
        _ => 1,
    }
}

fn read_modes(bits: &mut Bits, count: usize, modes: &mut Vec<u32>) -> Result<()> {
    modes.clear();
    let first = bits.bits(2);
    match first {
        0 => {
            let base = bits.bits(6);
            if base > MAX_RESIDUE_MODE {
                return Err(invalid("invalid residue mode"));
            }
            let width = bits.bits(3) + 1;
            for _ in 0..count {
                let mode = bits.bits(width) + base;
                if mode > MAX_RESIDUE_MODE {
                    return Err(invalid("invalid residue mode"));
                }
                modes.push(mode);
            }
        }
        1 | 2 => {
            let mut mode = bits.bits(6) as i32;
            if mode > MAX_RESIDUE_MODE as i32 {
                return Err(invalid("invalid residue mode"));
            }
            modes.push(mode as u32);
            for _ in 1..count {
                if first == 1 {
                    let delta = bits.unary(9) as i32;
                    if delta == 9 {
                        mode = bits.bits(6) as i32;
                    } else if delta > 0 {
                        mode += if bits.bit() { -delta } else { delta };
                    }
                } else {
                    match bits.bits(2) {
                        0 => {
                            let delta = bits.unary(7) as i32;
                            if delta == 7 {
                                mode = bits.bits(6) as i32;
                            } else {
                                mode += if bits.bit() { -(delta + 2) } else { delta + 2 };
                            }
                        }
                        2 => mode -= 1,
                        3 => mode += 1,
                        _ => {}
                    }
                }
                if !(0..=MAX_RESIDUE_MODE as i32).contains(&mode) {
                    return Err(invalid("invalid residue mode"));
                }
                modes.push(mode as u32);
            }
        }
        _ => return Err(invalid("invalid residue mode coding")),
    }
    Ok(())
}

fn decode_run(bits: &mut Bits, mode: u32, param: u32, out: &mut [i32]) -> Result<()> {
    match mode {
        0 => out.fill(0),
        1..=3 => {
            let (width, range, _) = SMALL_CODES[mode as usize - 1];
            let range = range as i32;
            if param > 32 {
                return Err(invalid("invalid residue escape"));
            }
            let half = 1i32 << (param - 1);
            for value in out {
                let x = bits.bits(width) as i32;
                *value = if x != 0 {
                    if x <= range { x - 1 } else { range - x }
                } else {
                    let unary = bits.unary(4) as i32;
                    if unary < 4 {
                        let magnitude = unary + range;
                        if bits.bit() { -magnitude } else { magnitude }
                    } else {
                        let y = (bits.bits(param) as i32).wrapping_add(range + 4);
                        if y.wrapping_sub(range + 4) < half {
                            y
                        } else {
                            half.wrapping_sub(y)
                        }
                    }
                };
            }
        }
        4..=MAX_RESIDUE_MODE => {
            let [width, escape, direct, unary_base, step, long_base] = CODES[mode as usize - 4];
            let extra = param as i32 - 10;
            if extra > 32 {
                return Err(invalid("invalid residue escape"));
            }
            for value in out {
                let x = bits.bits(width);
                if x < direct {
                    *value = (x >> 1) as i32 ^ -((x & 1) as i32);
                    continue;
                }
                let negative = bits.bit();
                let v = if x < escape {
                    x.wrapping_add(direct >> 1).wrapping_sub(direct)
                } else {
                    let unary = bits.unary(9);
                    if unary < 9 {
                        x.wrapping_add(unary_base >> 1)
                            .wrapping_sub(escape)
                            .wrapping_add(unary.wrapping_mul(step >> 1))
                    } else {
                        let mut v = x.wrapping_add(long_base >> 1).wrapping_sub(escape);
                        if extra > 0 {
                            v = v.wrapping_add(bits.bits(extra as u32).wrapping_mul(step >> 1));
                        }
                        v
                    }
                };
                *value = if negative { !v } else { v } as i32;
            }
        }
        _ => return Err(invalid("invalid residue mode")),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bit_length_matches_reference() {
        let expected = [
            (0, 0),
            (1, 1),
            (2, 1),
            (3, 2),
            (4, 2),
            (5, 3),
            (8, 3),
            (9, 4),
        ];
        for (x, bits) in expected {
            assert_eq!(bit_length(x), bits, "{x}");
        }
    }

    #[test]
    fn prediction_rounds_symmetrically_and_clamps() {
        assert_eq!(round_prediction(512, 10), 1);
        assert_eq!(round_prediction(-512, 10), -1);
        assert_eq!(round_prediction(511, 10), 0);
        assert_eq!(round_prediction(i32::MAX, 10), 0x1fff);
        assert_eq!(round_prediction(-i32::MAX, 10), -0x1fff);
    }

    #[test]
    fn grid_covers_the_frame() {
        let grid = Grid::new(44100, 11025, 8, 8, 0x40, 2);
        assert_eq!(grid.level, 2);
        assert_eq!(grid.positions[grid.count], 11025);
        assert_eq!(grid.positions[1], 176);
        let segments = grid.segments(11025, grid.level);
        assert_eq!(segments.count, grid.count);
        let total: usize = (0..segments.count).map(|i| segments.len(i)).sum();
        assert_eq!(total, 11025);
    }
}
