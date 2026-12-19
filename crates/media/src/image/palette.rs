//! Colour palette of a cover thumbnail: weighted k-means in Oklab, with each swatch's share
//! of the image and its spatial centroid.

use super::Raster;
use crate::contract::{ImagePalette, ImagePaletteSwatch};

/// Width of the thumbnail the palette is computed from.
pub const PALETTE_WIDTH: u32 = 160;

const SWATCH_COUNT: usize = 12;
const ITERATIONS: usize = 12;

#[derive(Clone, Copy, Default)]
struct Sample {
    lab: [f64; 3],
    x: f64,
    y: f64,
    weight: f64,
}

pub fn extract(image: &Raster) -> ImagePalette {
    let (width, height) = (image.width, image.height);
    let channels = if image.alpha { 4 } else { 3 };
    let samples = image
        .pixels
        .chunks_exact(channels)
        .enumerate()
        .filter_map(|(index, pixel)| {
            let (x, y) = ((index as u32) % width, (index as u32) / width);
            let alpha = if image.alpha {
                f64::from(pixel[3]) / 255.0
            } else {
                1.0
            };
            (alpha >= 0.125).then_some(Sample {
                lab: srgb_to_oklab(pixel[0], pixel[1], pixel[2]),
                x: if width > 1 {
                    f64::from(x) / f64::from(width - 1)
                } else {
                    0.5
                },
                y: if height > 1 {
                    f64::from(y) / f64::from(height - 1)
                } else {
                    0.5
                },
                weight: alpha,
            })
        })
        .collect::<Vec<_>>();
    if samples.is_empty() {
        let lab = srgb_to_oklab(9, 13, 20);
        return ImagePalette {
            algorithm: "oklab-kmeans-v1".to_owned(),
            dominant: "#090d14".to_owned(),
            accent: "#090d14".to_owned(),
            swatches: vec![ImagePaletteSwatch {
                hex: "#090d14".to_owned(),
                population: 1.0,
                x: 0.5,
                y: 0.5,
                lightness: rounded(lab[0].clamp(0.0, 1.0)),
                chroma: rounded(lab[1].hypot(lab[2]).clamp(0.0, 0.5)),
                hue: rounded(lab[2].atan2(lab[1]).to_degrees().rem_euclid(360.0)),
            }],
        };
    }

    let count = SWATCH_COUNT.min(samples.len());
    let mut centers = Vec::with_capacity(count);
    centers.push(
        samples
            .iter()
            .max_by(|left, right| {
                let left_score = left.weight * (0.05 + left.lab[1].hypot(left.lab[2]));
                let right_score = right.weight * (0.05 + right.lab[1].hypot(right.lab[2]));
                left_score.total_cmp(&right_score)
            })
            .expect("samples are non-empty")
            .lab,
    );
    while centers.len() < count {
        let candidate = samples
            .iter()
            .max_by(|left, right| {
                weighted_nearest_distance(left, &centers)
                    .total_cmp(&weighted_nearest_distance(right, &centers))
            })
            .expect("samples are non-empty");
        if weighted_nearest_distance(candidate, &centers) < 1e-8 {
            break;
        }
        centers.push(candidate.lab);
    }

    let mut assignments = vec![0usize; samples.len()];
    for _ in 0..ITERATIONS {
        let mut sums = vec![[0.0; 4]; centers.len()];
        for (index, sample) in samples.iter().enumerate() {
            let cluster = nearest(sample.lab, &centers);
            assignments[index] = cluster;
            for (sum, channel) in sums[cluster][..3].iter_mut().zip(sample.lab) {
                *sum += channel * sample.weight;
            }
            sums[cluster][3] += sample.weight;
        }
        for (center, sum) in centers.iter_mut().zip(sums) {
            if sum[3] > 0.0 {
                *center = [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]];
            }
        }
    }

    let total_weight = samples.iter().map(|sample| sample.weight).sum::<f64>();
    let mut stats = vec![[0.0; 3]; centers.len()];
    for (sample, cluster) in samples.iter().zip(assignments) {
        stats[cluster][0] += sample.weight;
        stats[cluster][1] += sample.x * sample.weight;
        stats[cluster][2] += sample.y * sample.weight;
    }
    let mut swatches = centers
        .into_iter()
        .zip(stats)
        .filter(|(_, stat)| stat[0] > 0.0)
        .map(|(lab, stat)| {
            let chroma = lab[1].hypot(lab[2]);
            let mut hue = lab[2].atan2(lab[1]).to_degrees();
            if hue < 0.0 {
                hue += 360.0;
            }
            ImagePaletteSwatch {
                hex: oklab_to_hex(lab),
                population: rounded(stat[0] / total_weight),
                x: rounded(stat[1] / stat[0]),
                y: rounded(stat[2] / stat[0]),
                lightness: rounded(lab[0].clamp(0.0, 1.0)),
                chroma: rounded(chroma.clamp(0.0, 0.5)),
                hue: rounded(hue),
            }
        })
        .collect::<Vec<_>>();
    swatches.sort_by(|left, right| right.population.total_cmp(&left.population));
    let dominant = swatches[0].hex.clone();
    let accent = swatches
        .iter()
        .max_by(|left, right| accent_score(left).total_cmp(&accent_score(right)))
        .expect("palette has a swatch")
        .hex
        .clone();
    ImagePalette {
        algorithm: "oklab-kmeans-v1".to_owned(),
        dominant,
        accent,
        swatches,
    }
}

