//! Frame decoding, ported from FFmpeg's `libavcodec/takdec.c`, `tak.c` and `takdsp.c`.
//! Integer arithmetic wraps exactly where FFmpeg's unsigned casts make it wrap.

// Loops keep FFmpeg's indices so the port can be checked line by line against the C source.
#![allow(clippy::needless_range_loop)]

use crate::{Result, bits::Bits, codec0::Codec0, invalid};

const CODEC_V1: u32 = 0;
const CODEC_MONO_STEREO: u32 = 2;
const CODEC_MULTICHANNEL: u32 = 4;
const FLAG_IS_LAST: u32 = 0x1;
const FLAG_HAS_INFO: u32 = 0x2;
const FLAG_HAS_METADATA: u32 = 0x4;
const SYNC_ID: u32 = 0xa0ff;
const MAX_CHANNELS: usize = 16;
const MAX_SUBFRAMES: usize = 8;
const MAX_PREDICTORS: usize = 256;
const RESIDUES: usize = 544;

/// Speaker positions by TAK channel code, as WAVE channel mask bits.
const CHANNEL_MASKS: [u64; 19] = [
    0, 0x1, 0x2, 0x4, 0x8, 0x10, 0x20, 0x40, 0x80, 0x100, 0x200, 0x400, 0x800, 0x1000, 0x2000,
    0x4000, 0x8000, 0x10000, 0x20000,
];

const FRAME_DURATION_QUANTS: [u32; 10] = [3, 4, 6, 8, 4096, 8192, 16384, 512, 1024, 2048];
const PREDICTOR_SIZES: [usize; 16] = [
    4, 8, 12, 16, 24, 32, 48, 64, 80, 96, 128, 160, 192, 224, 256, 0,
];
const MC_DMODES: [i32; 4] = [1, 3, 4, 6];

#[derive(Clone, Copy)]
struct CodeParam {
    init: u32,
    escape: u32,
    scale: u32,
    aescape: u32,
    bias: u32,
}

const fn code(init: u32, escape: u32, scale: u32, aescape: u32, bias: u32) -> CodeParam {
    CodeParam {
        init,
        escape,
        scale,
        aescape,
        bias,
    }
}

