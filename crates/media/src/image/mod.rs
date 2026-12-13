//! Images: decode any supported input to sRGB, resize, and encode.
//!
//! HEIF, HEIC and AVIF go through the statically linked libheif (libde265 for HEVC, libaom for
//! AV1), JPEG XL through jxl-oxide, and everything else through the `image` crate. AVIF output
//! uses libvips' former `heifsave` settings; [`OutputFormat`] leaves room for JPEG XL output.

mod decode;
mod heif;
mod palette;
mod resize;

use std::sync::atomic::{AtomicBool, Ordering};

pub use decode::{decode, decode_file};
pub use heif::verify;
pub use palette::{PALETTE_WIDTH, extract as palette};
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
    let mut outputs = Vec::with_capacity(variants.len());
    for &(width, quality) in variants {
        if cancel.load(Ordering::Relaxed) {
            return Err("rendering was cancelled".into());
        }
        let raster = raster(width)?;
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
