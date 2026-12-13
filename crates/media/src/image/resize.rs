//! Lanczos3 resampling with premultiplied alpha, in linear light or gamma-encoded sRGB.

use std::sync::OnceLock;

use fast_image_resize::{
    FilterType, MulDiv, PixelComponentMapper, PixelType, ResizeAlg, ResizeOptions, Resizer,
    create_srgb_mapper, images::Image,
};

use super::Raster;

/// Fit within `width`, never enlarging, keeping the aspect ratio with libvips' rounding.
pub fn target_size(source: (u32, u32), width: u32) -> (u32, u32) {
    let (source_width, source_height) = source;
    let target_width = width.min(source_width).max(1);
    let target_height = ((u64::from(source_height) * u64::from(target_width)
        + u64::from(source_width) / 2)
        / u64::from(source_width))
    .max(1) as u32;
    (target_width, target_height)
}

/// The space the resampling filter works in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ResizeSpace {
    /// 16-bit linear light, so thin bright lines on dark backgrounds (text, logos) keep
    /// their brightness instead of being darkened by averaging gamma-encoded values.
    #[default]
    Linear,
    /// 8-bit gamma-encoded sRGB, as libvips did.
    Srgb,
}

fn pixel_type(alpha: bool, space: ResizeSpace) -> PixelType {
    match (alpha, space) {
        (false, ResizeSpace::Srgb) => PixelType::U8x3,
        (true, ResizeSpace::Srgb) => PixelType::U8x4,
        (false, ResizeSpace::Linear) => PixelType::U16x3,
        (true, ResizeSpace::Linear) => PixelType::U16x4,
    }
}

fn srgb_mapper() -> &'static PixelComponentMapper {
    static MAPPER: OnceLock<PixelComponentMapper> = OnceLock::new();
    MAPPER.get_or_init(create_srgb_mapper)
}

/// Pixels prepared for resampling in a given space.
pub struct Working {
    space: ResizeSpace,
    alpha: bool,
    image: Image<'static>,
}

impl Working {
    /// Takes the raster so the 8-bit pixels are freed once the working copy exists.
    pub fn new(raster: Raster, space: ResizeSpace) -> Result<Self, String> {
        let source = Image::from_vec_u8(
            raster.width,
            raster.height,
            raster.pixels,
            pixel_type(raster.alpha, ResizeSpace::Srgb),
        )
        .map_err(|error| format!("cannot resize: {error}"))?;
        let image = match space {
            ResizeSpace::Srgb => source,
            ResizeSpace::Linear => {
                // Colour channels go through the sRGB transfer curve; alpha is only widened.
                let mut linear =
                    Image::new(raster.width, raster.height, pixel_type(raster.alpha, space));
                srgb_mapper()
                    .forward_map(&source, &mut linear)
                    .map_err(|error| format!("cannot linearize: {error}"))?;
                linear
            }
        };
        let mut image = image;
        if raster.alpha {
            // Premultiply in place once; letting the resizer do it would copy the whole
            // source image for every resample.
            MulDiv::new()
                .multiply_alpha_inplace(&mut image)
                .map_err(|error| format!("cannot premultiply: {error}"))?;
        }
        Ok(Self {
            space,
            alpha: raster.alpha,
            image,
        })
    }

    pub fn size(&self) -> (u32, u32) {
        (self.image.width(), self.image.height())
    }

    /// Lanczos3 with premultiplied alpha.
    pub fn resize(&self, width: u32, height: u32) -> Result<Self, String> {
        let mut target = Image::new(width, height, self.image.pixel_type());
        Resizer::new()
            .resize(
                &self.image,
                &mut target,
                &ResizeOptions::new()
                    .resize_alg(ResizeAlg::Convolution(FilterType::Lanczos3))
                    .use_alpha(false),
            )
            .map_err(|error| format!("cannot resize: {error}"))?;
        Ok(Self {
            space: self.space,
            alpha: self.alpha,
            image: target,
        })
    }

    pub fn to_raster(&self) -> Result<Raster, String> {
        let (width, height) = self.size();
        let straight;
        let image = if self.alpha {
            let mut copy = self.image.copy();
            MulDiv::new()
                .divide_alpha_inplace(&mut copy)
                .map_err(|error| format!("cannot unpremultiply: {error}"))?;
            straight = copy;
            &straight
        } else {
            &self.image
        };
        let pixels = match self.space {
            ResizeSpace::Srgb => image.buffer().to_vec(),
            ResizeSpace::Linear => {
                let mut encoded =
                    Image::new(width, height, pixel_type(self.alpha, ResizeSpace::Srgb));
                srgb_mapper()
                    .backward_map(image, &mut encoded)
                    .map_err(|error| format!("cannot encode sRGB: {error}"))?;
                encoded.into_vec()
            }
        };
        Ok(Raster {
            width,
            height,
            alpha: self.alpha,
            pixels,
        })
    }
}

/// Resize one raster; [`super::render`] keeps intermediate pixels in the working space instead.
pub fn resize(
    raster: &Raster,
    width: u32,
    height: u32,
    space: ResizeSpace,
) -> Result<Raster, String> {
    if (width, height) == (raster.width, raster.height) {
        return Ok(raster.clone());
    }
    Working::new(raster.clone(), space)?
        .resize(width, height)?
        .to_raster()
}
