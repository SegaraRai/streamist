//! Decoding: every supported input to oriented 8-bit sRGB.

use std::{
    fs::File,
    io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
};

use image::{ColorType, DynamicImage, ImageDecoder, ImageReader, Limits, metadata::Orientation};
use jxl_oxide::integration::JxlDecoder;
use lcms2::{ColorSpaceSignature, Flags, Intent, PixelFormat, Profile, Transform};

use super::{MAX_DIMENSION, MAX_PIXELS, Raster, heif};

/// Allocation cap for one decode in the `image` crate and jxl-oxide.
const MAX_DECODE_BYTES: u64 = 512 * 1024 * 1024;
/// libheif parses from memory; a still HEIF/AVIF of the largest allowed size is far smaller.
const MAX_HEIF_BYTES: u64 = 256 * 1024 * 1024;

/// Decode an image held in memory, such as embedded artwork.
pub fn decode(bytes: &[u8]) -> Result<Raster, String> {
    decode_reader(Cursor::new(bytes))
}

/// Decode an image file without reading it into memory first, so the input size does not
/// add to the pixel buffers (HEIF is the exception, see [`MAX_HEIF_BYTES`]).
pub fn decode_file(path: &Path) -> Result<Raster, String> {
    let file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
    decode_reader(BufReader::new(file))
}

/// Decode oriented sRGB pixels. Animated and multi-page inputs yield their first frame or
/// primary image.
fn decode_reader<R: BufRead + Seek>(mut reader: R) -> Result<Raster, String> {
    let mut head = Vec::with_capacity(64);
    (&mut reader)
        .take(64)
        .read_to_end(&mut head)
        .map_err(|error| format!("cannot read image: {error}"))?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|error| format!("cannot read image: {error}"))?;
    let (image, profile) = if is_jxl(&head) {
        decode_jxl(reader)?
    } else if is_heif(&head) {
        let mut bytes = Vec::new();
        reader
            .take(MAX_HEIF_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("cannot read image: {error}"))?;
        if bytes.len() as u64 > MAX_HEIF_BYTES {
            return Err("HEIF input is too large".into());
        }
        heif::decode(&bytes)?
    } else {
        decode_common(reader)?
    };
    Ok(to_srgb(image, profile.as_deref()))
}

pub(super) fn check_size(width: u32, height: u32) -> Result<(), String> {
    if width == 0
        || height == 0
        || width > MAX_DIMENSION
        || height > MAX_DIMENSION
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("image dimensions exceed the limits".into());
    }
    Ok(())
}

fn limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    limits
}

fn is_jxl(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xff, 0x0a]) || bytes.starts_with(b"\0\0\0\x0cJXL \r\n\x87\n")
}

/// ISO base media files whose major or compatible brands name a still-image HEIF profile.
fn is_heif(bytes: &[u8]) -> bool {
    if bytes.len() < 16 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let size = u32::from_be_bytes(bytes[..4].try_into().expect("four bytes")) as usize;
    let header = &bytes[8..size.clamp(16, bytes.len())];
    header
        .as_chunks::<4>()
        .0
        .iter()
        .enumerate()
        .any(|(index, brand)| {
            index != 1
                && matches!(
                    brand,
                    b"heic"
                        | b"heix"
                        | b"heim"
                        | b"heis"
                        | b"hevc"
                        | b"hevx"
                        | b"mif1"
                        | b"msf1"
                        | b"avif"
                        | b"avis"
                        | b"avci"
                        | b"mif2"
                )
        })
}

fn decode_common<R: BufRead + Seek>(reader: R) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    let mut reader = ImageReader::new(reader)
        .with_guessed_format()
        .map_err(|error| format!("cannot read image: {error}"))?;
    reader.limits(limits());
    let mut decoder = reader
        .into_decoder()
        .map_err(|error| format!("unsupported image input: {error}"))?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    let profile = decoder.icc_profile().ok().flatten();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder)
        .map_err(|error| format!("image decode failed: {error}"))?;
    image.apply_orientation(orientation);
    Ok((image, profile))
}

