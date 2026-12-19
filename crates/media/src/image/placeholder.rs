//! Compact spatial placeholder (`v1:<base64url>`) encoded as a 40-byte Oklab DCT hash.
//!
//! Layout (40 bytes -> 54 Base64URL characters without padding):
//! - Bytes 0..6: 8-bit quantized `(L_dc, a_dc, b_dc, L_scale, a_scale, b_scale)`.
//! - Bytes 6..40: 67 4-bit non-linearly quantized (`sign(t) * sqrt(|t|)`) triangular DCT AC
//!   coefficients packed two nibbles per byte (low nibble first): 27 for `L` (`cx + cy < 7`),
//!   20 for `a` (`cx + cy < 6`), and 20 for `b` (`cx + cy < 6`).

use std::f64::consts::PI;

use super::Raster;
use super::palette::srgb_f64_to_oklab;

const L_ORDER: usize = 7; // 27 AC coefficients
const C_ORDER: usize = 6; // 20 AC coefficients per chroma channel
const TOTAL_AC: usize = 27 + 20 + 20;
const HASH_BYTES: usize = 6 + TOTAL_AC.div_ceil(2); // 40 bytes

const BASE64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Encode a raster thumbnail into a `v1:<54-char base64url>` Oklab DCT placeholder string.
pub fn extract(image: &Raster) -> String {
    let bytes = encode_bytes(image);
    let mut out = String::with_capacity(3 + 54);
    out.push_str("v1:");
    encode_base64url(&bytes, &mut out);
    out
}

fn encode_bytes(image: &Raster) -> [u8; HASH_BYTES] {
    let width = image.width as usize;
    let height = image.height as usize;
    let pixel_count = width * height;
    if pixel_count == 0 {
        return neutral_placeholder();
    }

    let channels = if image.alpha { 4 } else { 3 };
    let (avg_r, avg_g, avg_b, has_visible) = if image.alpha {
        let mut r_sum = 0.0;
        let mut g_sum = 0.0;
        let mut b_sum = 0.0;
        let mut a_sum = 0.0;
        for pixel in image.pixels.as_chunks::<4>().0 {
            let alpha = f64::from(pixel[3]) / 255.0;
            r_sum += f64::from(pixel[0]) * alpha;
            g_sum += f64::from(pixel[1]) * alpha;
            b_sum += f64::from(pixel[2]) * alpha;
            a_sum += alpha;
        }
        if a_sum > 0.0 {
            (r_sum / a_sum, g_sum / a_sum, b_sum / a_sum, true)
        } else {
            (9.0, 13.0, 20.0, false)
        }
    } else {
        (0.0, 0.0, 0.0, true)
    };

    if !has_visible {
        return neutral_placeholder();
    }

    let mut l_plane = vec![0.0; pixel_count];
    let mut a_plane = vec![0.0; pixel_count];
    let mut b_plane = vec![0.0; pixel_count];

    for (index, pixel) in image.pixels.chunks_exact(channels).enumerate() {
        let (r, g, b) = if image.alpha {
            let alpha = f64::from(pixel[3]) / 255.0;
            (
                avg_r * (1.0 - alpha) + f64::from(pixel[0]) * alpha,
                avg_g * (1.0 - alpha) + f64::from(pixel[1]) * alpha,
                avg_b * (1.0 - alpha) + f64::from(pixel[2]) * alpha,
            )
        } else {
            (
                f64::from(pixel[0]),
                f64::from(pixel[1]),
                f64::from(pixel[2]),
            )
        };
        let lab = srgb_f64_to_oklab(r, g, b);
        l_plane[index] = lab[0];
        a_plane[index] = lab[1];
        b_plane[index] = lab[2];
    }

    let cos_x = cosine_table(width, L_ORDER);
    let cos_y = cosine_table(height, L_ORDER);

    let (l_dc, l_ac, l_scale) = dct_channel(&l_plane, width, height, L_ORDER, &cos_x, &cos_y);
    let (a_dc, a_ac, a_scale) = dct_channel(&a_plane, width, height, C_ORDER, &cos_x, &cos_y);
    let (b_dc, b_ac, b_scale) = dct_channel(&b_plane, width, height, C_ORDER, &cos_x, &cos_y);

    let mut bytes = [0u8; HASH_BYTES];
    bytes[0] = quantize_u8(l_dc);
    bytes[1] = quantize_u8((a_dc + 0.4) / 0.8);
    bytes[2] = quantize_u8((b_dc + 0.4) / 0.8);
    bytes[3] = quantize_u8(l_scale / 0.6);
    bytes[4] = quantize_u8(a_scale / 0.3);
    bytes[5] = quantize_u8(b_scale / 0.3);

    let mut nibble = 0usize;
    pack_ac(&mut bytes, &mut nibble, &l_ac, l_scale);
    pack_ac(&mut bytes, &mut nibble, &a_ac, a_scale);
    pack_ac(&mut bytes, &mut nibble, &b_ac, b_scale);
    bytes
}

