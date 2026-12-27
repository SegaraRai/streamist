//! Color descriptions of decoded pixels, and their conversion to SDR.
//!
//! ICC profiles describe most inputs. HEIF and AVIF often describe theirs with ITU-T H.273 code
//! points (an `nclx` box) instead, which this module turns into an equivalent ICC profile; HDR
//! code points are tone mapped first, since no SDR profile can describe them.

use lcms2::{CIExyY, CIExyYTRIPLE, Profile, ToneCurve};

/// Color space metadata reported by the decoder.
pub(super) enum Color {
    /// No color metadata present; pixels are interpreted as sRGB.
    Unspecified,
    Icc(Vec<u8>),
    /// ITU-T H.273 colour primaries and transfer characteristics.
    Cicp {
        primaries: u16,
        transfer: u16,
    },
}

pub(super) const TRANSFER_LINEAR: u16 = 8;
pub(super) const TRANSFER_PQ: u16 = 16;
pub(super) const TRANSFER_HLG: u16 = 18;

/// ITU-R BT.2408 reference white (target level for SDR white).
const REFERENCE_WHITE_NITS: f32 = 203.0;
/// BT.2100's nominal peak of an HLG display.
const HLG_PEAK_NITS: f32 = 1_000.0;
/// Linear SDR threshold above which highlights are soft-clipped toward 1.0.
const KNEE: f32 = 0.8;

fn xy(x: f64, y: f64) -> CIExyY {
    CIExyY { x, y, Y: 1.0 }
}

/// White point and red, green, blue primaries of H.273 colour primaries. Unknown values,
/// unspecified included, are taken as BT.709, which is sRGB's.
fn primaries(code: u16) -> (CIExyY, CIExyYTRIPLE) {
    let d65 = xy(0.3127, 0.3290);
    let illuminant_c = xy(0.310, 0.316);
    let triple = |r: (f64, f64), g: (f64, f64), b: (f64, f64)| CIExyYTRIPLE {
        Red: xy(r.0, r.1),
        Green: xy(g.0, g.1),
        Blue: xy(b.0, b.1),
    };
    match code {
        4 => (
            illuminant_c,
            triple((0.67, 0.33), (0.21, 0.71), (0.14, 0.08)),
        ),
        5 => (d65, triple((0.64, 0.33), (0.29, 0.60), (0.15, 0.06))),
        6 | 7 => (d65, triple((0.630, 0.340), (0.310, 0.595), (0.155, 0.070))),
        8 => (
            illuminant_c,
            triple((0.681, 0.319), (0.243, 0.692), (0.145, 0.049)),
        ),
        9 => (d65, triple((0.708, 0.292), (0.170, 0.797), (0.131, 0.046))),
        11 => (
            xy(0.314, 0.351),
            triple((0.680, 0.320), (0.265, 0.690), (0.150, 0.060)),
        ),
        12 => (d65, triple((0.680, 0.320), (0.265, 0.690), (0.150, 0.060))),
        22 => (d65, triple((0.630, 0.340), (0.295, 0.605), (0.155, 0.077))),
        _ => (d65, triple((0.64, 0.33), (0.30, 0.60), (0.15, 0.06))),
    }
}

/// The decoding curve of H.273 transfer characteristics, as a Little CMS parametric curve.
/// Unknown values, unspecified included, are taken as sRGB's.
fn transfer(code: u16) -> Option<ToneCurve> {
    // Type 4: Y = (aX + b)^g for X >= d, cX below.
    let rec709 = [1.0 / 0.45, 1.0 / 1.099, 0.099 / 1.099, 1.0 / 4.5, 0.081];
    let srgb = [2.4, 1.0 / 1.055, 0.055 / 1.055, 1.0 / 12.92, 0.04045];
    let smpte240 = [1.0 / 0.45, 1.0 / 1.1115, 0.1115 / 1.1115, 1.0 / 4.0, 0.0913];
    match code {
        1 | 6 | 14 | 15 => ToneCurve::new_parametric(4, &rec709),
        7 => ToneCurve::new_parametric(4, &smpte240),
        4 => ToneCurve::new_parametric(1, &[2.2]),
        5 => ToneCurve::new_parametric(1, &[2.8]),
        TRANSFER_LINEAR => ToneCurve::new_parametric(1, &[1.0]),
        _ => ToneCurve::new_parametric(4, &srgb),
    }
    .ok()
}

/// An RGB profile equivalent to H.273 code points of SDR content.
pub(super) fn cicp_profile(primaries_code: u16, transfer_code: u16) -> Option<Profile> {
    let (white, primaries) = primaries(primaries_code);
    let curve = transfer(transfer_code)?;
    Profile::new_rgb(&white, &primaries, &[&curve, &curve, &curve]).ok()
}