#[rustfmt::skip]
const XCODES: [CodeParam; 50] = [
    code(0x01, 0x0000001, 0x0000001, 0x0000003, 0x0000008),
    code(0x02, 0x0000003, 0x0000001, 0x0000007, 0x0000006),
    code(0x03, 0x0000005, 0x0000002, 0x000000E, 0x000000D),
    code(0x03, 0x0000003, 0x0000003, 0x000000D, 0x0000018),
    code(0x04, 0x000000B, 0x0000004, 0x000001C, 0x0000019),
    code(0x04, 0x0000006, 0x0000006, 0x000001A, 0x0000030),
    code(0x05, 0x0000016, 0x0000008, 0x0000038, 0x0000032),
    code(0x05, 0x000000C, 0x000000C, 0x0000034, 0x0000060),
    code(0x06, 0x000002C, 0x0000010, 0x0000070, 0x0000064),
    code(0x06, 0x0000018, 0x0000018, 0x0000068, 0x00000C0),
    code(0x07, 0x0000058, 0x0000020, 0x00000E0, 0x00000C8),
    code(0x07, 0x0000030, 0x0000030, 0x00000D0, 0x0000180),
    code(0x08, 0x00000B0, 0x0000040, 0x00001C0, 0x0000190),
    code(0x08, 0x0000060, 0x0000060, 0x00001A0, 0x0000300),
    code(0x09, 0x0000160, 0x0000080, 0x0000380, 0x0000320),
    code(0x09, 0x00000C0, 0x00000C0, 0x0000340, 0x0000600),
    code(0x0A, 0x00002C0, 0x0000100, 0x0000700, 0x0000640),
    code(0x0A, 0x0000180, 0x0000180, 0x0000680, 0x0000C00),
    code(0x0B, 0x0000580, 0x0000200, 0x0000E00, 0x0000C80),
    code(0x0B, 0x0000300, 0x0000300, 0x0000D00, 0x0001800),
    code(0x0C, 0x0000B00, 0x0000400, 0x0001C00, 0x0001900),
    code(0x0C, 0x0000600, 0x0000600, 0x0001A00, 0x0003000),
    code(0x0D, 0x0001600, 0x0000800, 0x0003800, 0x0003200),
    code(0x0D, 0x0000C00, 0x0000C00, 0x0003400, 0x0006000),
    code(0x0E, 0x0002C00, 0x0001000, 0x0007000, 0x0006400),
    code(0x0E, 0x0001800, 0x0001800, 0x0006800, 0x000C000),
    code(0x0F, 0x0005800, 0x0002000, 0x000E000, 0x000C800),
    code(0x0F, 0x0003000, 0x0003000, 0x000D000, 0x0018000),
    code(0x10, 0x000B000, 0x0004000, 0x001C000, 0x0019000),
    code(0x10, 0x0006000, 0x0006000, 0x001A000, 0x0030000),
    code(0x11, 0x0016000, 0x0008000, 0x0038000, 0x0032000),
    code(0x11, 0x000C000, 0x000C000, 0x0034000, 0x0060000),
    code(0x12, 0x002C000, 0x0010000, 0x0070000, 0x0064000),
    code(0x12, 0x0018000, 0x0018000, 0x0068000, 0x00C0000),
    code(0x13, 0x0058000, 0x0020000, 0x00E0000, 0x00C8000),
    code(0x13, 0x0030000, 0x0030000, 0x00D0000, 0x0180000),
    code(0x14, 0x00B0000, 0x0040000, 0x01C0000, 0x0190000),
    code(0x14, 0x0060000, 0x0060000, 0x01A0000, 0x0300000),
    code(0x15, 0x0160000, 0x0080000, 0x0380000, 0x0320000),
    code(0x15, 0x00C0000, 0x00C0000, 0x0340000, 0x0600000),
    code(0x16, 0x02C0000, 0x0100000, 0x0700000, 0x0640000),
    code(0x16, 0x0180000, 0x0180000, 0x0680000, 0x0C00000),
    code(0x17, 0x0580000, 0x0200000, 0x0E00000, 0x0C80000),
    code(0x17, 0x0300000, 0x0300000, 0x0D00000, 0x1800000),
    code(0x18, 0x0B00000, 0x0400000, 0x1C00000, 0x1900000),
    code(0x18, 0x0600000, 0x0600000, 0x1A00000, 0x3000000),
    code(0x19, 0x1600000, 0x0800000, 0x3800000, 0x3200000),
    code(0x19, 0x0C00000, 0x0C00000, 0x3400000, 0x6000000),
    code(0x1A, 0x2C00000, 0x1000000, 0x7000000, 0x6400000),
    code(0x1A, 0x1800000, 0x1800000, 0x6800000, 0xC000000),
];

#[derive(Clone, Debug)]
pub struct StreamInfo {
    pub codec: u32,
    pub data_type: u32,
    pub sample_rate: u32,
    pub channels: u32,
    pub bps: u32,
    pub frame_samples: u32,
    /// Total samples per channel; may be zero or wrong in streamed files.
    pub samples: i64,
    /// WAVE channel mask, or zero when the file does not say.
    pub channel_mask: u64,
}

pub struct FrameHeader {
    pub frame_number: u32,
    pub last: bool,
    last_frame_samples: u32,
}

/// CRC-24/OpenPGP, the checksum TAK uses for metadata and frame headers.
pub fn crc24(data: &[u8]) -> u32 {
    let mut crc = 0xb704ceu32;
    for &byte in data {
        crc ^= u32::from(byte) << 16;
        for _ in 0..8 {
            crc <<= 1;
            if crc & 0x100_0000 != 0 {
                crc ^= 0x186_4cfb;
            }
        }
    }
    crc & 0xff_ffff
}

