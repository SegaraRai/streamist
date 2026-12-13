//! Little-endian bit reader matching FFmpeg's `BITSTREAM_READER_LE` semantics. Reads past the
//! end yield zero bits; callers check `position` against the buffer length.

pub struct Bits<'a> {
    data: &'a [u8],
    position: usize,
}

impl<'a> Bits<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, position: 0 }
    }

    pub fn position(&self) -> usize {
        self.position
    }

    pub fn left(&self) -> isize {
        (self.data.len() * 8) as isize - self.position as isize
    }

    #[inline]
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

    /// Up to 32 bits.
    #[inline]
    pub fn bits(&mut self, count: u32) -> u32 {
        debug_assert!(count <= 32);
        if count == 0 {
            return 0;
        }
        let value = (self.peek() & ((1u64 << count) - 1)) as u32;
        self.position += count as usize;
        value
    }

    /// Up to 56 bits.
    pub fn bits64(&mut self, count: u32) -> u64 {
        debug_assert!(count <= 56);
        let value = self.peek() & ((1u64 << count) - 1);
        self.position += count as usize;
        value
    }

    #[inline]
    pub fn bit(&mut self) -> bool {
        self.bits(1) != 0
    }

    /// A sign-extended value of `count` bits, 1 to 32.
    #[inline]
    pub fn sbits(&mut self, count: u32) -> i32 {
        if count == 0 {
            return 0;
        }
        let shift = 32 - count;
        ((self.bits(count) << shift) as i32) >> shift
    }

    pub fn skip(&mut self, count: usize) {
        self.position += count;
    }

    pub fn align(&mut self) {
        self.position = self.position.next_multiple_of(8);
    }

    /// FFmpeg's `get_unary(gb, 1, limit)`: the number of zero bits before a one, reading at
    /// most `limit` bits.
    #[inline]
    pub fn unary(&mut self, limit: u32) -> u32 {
        let zeros = (self.peek() | (1u64 << limit)).trailing_zeros();
        if zeros >= limit {
            self.position += limit as usize;
            limit
        } else {
            self.position += zeros as usize + 1;
            zeros
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Bits;

    #[test]
    fn reads_least_significant_bits_first() {
        let mut bits = Bits::new(&[0xff, 0xa0, 0b0000_0100]);
        assert_eq!(bits.bits(16), 0xa0ff);
        assert_eq!(bits.unary(6), 2);
        assert_eq!(bits.sbits(3), 0);
        assert_eq!(bits.position(), 22);
        let mut bits = Bits::new(&[0b0000_0111]);
        assert_eq!(bits.sbits(3), -1);
    }
}