/// Luminance weights of the primaries HLG is defined with (BT.2020).
const BT2020_LUMA: [f32; 3] = [0.2627, 0.6780, 0.0593];

fn pq_to_nits(signal: f32) -> f32 {
    const M1: f32 = 2_610.0 / 16_384.0;
    const M2: f32 = 2_523.0 / 4_096.0 * 128.0;
    const C1: f32 = 3_424.0 / 4_096.0;
    const C2: f32 = 2_413.0 / 4_096.0 * 32.0;
    const C3: f32 = 2_392.0 / 4_096.0 * 32.0;
    let p = signal.clamp(0.0, 1.0).powf(1.0 / M2);
    ((p - C1).max(0.0) / (C2 - C3 * p)).powf(1.0 / M1) * 10_000.0
}

fn hlg_to_scene(signal: f32) -> f32 {
    const A: f32 = 0.178_832_77;
    const B: f32 = 0.284_668_92;
    const C: f32 = 0.559_910_7;
    let signal = signal.clamp(0.0, 1.0);
    if signal <= 0.5 {
        signal * signal / 3.0
    } else {
        (((signal - C) / A).exp() + B) / 12.0
    }
}

/// Compresses linear SDR levels above [`KNEE`] so that any highlight stays below white,
/// keeping the slope continuous at the knee.
fn roll_off(level: f32) -> f32 {
    if level <= KNEE {
        level
    } else {
        KNEE + (1.0 - KNEE) * (1.0 - (-(level - KNEE) / (1.0 - KNEE)).exp())
    }
}

/// Tone maps HDR samples, normalized to 0–1 and interleaved with `channels` channels (alpha
/// last when there are four), to linear SDR light in the same primaries: reference white
/// becomes 1.0 and highlights roll off towards it. Each pixel is scaled uniformly to preserve hue.
pub(super) fn tone_map(samples: &mut [f32], channels: usize, transfer: u16) {
    for pixel in samples.chunks_exact_mut(channels) {
        let rgb = &mut pixel[..3];
        if transfer == TRANSFER_HLG {
            for sample in rgb.iter_mut() {
                *sample = hlg_to_scene(*sample);
            }
            // BT.2100 OOTF on a 1,000-nit display (system gamma 1.2).
            let luminance: f32 = rgb.iter().zip(BT2020_LUMA).map(|(c, w)| c * w).sum();
            let gain = HLG_PEAK_NITS * luminance.max(1e-6).powf(0.2) / REFERENCE_WHITE_NITS;
            for sample in rgb.iter_mut() {
                *sample *= gain;
            }
        } else {
            for sample in rgb.iter_mut() {
                *sample = pq_to_nits(*sample) / REFERENCE_WHITE_NITS;
            }
        }
        let peak = rgb.iter().copied().fold(0.0f32, f32::max);
        if peak > KNEE {
            let scale = roll_off(peak) / peak;
            for sample in rgb.iter_mut() {
                *sample *= scale;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pq_reference_white_and_peak() {
        // 58% PQ is BT.2408's 203-nit reference white.
        assert!((pq_to_nits(0.580_69) - 203.0).abs() < 1.0);
        assert!((pq_to_nits(1.0) - 10_000.0).abs() < 1.0);
        assert_eq!(pq_to_nits(0.0), 0.0);
    }

    #[test]
    fn hlg_reference_white_is_sdr_white() {
        // 75% HLG on a 1,000-nit display is reference white.
        let mut white = [0.75, 0.75, 0.75];
        tone_map(&mut white, 3, TRANSFER_HLG);
        assert!(
            white
                .iter()
                .all(|level| (level - roll_off(1.0)).abs() < 0.02)
        );
    }

    #[test]
    fn tone_mapping_keeps_shadows_and_hue_and_bounds_highlights() {
        let mut pixels = [0.3, 0.3, 0.3, 1.0, 1.0, 0.0, 0.9, 0.5];
        tone_map(&mut pixels, 4, TRANSFER_PQ);
        // 0.3 PQ (~10 nits) is below the knee and remains unchanged.
        assert!((pixels[0] - pq_to_nits(0.3) / REFERENCE_WHITE_NITS).abs() < 1e-6);
        assert_eq!(pixels[3], 1.0);
        // The brightest highlight stays within SDR white, with its channels in proportion.
        assert!(pixels[4] <= 1.0 && pixels[4] > 0.99);
        assert_eq!(pixels[5], 0.0);
        let ratio = pixels[6] / pixels[4];
        assert!((ratio - pq_to_nits(0.9) / pq_to_nits(1.0)).abs() < 1e-4);
        assert_eq!(pixels[7], 0.5);
    }
}