fn frame_samples(sample_rate: u32, kind: u32) -> Result<u32> {
    let kind = kind as usize;
    let (samples, max) = if kind <= 3 {
        (
            ((u64::from(sample_rate) * u64::from(FRAME_DURATION_QUANTS[kind])) >> 5) as u32,
            16384,
        )
    } else if kind < FRAME_DURATION_QUANTS.len() {
        (
            FRAME_DURATION_QUANTS[kind],
            (sample_rate * FRAME_DURATION_QUANTS[3]) >> 5,
        )
    } else {
        return Err(invalid("invalid frame size type"));
    };
    if samples == 0 || samples > max {
        return Err(invalid("invalid frame size"));
    }
    Ok(samples)
}

pub fn parse_streaminfo(bits: &mut Bits) -> Result<StreamInfo> {
    let codec = bits.bits(6);
    bits.skip(4);
    let kind = bits.bits(4);
    let samples = bits.bits64(35) as i64;
    let data_type = bits.bits(3);
    let sample_rate = bits.bits(18) + 6000;
    let bps = bits.bits(5) + 8;
    let channels = bits.bits(4) + 1;
    let mut channel_mask = 0;
    if bits.bit() {
        bits.skip(5);
        if bits.bit() {
            for _ in 0..channels {
                let value = bits.bits(6) as usize;
                if let Some(mask) = CHANNEL_MASKS.get(value) {
                    channel_mask |= mask;
                }
            }
        }
    }
    Ok(StreamInfo {
        codec,
        data_type,
        sample_rate,
        channels,
        bps,
        frame_samples: frame_samples(sample_rate, kind)?,
        samples,
        channel_mask,
    })
}

/// Parse a frame header, updating `info` when the frame carries stream info. Leaves `bits`
/// just past the header checksum.
pub fn parse_header(bits: &mut Bits, info: &mut StreamInfo) -> Result<FrameHeader> {
    if bits.bits(16) != SYNC_ID {
        return Err(invalid("missing sync id"));
    }
    let flags = bits.bits(3);
    let frame_number = bits.bits(21);
    let mut last_frame_samples = 0;
    if flags & FLAG_IS_LAST != 0 {
        last_frame_samples = bits.bits(14) + 1;
        bits.skip(2);
    }
    if flags & FLAG_HAS_INFO != 0 {
        *info = parse_streaminfo(bits)?;
        if bits.bits(6) != 0 {
            bits.skip(25);
        }
        bits.align();
    }
    if flags & FLAG_HAS_METADATA != 0 {
        return Err(invalid("frame metadata is not supported"));
    }
    if bits.left() < 24 {
        return Err(invalid("truncated frame header"));
    }
    bits.skip(24);
    Ok(FrameHeader {
        frame_number,
        last: flags & FLAG_IS_LAST != 0,
        last_frame_samples,
    })
}

#[derive(Clone, Copy, Default)]
struct McdParam {
    present: bool,
    index: usize,
    chan1: usize,
    chan2: usize,
}

pub struct FrameDecoder {
    info: StreamInfo,
    sample_rate: u32,
    uval: i32,
    subframe_scale: i32,
    nb_samples: usize,
    decoded: Vec<Vec<i32>>,
    lpc_mode: [u32; MAX_CHANNELS],
    sample_shift: [u32; MAX_CHANNELS],
    predictors: [i16; MAX_PREDICTORS],
    subframe_len: [i16; MAX_SUBFRAMES],
    coding_mode: [i8; 128],
    filter: [i16; MAX_PREDICTORS],
    residues: [i16; RESIDUES],
    dmode: i32,
    mcd: [McdParam; MAX_CHANNELS],
    codec0: Option<Codec0>,
}

fn esc4(bits: &mut Bits) -> u32 {
    if bits.bit() { bits.bits(4) + 1 } else { 0 }
}

fn clip_intp2(value: i32, p: u32) -> i32 {
    value.clamp(-(1 << p), (1 << p) - 1)
}

fn dot(a: &[i16], b: &[i16]) -> i32 {
    a.iter().zip(b).fold(0i32, |sum, (&x, &y)| {
        sum.wrapping_add(i32::from(x) * i32::from(y))
    })
}