fn nearest(lab: [f64; 3], centers: &[[f64; 3]]) -> usize {
    centers
        .iter()
        .enumerate()
        .min_by(|(_, left), (_, right)| distance(lab, **left).total_cmp(&distance(lab, **right)))
        .map(|(index, _)| index)
        .unwrap_or(0)
}

fn weighted_nearest_distance(sample: &Sample, centers: &[[f64; 3]]) -> f64 {
    centers
        .iter()
        .map(|center| distance(sample.lab, *center))
        .fold(f64::INFINITY, f64::min)
        * sample.weight
}

fn distance(left: [f64; 3], right: [f64; 3]) -> f64 {
    (left[0] - right[0]).powi(2) + (left[1] - right[1]).powi(2) + (left[2] - right[2]).powi(2)
}

fn accent_score(swatch: &ImagePaletteSwatch) -> f64 {
    let usable_lightness = (1.0 - ((swatch.lightness - 0.62).abs() / 0.62)).max(0.0);
    swatch.population * 0.45 + (swatch.chroma / 0.32).min(1.0) * 0.4 + usable_lightness * 0.15
}

fn srgb_to_oklab(red: u8, green: u8, blue: u8) -> [f64; 3] {
    srgb_f64_to_oklab(f64::from(red), f64::from(green), f64::from(blue))
}

pub(super) fn srgb_f64_to_oklab(red: f64, green: f64, blue: f64) -> [f64; 3] {
    fn linear(value: f64) -> f64 {
        let value = (value / 255.0).clamp(0.0, 1.0);
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    }
    let (r, g, b) = (linear(red), linear(green), linear(blue));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
}

fn oklab_to_hex(lab: [f64; 3]) -> String {
    let l = lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2];
    let m = lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2];
    let s = lab[0] - 0.0894841775 * lab[1] - 1.291485548 * lab[2];
    let (l, m, s) = (l.powi(3), m.powi(3), s.powi(3));
    let encode = |value: f64| {
        let value = if value <= 0.0031308 {
            12.92 * value
        } else {
            1.055 * value.powf(1.0 / 2.4) - 0.055
        };
        (value.clamp(0.0, 1.0) * 255.0).round() as u8
    };
    format!(
        "#{:02x}{:02x}{:02x}",
        encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    )
}

fn rounded(value: f64) -> f64 {
    (value * 10_000.0).round() / 10_000.0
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
    fn oklab_round_trips_primary_colors() {
        assert_eq!(oklab_to_hex(srgb_to_oklab(255, 0, 0)), "#ff0000");
        assert_eq!(oklab_to_hex(srgb_to_oklab(0, 255, 0)), "#00ff00");
        assert_eq!(oklab_to_hex(srgb_to_oklab(0, 0, 255)), "#0000ff");
    }

    #[test]
    fn extracts_population_and_spatial_centroids() {
        let image = raster(20, 10, |x, _| {
            if x < 10 {
                [255, 0, 0, 255]
            } else {
                [0, 0, 255, 255]
            }
        });
        let palette = extract(&image);
        assert_eq!(palette.swatches.len(), 2);
        assert!(
            palette
                .swatches
                .iter()
                .all(|swatch| (swatch.population - 0.5).abs() < 0.01)
        );
        assert!(palette.swatches.iter().any(|swatch| swatch.x < 0.3));
        assert!(palette.swatches.iter().any(|swatch| swatch.x > 0.7));
    }

    #[test]
    fn gives_fully_transparent_images_a_non_null_neutral_palette() {
        let palette = extract(&raster(8, 8, |_, _| [0, 0, 0, 0]));
        assert_eq!(palette.dominant, "#090d14");
        assert_eq!(palette.accent, "#090d14");
        assert_eq!(palette.swatches.len(), 1);
        assert_eq!(palette.swatches[0].population, 1.0);
    }
}