fn decode_jxl<R: BufRead + Seek>(reader: R) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    let mut decoder =
        JxlDecoder::new(reader).map_err(|error| format!("invalid JPEG XL input: {error}"))?;
    decoder
        .set_limits(limits())
        .map_err(|error| format!("JPEG XL exceeds decode limits: {error}"))?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    let profile = decoder
        .icc_profile()
        .map_err(|error| format!("invalid JPEG XL color profile: {error}"))?;
    let image = DynamicImage::from_decoder(decoder)
        .map_err(|error| format!("JPEG XL decode failed: {error}"))?;
    Ok((image, profile))
}

/// Convert to 8-bit sRGB through the embedded ICC profile, as libvips' thumbnail did with a
/// relative colorimetric intent. Profiles that do not describe the decoded pixels (CMYK
/// profiles after the decoder already converted to RGB, broken profiles) are ignored.
fn to_srgb(image: DynamicImage, profile: Option<&[u8]>) -> Raster {
    let alpha = image.color().has_alpha();
    let (width, height) = (image.width(), image.height());
    let wide = image.color().bytes_per_pixel() / image.color().channel_count() > 1;
    let gray = matches!(
        image.color(),
        ColorType::L8 | ColorType::La8 | ColorType::L16 | ColorType::La16
    );
    let output_format = if alpha {
        PixelFormat::RGBA_8
    } else {
        PixelFormat::RGB_8
    };
    let profile = profile.and_then(|bytes| Profile::new_icc(bytes).ok());
    // Gray profiles only describe gray pixels; RGB profiles describe anything the decoder
    // already expanded to RGB. Anything else (CMYK after conversion) is left as sRGB.
    let input_format = match &profile {
        Some(profile) if profile.color_space() == ColorSpaceSignature::RgbData => {
            Some(match (wide, alpha) {
                (false, false) => PixelFormat::RGB_8,
                (false, true) => PixelFormat::RGBA_8,
                (true, false) => PixelFormat::RGB_16,
                (true, true) => PixelFormat::RGBA_16,
            })
        }
        Some(profile)
            if profile.color_space() == ColorSpaceSignature::GrayData && gray && !wide =>
        {
            Some(if alpha {
                PixelFormat::GRAYA_8
            } else {
                PixelFormat::GRAY_8
            })
        }
        _ => None,
    };
    let transform = profile
        .zip(input_format)
        .and_then(|(profile, input_format)| {
            Transform::<u8, u8>::new_flags(
                &profile,
                input_format,
                &Profile::new_srgb(),
                output_format,
                Intent::RelativeColorimetric,
                Flags::COPY_ALPHA,
            )
            .ok()
            .map(|transform| (transform, input_format))
        });
    let channels = if alpha { 4 } else { 3 };
    let pixels = match transform {
        None if alpha => image.into_rgba8().into_raw(),
        None => image.into_rgb8().into_raw(),
        // Same layout in and out: convert without a second 100-megapixel buffer.
        Some((transform, format)) if format == output_format => {
            let mut pixels = if alpha {
                image.into_rgba8().into_raw()
            } else {
                image.into_rgb8().into_raw()
            };
            transform.transform_in_place(&mut pixels);
            pixels
        }
        Some((transform, format)) => {
            let mut pixels = vec![0u8; width as usize * height as usize * channels];
            match format {
                PixelFormat::RGB_16 => {
                    transform.transform_pixels(
                        bytemuck::cast_slice(&image.into_rgb16().into_raw()),
                        &mut pixels,
                    );
                }
                PixelFormat::RGBA_16 => {
                    transform.transform_pixels(
                        bytemuck::cast_slice(&image.into_rgba16().into_raw()),
                        &mut pixels,
                    );
                }
                PixelFormat::GRAYA_8 => {
                    transform.transform_pixels(&image.into_luma_alpha8().into_raw(), &mut pixels)
                }
                _ => transform.transform_pixels(&image.into_luma8().into_raw(), &mut pixels),
            }
            pixels
        }
    };
    Raster {
        width,
        height,
        alpha,
        pixels,
    }
}