fn decode_lpc(coeffs: &mut [i32], mode: u32, length: usize) {
    if length < 2 {
        return;
    }
    let c = coeffs;
    match mode {
        1 => {
            let mut a1 = c[0];
            let mut i = 1;
            for _ in 0..(length - 1) >> 1 {
                c[i] = c[i].wrapping_add(a1);
                c[i + 1] = c[i + 1].wrapping_add(c[i]);
                a1 = c[i + 1];
                i += 2;
            }
            if (length - 1) & 1 != 0 {
                c[i] = c[i].wrapping_add(a1);
            }
        }
        2 => {
            let mut a1 = c[1];
            let mut a2 = a1.wrapping_add(c[0]);
            c[1] = a2;
            if length > 2 {
                let mut i = 2;
                for _ in 0..(length - 2) >> 1 {
                    let a3 = c[i].wrapping_add(a1);
                    let a4 = a3.wrapping_add(a2);
                    c[i] = a4;
                    a1 = c[i + 1].wrapping_add(a3);
                    a2 = a1.wrapping_add(a4);
                    c[i + 1] = a2;
                    i += 2;
                }
                if length & 1 != 0 {
                    c[i] = c[i].wrapping_add(a1).wrapping_add(a2);
                }
            }
        }
        3 => {
            let a1 = c[1];
            let a2 = a1.wrapping_add(c[0]);
            c[1] = a2;
            if length > 2 {
                let mut a3 = c[2];
                let mut a4 = a3.wrapping_add(a1);
                let mut a5 = a4.wrapping_add(a2);
                c[2] = a5;
                for value in &mut c[3..length] {
                    a3 = a3.wrapping_add(*value);
                    a4 = a4.wrapping_add(a3);
                    a5 = a5.wrapping_add(a4);
                    *value = a5;
                }
            }
        }
        _ => {}
    }
}

impl FrameDecoder {
    pub fn new(info: &StreamInfo) -> Self {
        let mut decoder = Self {
            info: info.clone(),
            sample_rate: 0,
            uval: 0,
            subframe_scale: 0,
            nb_samples: 0,
            decoded: Vec::new(),
            lpc_mode: [0; MAX_CHANNELS],
            sample_shift: [0; MAX_CHANNELS],
            predictors: [0; MAX_PREDICTORS],
            subframe_len: [0; MAX_SUBFRAMES],
            coding_mode: [0; 128],
            filter: [0; MAX_PREDICTORS],
            residues: [0; RESIDUES],
            dmode: 0,
            mcd: [McdParam::default(); MAX_CHANNELS],
            codec0: None,
        };
        decoder.set_sample_rate(info.sample_rate);
        decoder
    }

    fn set_sample_rate(&mut self, rate: u32) {
        let shift = match rate {
            ..11025 => 3,
            11025..22050 => 2,
            22050..44100 => 1,
            _ => 0,
        };
        let base = (((u64::from(rate) + 511) >> 9).next_multiple_of(4)) as i32;
        self.sample_rate = rate;
        self.uval = base << shift;
        self.subframe_scale = base << 1;
    }

    fn decode_segment(bits: &mut Bits, mode: i32, out: &mut [i32]) -> Result<()> {
        if mode == 0 {
            out.fill(0);
            return Ok(());
        }
        if !(1..=XCODES.len() as i32).contains(&mode) {
            return Err(invalid("invalid residue coding mode"));
        }
        let code = XCODES[mode as usize - 1];
        for value in out {
            let mut x = bits.bits(code.init);
            if x >= code.escape && bits.bit() {
                x |= 1 << code.init;
                if x >= code.aescape {
                    let mut scale = bits.unary(9);
                    if scale == 9 {
                        let mut scale_bits = bits.bits(3);
                        if scale_bits > 0 {
                            if scale_bits == 7 {
                                scale_bits += bits.bits(5);
                                if scale_bits > 29 {
                                    return Err(invalid("invalid residue escape"));
                                }
                            }
                            scale = bits.bits(scale_bits).wrapping_add(1);
                            x = x.wrapping_add(code.scale.wrapping_mul(scale));
                        }
                        x = x.wrapping_add(code.bias);
                    } else {
                        x = x
                            .wrapping_add(code.scale.wrapping_mul(scale))
                            .wrapping_sub(code.escape);
                    }
                } else {
                    x = x.wrapping_sub(code.escape);
                }
            }
            *value = (x >> 1) as i32 ^ -((x & 1) as i32);
        }
        Ok(())
    }

