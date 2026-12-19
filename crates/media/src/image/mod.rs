//! Images: decode any supported input to sRGB, resize, and encode.
//!
//! HEIF, HEIC and AVIF go through the statically linked libheif (libde265 for HEVC, libaom for
//! AV1), JPEG XL through jxl-oxide, and everything else through the `image` crate. AVIF output
//! uses libvips' former `heifsave` settings; [`OutputFormat`] leaves room for JPEG XL output.

mod color;
mod decode;
mod heif;
mod palette;
mod placeholder;
mod resize;

use std::sync::atomic::{AtomicBool, Ordering};

pub use decode::{decode, decode_file, decode_file_with_info, decode_with_info};
pub use heif::verify;
pub use palette::{PALETTE_WIDTH, extract as palette};
pub use placeholder::extract as placeholder;
pub use resize::{ResizeSpace, Working, resize, target_size};

pub const MAX_DIMENSION: u32 = 32_768;
pub const MAX_PIXELS: u64 = 100_000_000;

/// 8-bit sRGB pixels, interleaved RGB or RGBA.
#[derive(Clone)]
pub struct Raster {
    pub width: u32,
    pub height: u32,
    pub alpha: bool,
    pub pixels: Vec<u8>,
}

impl Raster {
    fn channels(&self) -> usize {
        if self.alpha { 4 } else { 3 }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutputFormat {
    Avif,
}

impl OutputFormat {
    pub fn content_type(self) -> &'static str {
        match self {
            Self::Avif => "image/avif",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Avif => "avif",
        }
    }
}

/// Encode a raster at a 1–100 quality.
pub fn encode(raster: &Raster, format: OutputFormat, quality: u8) -> Result<Vec<u8>, String> {
    match format {
        OutputFormat::Avif => heif::encode_avif(raster, quality),
    }
}

/// One encoded variant.
pub struct Rendered {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

pub struct Rendition {
    /// Oriented source size.
    pub width: u32,
    pub height: u32,
    /// In the order the variants were requested.
    pub outputs: Vec<Rendered>,
    /// A [`PALETTE_WIDTH`]-wide thumbnail for [`palette`].
    pub thumbnail: Raster,
}

/// Produce every `(width, quality)` variant of one decoded image, each resized from the
/// largest as libvips did. Only one full-size copy of the pixels is alive at a time: the
/// source is handed to the working space and dropped once the largest variant is resampled.
/// Setting `cancel` stops before the next variant.
pub fn render(
    source: Raster,
    variants: &[(u32, u8)],
    format: OutputFormat,
    space: ResizeSpace,
    cancel: &AtomicBool,
) -> Result<Rendition, String> {
    let (source_width, source_height) = (source.width, source.height);
    let size = |width: u32| target_size((source_width, source_height), width);
    let largest = variants
        .iter()
        .map(|(width, _)| *width)
        .chain([PALETTE_WIDTH])
        .max()
        .unwrap_or(PALETTE_WIDTH);
    let working = Working::new(source, space)?;
    let largest = if size(largest) == working.size() {
        working
    } else {
        working.resize(size(largest).0, size(largest).1)?
    };
    let raster = |width: u32| {
        let (width, height) = size(width);
        if (width, height) == largest.size() {
            largest.to_raster()
        } else {
            largest.resize(width, height)?.to_raster()
        }
    };
    let mut outputs: Vec<Rendered> = Vec::with_capacity(variants.len());
    let mut done: Vec<(u32, u32, u8, usize)> = Vec::new();
    for &(width, quality) in variants {
        if cancel.load(Ordering::Relaxed) {
            return Err("rendering was cancelled".into());
        }
        // A source narrower than several requested widths fits each at its own size; one
        // encode serves them all.
        let (target_width, target_height) = size(width);
        if let Some(done) = done
            .iter()
            .find(|&&(w, h, q, _)| (w, h, q) == (target_width, target_height, quality))
        {
            outputs.push(Rendered {
                width: target_width,
                height: target_height,
                data: outputs[done.3].data.clone(),
            });
            continue;
        }
        let raster = raster(width)?;
        done.push((raster.width, raster.height, quality, outputs.len()));
        outputs.push(Rendered {
            width: raster.width,
            height: raster.height,
            data: encode(&raster, format, quality)?,
        });
    }
    Ok(Rendition {
        width: source_width,
        height: source_height,
        outputs,
        thumbnail: raster(PALETTE_WIDTH)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_a_small_source_once_for_every_wider_width() {
        let source = Raster {
            width: 120,
            height: 60,
            alpha: false,
            pixels: (0..120 * 60)
                .flat_map(|i| [(i % 251) as u8, 64, 192])
                .collect(),
        };
        let rendition = render(
            source,
            &[(80, 80), (480, 80), (1_280, 80), (4_200, 60)],
            OutputFormat::Avif,
            ResizeSpace::Linear,
            &AtomicBool::new(false),
        )
        .unwrap();
        let sizes: Vec<_> = rendition
            .outputs
            .iter()
            .map(|output| (output.width, output.height))
            .collect();
        assert_eq!(sizes, [(80, 40), (120, 60), (120, 60), (120, 60)]);
        assert_eq!(rendition.outputs[1].data, rendition.outputs[2].data);
        // Another quality is another encode.
        assert_ne!(rendition.outputs[2].data, rendition.outputs[3].data);
    }
}