fn neutral_placeholder() -> [u8; HASH_BYTES] {
    let lab = srgb_f64_to_oklab(9.0, 13.0, 20.0);
    let mut bytes = [0u8; HASH_BYTES];
    bytes[0] = quantize_u8(lab[0]);
    bytes[1] = quantize_u8((lab[1] + 0.4) / 0.8);
    bytes[2] = quantize_u8((lab[2] + 0.4) / 0.8);
    // Zero AC scale with midpoint nibbles (8) decodes to a flat neutral field.
    for byte in &mut bytes[6..] {
        *byte = 0x88;
    }
    bytes[HASH_BYTES - 1] = 0x08;
    bytes
}

fn cosine_table(len: usize, order: usize) -> Vec<f64> {
    let mut table = vec![0.0; order * len];
    let scale = PI / len as f64;
    for k in 0..order {
        for i in 0..len {
            table[k * len + i] = (scale * k as f64 * (i as f64 + 0.5)).cos();
        }
    }
    table
}

/// Separable 2D DCT-II over the triangular frequency domain `cx + cy < order`.
fn dct_channel(
    plane: &[f64],
    width: usize,
    height: usize,
    order: usize,
    cos_x: &[f64],
    cos_y: &[f64],
) -> (f64, Vec<f64>, f64) {
    // Pass 1: horizontal 1D DCT for each row across `cx = 0..order`.
    let mut row_dct = vec![0.0; height * order];
    for y in 0..height {
        let row = &plane[y * width..(y + 1) * width];
        let out_row = &mut row_dct[y * order..(y + 1) * order];
        for cx in 0..order {
            let fx = &cos_x[cx * width..(cx + 1) * width];
            let mut sum = 0.0;
            for x in 0..width {
                sum += row[x] * fx[x];
            }
            out_row[cx] = sum;
        }
    }

    // Pass 2: vertical 1D DCT for each `(cx, cy)` with `cx + cy < order`.
    let norm = 1.0 / (width * height) as f64;
    let mut dc = 0.0;
    let mut ac = Vec::with_capacity(order * (order + 1) / 2 - 1);
    let mut scale = 0.0_f64;
    for cy in 0..order {
        let fy = &cos_y[cy * height..(cy + 1) * height];
        for cx in 0..(order - cy) {
            let mut sum = 0.0;
            for y in 0..height {
                sum += row_dct[y * order + cx] * fy[y];
            }
            let coeff = sum * norm;
            if cx == 0 && cy == 0 {
                dc = coeff;
            } else {
                ac.push(coeff);
                scale = scale.max(coeff.abs());
            }
        }
    }
    (dc, ac, scale)
}

fn quantize_u8(normalized: f64) -> u8 {
    (normalized.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn pack_ac(bytes: &mut [u8; HASH_BYTES], nibble: &mut usize, ac: &[f64], scale: f64) {
    for &value in ac {
        let t = if scale > 0.0 {
            (value / scale).clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let mapped = if t == 0.0 {
            0.0
        } else {
            t.signum() * t.abs().sqrt()
        };
        let q = ((0.5 + 0.5 * mapped).clamp(0.0, 1.0) * 15.0).round() as u8;
        let byte_idx = 6 + (*nibble >> 1);
        bytes[byte_idx] |= q << ((*nibble & 1) << 2);
        *nibble += 1;
    }
}

fn encode_base64url(input: &[u8], out: &mut String) {
    let (chunks, remainder) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]);
        out.push(BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[((n >> 6) & 0x3f) as usize] as char);
        out.push(BASE64URL_ALPHABET[(n & 0x3f) as usize] as char);
    }
    match remainder {
        [a] => {
            let n = u32::from(*a) << 16;
            out.push(BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
        }
        [a, b] => {
            let n = (u32::from(*a) << 16) | (u32::from(*b) << 8);
            out.push(BASE64URL_ALPHABET[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n >> 12) & 0x3f) as usize] as char);
            out.push(BASE64URL_ALPHABET[((n >> 6) & 0x3f) as usize] as char);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raster(width: u32, height: u32, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Raster {
        let pixels = (0..height)
            .flat_map(|y| (0..width).map(move |x| (x, y)))
            .flat_map(|(x, y)| pixel(x, y))
            .collect();
        Raster {
            width,
            height,
            alpha: true,
            pixels,
        }
    }

    #[test]
    fn produces_v1_prefixed_54_char_base64url_string() {
        let image = raster(32, 32, |x, y| [(x * 8) as u8, (y * 8) as u8, 128, 255]);
        let encoded = extract(&image);
        assert!(encoded.starts_with("v1:"));
        assert_eq!(encoded.len(), 3 + 54);
        assert!(
            encoded[3..]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        );
    }

    #[test]
    fn distinguishes_spatial_layouts_with_identical_histograms() {
        let left_red = raster(16, 16, |x, _| {
            if x < 8 {
                [240, 40, 40, 255]
            } else {
                [40, 80, 240, 255]
            }
        });
        let top_red = raster(16, 16, |_, y| {
            if y < 8 {
                [240, 40, 40, 255]
            } else {
                [40, 80, 240, 255]
            }
        });
        assert_ne!(extract(&left_red), extract(&top_red));
    }

    #[test]
    fn handles_fully_transparent_images_cleanly() {
        let encoded = extract(&raster(8, 8, |_, _| [0, 0, 0, 0]));
        assert!(encoded.starts_with("v1:"));
        assert_eq!(encoded.len(), 3 + 54);
    }
}