    fn decode_residues(
        &mut self,
        bits: &mut Bits,
        chan: usize,
        start: usize,
        length: usize,
    ) -> Result<()> {
        if length > self.nb_samples {
            return Err(invalid("residue run too long"));
        }
        let out = self.decoded[chan]
            .get_mut(start..start + length)
            .ok_or_else(|| invalid("residue run out of range"))?;
        if bits.bit() {
            let uval = self.uval as usize;
            let mut wlength = length / uval;
            let mut rval = length - wlength * uval;
            if rval < uval / 2 {
                rval += uval;
            } else {
                wlength += 1;
            }
            if wlength <= 1 || wlength > 128 {
                return Err(invalid("invalid residue window count"));
            }
            let mut mode = bits.bits(6) as i32;
            self.coding_mode[0] = mode as i8;
            for index in 1..wlength {
                let c = bits.unary(6) as i32;
                match c {
                    6 => mode = bits.bits(6) as i32,
                    3..=5 => {
                        let sign = i32::from(bits.bit());
                        mode += (-sign ^ (c - 1)) + sign;
                    }
                    2 => mode += 1,
                    1 => mode -= 1,
                    _ => {}
                }
                self.coding_mode[index] = mode as i8;
            }
            let mut index = 0;
            let mut offset = 0;
            while index < wlength {
                let mut len = 0;
                let mode = self.coding_mode[index];
                loop {
                    len += if index >= wlength - 1 { rval } else { uval };
                    index += 1;
                    if index == wlength || self.coding_mode[index] != mode {
                        break;
                    }
                }
                let run = out
                    .get_mut(offset..offset + len)
                    .ok_or_else(|| invalid("residue run out of range"))?;
                Self::decode_segment(bits, i32::from(mode), run)?;
                offset += len;
            }
        } else {
            let mode = bits.bits(6) as i32;
            Self::decode_segment(bits, mode, out)?;
        }
        Ok(())
    }

