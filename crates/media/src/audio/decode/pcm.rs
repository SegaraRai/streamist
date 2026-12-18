use symphonia::core::audio::{Channels, Position};

/// Channel positions for a WAVE-style stream that carries only a channel count.
pub(super) fn wave_channels(count: usize) -> Channels {
    const ORDER: [Position; 11] = [
        Position::FRONT_LEFT,
        Position::FRONT_RIGHT,
        Position::FRONT_CENTER,
        Position::LFE1,
        Position::REAR_LEFT,
        Position::REAR_RIGHT,
        Position::FRONT_LEFT_CENTER,
        Position::FRONT_RIGHT_CENTER,
        Position::REAR_CENTER,
        Position::SIDE_LEFT,
        Position::SIDE_RIGHT,
    ];
    match count {
        1 => Channels::Discrete(1),
        2..=11 => Channels::Positioned(
            ORDER[..count]
                .iter()
                .fold(Position::empty(), |mask, position| mask | *position),
        ),
        _ => Channels::Discrete(count as u16),
    }
}

/// Convert little-endian integer PCM to `f32`, appending to `out`.
pub(super) fn pcm_to_f32(bytes: &[u8], bits: u16, out: &mut Vec<f32>) -> Result<(), String> {
    match bits {
        8 => out.extend(bytes.iter().map(|&byte| (f32::from(byte) - 128.0) / 128.0)),
        16 => out.extend(
            bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&b| f32::from(i16::from_le_bytes(b)) / 32_768.0),
        ),
        24 => out.extend(
            bytes
                .as_chunks::<3>()
                .0
                .iter()
                .map(|b| (i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8) as f32 / 8_388_608.0),
        ),
        32 => out.extend(
            bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&b| i32::from_le_bytes(b) as f32 / 2_147_483_648.0),
        ),
        _ => return Err(format!("unsupported sample size: {bits} bits")),
    }
    Ok(())
}

/// Per-channel (left, right) gains for a stereo downmix.
///
/// Mirrors FFmpeg's default rematrixing: front channels pass through, centre and surround
/// channels contribute at -3 dB, LFE is dropped, and rows are normalised so the mix cannot
/// clip when every input is at full scale.
pub(super) fn stereo_matrix(channels: &Channels) -> Vec<[f32; 2]> {
    const HALF: f32 = std::f32::consts::FRAC_1_SQRT_2;
    let count = channels.count();
    let mut matrix = match channels {
        Channels::Positioned(positions) if count > 2 => (0..32)
            .map(|bit| Position::from_bits_truncate(1 << bit))
            .filter(|position| !position.is_empty() && positions.contains(*position))
            .map(|position| {
                if position == Position::FRONT_LEFT {
                    [1.0, 0.0]
                } else if position == Position::FRONT_RIGHT {
                    [0.0, 1.0]
                } else if position.intersects(Position::LFE1 | Position::LFE2) {
                    [0.0, 0.0]
                } else if position.intersects(
                    Position::REAR_LEFT
                        | Position::SIDE_LEFT
                        | Position::FRONT_LEFT_CENTER
                        | Position::FRONT_LEFT_WIDE
                        | Position::TOP_FRONT_LEFT
                        | Position::TOP_REAR_LEFT
                        | Position::TOP_SIDE_LEFT
                        | Position::BOTTOM_FRONT_LEFT,
                ) {
                    [HALF, 0.0]
                } else if position.intersects(
                    Position::REAR_RIGHT
                        | Position::SIDE_RIGHT
                        | Position::FRONT_RIGHT_CENTER
                        | Position::FRONT_RIGHT_WIDE
                        | Position::TOP_FRONT_RIGHT
                        | Position::TOP_REAR_RIGHT
                        | Position::TOP_SIDE_RIGHT
                        | Position::BOTTOM_FRONT_RIGHT,
                ) {
                    [0.0, HALF]
                } else {
                    [HALF, HALF]
                }
            })
            .collect(),
        _ if count == 1 => vec![[1.0, 1.0]],
        _ => (0..count)
            .map(|index| match index {
                0 => [1.0, 0.0],
                1 => [0.0, 1.0],
                _ => [0.0, 0.0],
            })
            .collect(),
    };
    for side in 0..2 {
        let sum: f32 = matrix.iter().map(|gains| gains[side]).sum();
        if sum > 1.0 {
            for gains in &mut matrix {
                gains[side] /= sum;
            }
        }
    }
    matrix
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmix_keeps_stereo_and_normalises_surround() {
        let stereo = stereo_matrix(&Channels::Positioned(
            Position::FRONT_LEFT | Position::FRONT_RIGHT,
        ));
        assert_eq!(stereo, vec![[1.0, 0.0], [0.0, 1.0]]);
        assert_eq!(stereo_matrix(&Channels::Discrete(1)), vec![[1.0, 1.0]]);
        let surround = stereo_matrix(&Channels::Positioned(
            Position::FRONT_LEFT
                | Position::FRONT_RIGHT
                | Position::FRONT_CENTER
                | Position::LFE1
                | Position::SIDE_LEFT
                | Position::SIDE_RIGHT,
        ));
        let left: f32 = surround.iter().map(|gains| gains[0]).sum();
        assert!((left - 1.0).abs() < 1e-6);
        assert_eq!(surround[3], [0.0, 0.0]);
    }
}