    fn decode_subframe(
        &mut self,
        bits: &mut Bits,
        chan: usize,
        mut start: usize,
        mut size: usize,
        prev_size: usize,
    ) -> Result<()> {
        if !bits.bit() {
            return self.decode_residues(bits, chan, start, size);
        }
        let order = PREDICTOR_SIZES[bits.bits(4) as usize];
        if prev_size > 0 && bits.bit() {
            if order > prev_size {
                return Err(invalid("filter order exceeds previous subframe"));
            }
            start -= order;
            size += order;
        } else {
            if order > size {
                return Err(invalid("filter order exceeds subframe"));
            }
            let lpc_mode = bits.bits(2);
            if lpc_mode > 2 {
                return Err(invalid("invalid lpc mode"));
            }
            self.decode_residues(bits, chan, start, order)?;
            if lpc_mode != 0 {
                decode_lpc(
                    &mut self.decoded[chan][start..start + order],
                    lpc_mode,
                    order,
                );
            }
        }

        let dshift = esc4(bits);
        let coeff_bits = u32::from(bits.bit()) + 6;
        let mut filter_quant = 10u32;
        if bits.bit() {
            let reduce = bits.bits(3) + 1;
            if reduce > 7 {
                return Err(invalid("invalid filter quantisation"));
            }
            filter_quant -= reduce;
        }
        if bits.left() < (2 * 10 + 2 * coeff_bits) as isize {
            return Err(invalid("truncated filter"));
        }
        let scale = 10 - coeff_bits;
        self.predictors[0] = bits.sbits(10) as i16;
        self.predictors[1] = bits.sbits(10) as i16;
        self.predictors[2] = (bits.sbits(coeff_bits) << scale) as i16;
        self.predictors[3] = (bits.sbits(coeff_bits) << scale) as i16;
        if order > 4 {
            let base = coeff_bits - u32::from(bits.bit());
            let mut width = 0;
            for i in 4..order {
                if i & 3 == 0 {
                    width = base - bits.bits(2);
                }
                self.predictors[i] = (bits.sbits(width) << scale) as i16;
            }
        }

        let mut tfilter = [0i32; MAX_PREDICTORS];
        if order > 0 {
            tfilter[0] = i32::from(self.predictors[0]) * 64;
        }
        for i in 1..order {
            let p = i32::from(self.predictors[i]);
            let (mut a, mut b) = (0usize, i - 1);
            for _ in 0..i.div_ceil(2) {
                let x = tfilter[a].wrapping_add(p.wrapping_mul(tfilter[b]).wrapping_add(256) >> 9);
                tfilter[b] =
                    tfilter[b].wrapping_add(p.wrapping_mul(tfilter[a]).wrapping_add(256) >> 9);
                tfilter[a] = x;
                a += 1;
                b = b.wrapping_sub(1);
            }
            tfilter[i] = p * 64;
        }
        let shift = 15 - filter_quant;
        let x = 1i32 << (32 - shift);
        let y = 1i32 << (shift - 1);
        for i in 0..order / 2 {
            let j = order - 1 - i;
            self.filter[j] = x.wrapping_sub(tfilter[i].wrapping_add(y) >> shift) as i16;
            self.filter[i] = x.wrapping_sub(tfilter[j].wrapping_add(y) >> shift) as i16;
        }

        self.decode_residues(bits, chan, start + order, size - order)?;
        let decoded = &mut self.decoded[chan];
        for i in 0..order {
            self.residues[i] = (decoded[start + i] >> dshift) as i16;
        }
        let mut position = start + order;
        let window = RESIDUES - order;
        let mut remaining = size - order;
        let filter = &self.filter[..order];
        while remaining > 0 {
            let count = window.min(remaining);
            for i in 0..count {
                let v = (1i32 << (filter_quant - 1))
                    .wrapping_add(dot(&self.residues[i..i + order], filter));
                let v =
                    (clip_intp2(v >> filter_quant, 13) << dshift).wrapping_sub(decoded[position]);
                decoded[position] = v;
                position += 1;
                self.residues[order + i] = (v >> dshift) as i16;
            }
            remaining -= count;
            if remaining > 0 {
                self.residues.copy_within(window..window + order, 0);
            }
        }
        Ok(())
    }

    fn decode_channel(&mut self, bits: &mut Bits, chan: usize) -> Result<()> {
        let bps = self.info.bps;
        let mut left = self.nb_samples as i32 - 1;
        let shift = esc4(bits);
        if shift >= bps {
            return Err(invalid("invalid sample shift"));
        }
        self.sample_shift[chan] = shift;
        self.decoded[chan][0] = bits.sbits(bps - shift);
        self.lpc_mode[chan] = bits.bits(2);
        let subframes = bits.bits(3) as usize + 1;
        let mut prev = 0i32;
        if subframes > 1 {
            if bits.left() < ((subframes - 1) * 6) as isize {
                return Err(invalid("truncated subframe table"));
            }
            for i in 0..subframes - 1 {
                let v = bits.bits(6) as i32;
                let len = ((v - prev) * self.subframe_scale) as i16;
                if len <= 0 {
                    return Err(invalid("invalid subframe length"));
                }
                self.subframe_len[i] = len;
                left -= i32::from(len);
                prev = v;
            }
            if left <= 0 {
                return Err(invalid("invalid subframe lengths"));
            }
        }
        self.subframe_len[subframes - 1] = left as i16;
        let mut position = 1;
        let mut prev_size = 0;
        for i in 0..subframes {
            let size = usize::try_from(self.subframe_len[i])
                .map_err(|_| invalid("invalid subframe length"))?;
            self.decode_subframe(bits, chan, position, size, prev_size)?;
            position += size;
            prev_size = size;
        }
        Ok(())
    }

    fn decorrelate(&mut self, bits: &mut Bits, c1: usize, c2: usize, length: usize) -> Result<()> {
        let dmode = self.dmode;
        let offset = usize::from(dmode > 5);
        let mut first = std::mem::take(&mut self.decoded[c1]);
        let mut second = std::mem::take(&mut self.decoded[c2]);
        let result = (|| {
            let (mut p1, mut p2) = (&mut first[offset..], &mut second[offset..]);
            let (mut bp1, mut bp2) = (p1[0], p2[0]);
            let length = length + usize::from(dmode < 6);
            match dmode {
                1 => {
                    for i in 0..length {
                        p2[i] = p1[i].wrapping_add(p2[i]);
                    }
                }
                2 => {
                    for i in 0..length {
                        p1[i] = p2[i].wrapping_sub(p1[i]);
                    }
                }
                3 => {
                    for i in 0..length {
                        let b = p2[i];
                        let a = p1[i].wrapping_sub(b >> 1);
                        p1[i] = a;
                        p2[i] = a.wrapping_add(b);
                    }
                }
                4 | 5 => {
                    if dmode == 4 {
                        std::mem::swap(&mut p1, &mut p2);
                        std::mem::swap(&mut bp1, &mut bp2);
                    }
                    let dshift = esc4(bits);
                    let dfactor = bits.sbits(10);
                    for i in 0..length {
                        let b = (dfactor.wrapping_mul(p2[i] >> dshift).wrapping_add(128) >> 8)
                            .wrapping_shl(dshift);
                        p1[i] = b.wrapping_sub(p1[i]);
                    }
                }
                6 | 7 => {
                    if dmode == 6 {
                        std::mem::swap(&mut p1, &mut p2);
                    }
                    if length < 256 {
                        return Err(invalid("decorrelation run too short"));
                    }
                    let dshift = esc4(bits);
                    let order = 8usize << u32::from(bits.bit());
                    let dval1 = bits.bit();
                    let dval2 = bits.bit();
                    let mut code_size = 0;
                    for i in 0..order {
                        if i & 3 == 0 {
                            code_size = 14 - bits.bits(3);
                        }
                        self.filter[i] = bits.sbits(code_size) as i16;
                    }
                    let half = order / 2;
                    let length2 = length - (order - 1);
                    if dval1 {
                        for i in 0..half {
                            p1[i] = p1[i].wrapping_add(p2[i]);
                        }
                    }
                    if dval2 {
                        for i in length2 + half..length {
                            p1[i] = p1[i].wrapping_add(p2[i]);
                        }
                    }
                    for (residue, &value) in self.residues[..order].iter_mut().zip(&p2[..order]) {
                        *residue = (value >> dshift) as i16;
                    }
                    let (mut q1, mut q2) = (half, order);
                    let window = RESIDUES - order;
                    let mut remaining = length2;
                    let filter = &self.filter[..order];
                    while remaining > 0 {
                        let count = remaining.min(window);
                        let fill = count - usize::from(count == remaining);
                        for i in 0..fill {
                            self.residues[order + i] = (p2[q2] >> dshift) as i16;
                            q2 += 1;
                        }
                        for i in 0..count {
                            let v =
                                (1i32 << 9).wrapping_add(dot(&self.residues[i..i + order], filter));
                            let v = (clip_intp2(v >> 10, 13) << dshift).wrapping_sub(p1[q1]);
                            p1[q1] = v;
                            q1 += 1;
                        }
                        self.residues.copy_within(count..count + order, 0);
                        remaining -= count;
                    }
                }
                _ => {}
            }
            if dmode > 0 && dmode < 6 {
                p1[0] = bp1;
                p2[0] = bp2;
            }
            Ok(())
        })();
        self.decoded[c1] = first;
        self.decoded[c2] = second;
        result
    }

    /// Decode one frame from `bits`, which starts at its sync word, into `out` as interleaved
    /// samples. Leaves `bits` just past the frame.
    pub fn decode(&mut self, bits: &mut Bits, out: &mut Vec<i32>) -> Result<FrameHeader> {
        let header = parse_header(bits, &mut self.info)?;
        let info = &self.info;
        if !matches!(
            info.codec,
            CODEC_V1 | CODEC_MONO_STEREO | CODEC_MULTICHANNEL
        ) {
            return Err(invalid("unsupported TAK codec"));
        }
        if info.data_type != 0 {
            return Err(invalid("unsupported TAK data type"));
        }
        if info.codec != CODEC_MULTICHANNEL && info.channels > 2 || info.channels > 6 {
            return Err(invalid("unsupported channel count"));
        }
        if !matches!(info.bps, 8 | 16 | 24) {
            return Err(invalid("unsupported bit depth"));
        }
        if info.sample_rate != self.sample_rate {
            self.set_sample_rate(info.sample_rate);
        }
        let info = self.info.clone();
        let channels = info.channels as usize;
        self.nb_samples = if header.last_frame_samples > 0 {
            header.last_frame_samples
        } else {
            info.frame_samples
        } as usize;
        let nb = self.nb_samples;
        self.decoded.resize_with(channels, Vec::new);
        for channel in &mut self.decoded {
            channel.clear();
            channel.resize(nb, 0);
        }

        if nb < 16 {
            for channel in &mut self.decoded {
                for sample in channel.iter_mut() {
                    *sample = bits.sbits(info.bps);
                }
            }
        } else if info.codec == CODEC_V1 {
            let codec0 = match &mut self.codec0 {
                Some(codec0) if codec0.matches(info.sample_rate, info.bps, info.frame_samples) => {
                    codec0
                }
                slot => slot.insert(Codec0::new(info.sample_rate, info.bps, info.frame_samples)),
            };
            codec0.decode(bits, &mut self.decoded)?;
        } else {
            if info.codec == CODEC_MONO_STEREO {
                for chan in 0..channels {
                    self.decode_channel(bits, chan)?;
                }
                if channels == 2 {
                    if bits.bit() {
                        bits.skip(6);
                    }
                    self.dmode = bits.bits(3) as i32;
                    self.decorrelate(bits, 0, 1, nb - 1)?;
                }
            } else {
                let count;
                if bits.bit() {
                    count = bits.bits(4) as usize + 1;
                    if count > channels {
                        return Err(invalid("invalid multichannel count"));
                    }
                    let mut mask = 0u32;
                    for i in 0..count {
                        let nbit = bits.bits(4) as usize;
                        if nbit >= channels || mask & (1 << nbit) != 0 {
                            return Err(invalid("invalid multichannel channel"));
                        }
                        let present = bits.bit();
                        let mut param = McdParam {
                            present,
                            ..McdParam::default()
                        };
                        if present {
                            param.index = bits.bits(2) as usize;
                            param.chan2 = bits.bits(4) as usize;
                            if param.chan2 >= channels {
                                return Err(invalid("invalid multichannel pair"));
                            }
                            if param.index == 1 {
                                if nbit == param.chan2 || mask & (1 << param.chan2) != 0 {
                                    return Err(invalid("invalid multichannel pair"));
                                }
                                mask |= 1 << param.chan2;
                            } else if mask & (1 << param.chan2) == 0 {
                                return Err(invalid("invalid multichannel pair"));
                            }
                        }
                        param.chan1 = nbit;
                        mask |= 1 << nbit;
                        self.mcd[i] = param;
                    }
                } else {
                    count = channels;
                    for i in 0..count {
                        self.mcd[i] = McdParam {
                            chan1: i,
                            ..McdParam::default()
                        };
                    }
                }
                for i in 0..count {
                    let param = self.mcd[i];
                    if param.present && param.index == 1 {
                        self.decode_channel(bits, param.chan2)?;
                    }
                    self.decode_channel(bits, param.chan1)?;
                    if param.present {
                        self.dmode = MC_DMODES[param.index];
                        self.decorrelate(bits, param.chan2, param.chan1, nb - 1)?;
                    }
                }
            }
            for chan in 0..channels {
                if self.lpc_mode[chan] != 0 {
                    decode_lpc(&mut self.decoded[chan], self.lpc_mode[chan], nb);
                }
                let shift = self.sample_shift[chan];
                if shift > 0 {
                    for sample in &mut self.decoded[chan] {
                        *sample = sample.wrapping_shl(shift);
                    }
                }
            }
        }
        bits.align();
        bits.skip(24);

        out.clear();
        out.reserve(nb * channels);
        for index in 0..nb {
            for channel in &self.decoded {
                out.push(channel[index]);
            }
        }
        Ok(header)
    }
}
