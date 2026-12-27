//! Decoding: every supported input to oriented 8-bit sRGB.

use std::{
    fs::File,
    io::{BufRead, BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
};

use image::{
    ColorType, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, metadata::Orientation,
};
use jxl_oxide::{AllocTracker, EnumColourEncoding, JxlImage};
use lcms2::{ColorSpaceSignature, Flags, Intent, PixelFormat, Profile, Transform};
use zune_core::{colorspace::ColorSpace as ZuneColorSpace, options::DecoderOptions};
use zune_jpeg::JpegDecoder;

use crate::contract::SourceImageInfo;

use super::{
    MAX_DIMENSION, MAX_PIXELS, Raster,
    color::{Color, cicp_profile},
    heif,
};

/// Allocation cap for one decode in the `image` crate and jxl-oxide.
const MAX_DECODE_BYTES: u64 = 512 * 1024 * 1024;
/// libheif parses from memory; a still HEIF/AVIF of the largest allowed size is far smaller.
const MAX_HEIF_BYTES: u64 = 256 * 1024 * 1024;

/// Decode an image held in memory, such as embedded artwork.
pub fn decode(bytes: &[u8]) -> Result<Raster, String> {
    decode_with_info(bytes).map(|(raster, _)| raster)
}

/// Decode an image held in memory and report its original technical properties.
pub fn decode_with_info(bytes: &[u8]) -> Result<(Raster, SourceImageInfo), String> {
    decode_reader(Cursor::new(bytes))
}

/// Decode an image file without reading it into memory first, so the input size does not
/// add to the pixel buffers (HEIF is the exception, see [`MAX_HEIF_BYTES`]).
pub fn decode_file(path: &Path) -> Result<Raster, String> {
    decode_file_with_info(path).map(|(raster, _)| raster)
}

/// Decode an image file and report its original technical properties.
pub fn decode_file_with_info(path: &Path) -> Result<(Raster, SourceImageInfo), String> {
    let file = File::open(path).map_err(|error| format!("cannot open input: {error}"))?;
    decode_reader(BufReader::new(file))
}

/// Decode oriented sRGB pixels. Animated and multi-page inputs yield their first frame or
/// primary image.
fn decode_reader<R: BufRead + Seek>(mut reader: R) -> Result<(Raster, SourceImageInfo), String> {
    let mut head = Vec::with_capacity(64);
    (&mut reader)
        .take(64)
        .read_to_end(&mut head)
        .map_err(|error| format!("cannot read image: {error}"))?;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|error| format!("cannot read image: {error}"))?;
    let (image, color, format, bit_depth, color_format_override) = if is_jxl(&head) {
        let (image, color, bit_depth, color_format) = decode_jxl(reader)?;
        (image, color, "jxl", bit_depth, Some(color_format))
    } else if is_heif(&head) {
        let mut bytes = Vec::new();
        reader
            .take(MAX_HEIF_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("cannot read image: {error}"))?;
        if bytes.len() as u64 > MAX_HEIF_BYTES {
            return Err("HEIF input is too large".into());
        }
        let format = if is_avif(&head) { "avif" } else { "heic" };
        let (image, color, bit_depth) = heif::decode(&bytes)?;
        (image, color, format, bit_depth, None)
    } else {
        decode_common(reader)?
    };
    let color_format = color_format_override.unwrap_or_else(|| color_format_of(image.color()));
    let color_space = classify_color_space(&color, color_format == "cmyk");
    let info = SourceImageInfo {
        width: image.width(),
        height: image.height(),
        format: format.into(),
        bit_depth,
        color_format: color_format.into(),
        color_space: color_space.into(),
        has_alpha: image.color().has_alpha(),
    };
    Ok((to_srgb(image, &color), info))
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

fn is_avif(bytes: &[u8]) -> bool {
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
        .any(|(index, brand)| index != 1 && matches!(brand, b"avif" | b"avis"))
}

fn format_name(format: Option<ImageFormat>) -> &'static str {
    match format {
        Some(ImageFormat::Png) => "png",
        Some(ImageFormat::Jpeg) => "jpeg",
        Some(ImageFormat::WebP) => "webp",
        Some(ImageFormat::Gif) => "gif",
        Some(ImageFormat::Bmp) => "bmp",
        Some(ImageFormat::Tiff) => "tiff",
        Some(ImageFormat::Avif) => "avif",
        Some(ImageFormat::Ico) => "ico",
        Some(ImageFormat::Pnm) => "pnm",
        Some(ImageFormat::Tga) => "tga",
        Some(ImageFormat::Qoi) => "qoi",
        _ => "unknown",
    }
}

fn color_format_of(color: ColorType) -> &'static str {
    match color {
        ColorType::L8 | ColorType::L16 => "gray",
        ColorType::La8 | ColorType::La16 => "graya",
        ColorType::Rgb8 | ColorType::Rgb16 | ColorType::Rgb32F => "rgb",
        ColorType::Rgba8 | ColorType::Rgba16 | ColorType::Rgba32F => "rgba",
        _ => "rgb",
    }
}

fn bit_depth_of(color: ColorType) -> u8 {
    match color {
        ColorType::L8 | ColorType::La8 | ColorType::Rgb8 | ColorType::Rgba8 => 8,
        ColorType::L16 | ColorType::La16 | ColorType::Rgb16 | ColorType::Rgba16 => 16,
        ColorType::Rgb32F | ColorType::Rgba32F => 32,
        _ => 8,
    }
}

fn classify_color_space(color: &Color, is_cmyk: bool) -> &'static str {
    if is_cmyk {
        return "cmyk";
    }
    match color {
        Color::Unspecified => "srgb",
        Color::Cicp { primaries, .. } => match *primaries {
            1 => "srgb",
            9 => "bt2020",
            12 => "display-p3",
            _ => "icc",
        },
        Color::Icc(bytes) => {
            if let Ok(profile) = Profile::new_icc(bytes) {
                if profile.color_space() == ColorSpaceSignature::CmykData {
                    return "cmyk";
                }
                if profile.color_space() == ColorSpaceSignature::GrayData {
                    return "gray";
                }
            }
            let lower = String::from_utf8_lossy(bytes).to_ascii_lowercase();
            if lower.contains("display p3") || lower.contains("dci-p3") || lower.contains("p3") {
                "display-p3"
            } else if lower.contains("adobe rgb") || lower.contains("adobergb") {
                "adobe-rgb"
            } else if lower.contains("rec. 2020")
                || lower.contains("bt.2020")
                || lower.contains("2020")
            {
                "bt2020"
            } else if lower.contains("srgb") {
                "srgb"
            } else {
                "icc"
            }
        }
    }
}

fn decode_common<R: BufRead + Seek>(
    reader: R,
) -> Result<(DynamicImage, Color, &'static str, u8, Option<&'static str>), String> {
    let reader = ImageReader::new(reader)
        .with_guessed_format()
        .map_err(|error| format!("cannot read image: {error}"))?;
    let format = format_name(reader.format());
    let mut reader = if reader.format() == Some(ImageFormat::Jpeg) {
        let mut inner = reader.into_inner();
        if let Some((image, color)) = decode_cmyk_jpeg(&mut inner)? {
            return Ok((image, color, "jpeg", 8, Some("cmyk")));
        }
        inner
            .seek(SeekFrom::Start(0))
            .map_err(|error| format!("cannot read image: {error}"))?;
        ImageReader::with_format(inner, ImageFormat::Jpeg)
    } else {
        reader
    };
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
    let bit_depth = bit_depth_of(image.color());
    Ok((
        image,
        profile.map_or(Color::Unspecified, Color::Icc),
        format,
        bit_depth,
        None,
    ))
}

/// Decodes a CMYK or YCCK JPEG through its CMYK profile, which the `image` crate skips by
/// converting the inks to RGB arithmetically. Returns `None` for any other JPEG, and for CMYK
/// without a usable profile, which that arithmetic is the best guess for.
fn decode_cmyk_jpeg<R: BufRead + Seek>(
    reader: &mut R,
) -> Result<Option<(DynamicImage, Color)>, String> {
    let options = DecoderOptions::default()
        .set_max_width(MAX_DIMENSION as usize)
        .set_max_height(MAX_DIMENSION as usize);
    let mut decoder = JpegDecoder::new_with_options(&mut *reader, options);
    if decoder.decode_headers().is_err() {
        // Left to the `image` crate, which reports the error.
        return Ok(None);
    }
    let input = decoder.input_colorspace();
    if !matches!(input, Some(ZuneColorSpace::CMYK | ZuneColorSpace::YCCK)) {
        return Ok(None);
    }
    let Some(profile) = decoder
        .icc_profile()
        .and_then(|bytes| Profile::new_icc(&bytes).ok())
        .filter(|profile| profile.color_space() == ColorSpaceSignature::CmykData)
    else {
        return Ok(None);
    };
    let Some(info) = decoder.info() else {
        return Ok(None);
    };
    let (width, height) = (u32::from(info.width), u32::from(info.height));
    check_size(width, height)?;
    let orientation = decoder
        .exif()
        .and_then(|exif| Orientation::from_exif_chunk(exif))
        .unwrap_or(Orientation::NoTransforms);
    // Keep the four components as stored: YCCK stays YCCK, so convert its first three here.
    let input = input.expect("checked above");
    let options = options.jpeg_set_out_colorspace(input);
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|error| format!("cannot read image: {error}"))?;
    let mut decoder = JpegDecoder::new_with_options(&mut *reader, options);
    let mut inks = decoder
        .decode()
        .map_err(|error| format!("image decode failed: {error}"))?;
    // Adobe writes inverted inks (255 is no ink), which is what readers assume of CMYK JPEG.
    // YCCK carries cyan, magenta and yellow as YCbCr of the ink amounts themselves, as libjpeg
    // reads it, and only black inverted: invert the first three to match.
    if input == ZuneColorSpace::YCCK {
        for pixel in inks.as_chunks_mut::<4>().0 {
            let [y, cb, cr] = [pixel[0], pixel[1], pixel[2]].map(f32::from);
            let inks = [
                y + 1.402 * (cr - 128.0),
                y - 0.344_136 * (cb - 128.0) - 0.714_136 * (cr - 128.0),
                y + 1.772 * (cb - 128.0),
            ];
            for (sample, ink) in pixel.iter_mut().zip(inks) {
                *sample = 255 - ink.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    let transform = Transform::<u8, u8>::new_flags(
        &profile,
        PixelFormat::CMYK_8_REV,
        &Profile::new_srgb(),
        PixelFormat::RGB_8,
        Intent::RelativeColorimetric,
        Flags::default(),
    )
    .map_err(|error| format!("cannot convert CMYK colors: {error}"))?;
    let mut pixels = vec![0u8; width as usize * height as usize * 3];
    transform.transform_pixels(&inks, &mut pixels);
    let mut image = DynamicImage::ImageRgb8(
        image::RgbImage::from_raw(width, height, pixels).ok_or("bad JPEG pixels")?,
    );
    image.apply_orientation(orientation);
    Ok(Some((image, Color::Unspecified)))
}

/// Decodes JPEG XL as jxl-oxide renders it, oriented. HDR and CMYK are rendered to sRGB by
/// jxl-oxide itself, which tone maps; anything else keeps its own profile.
fn decode_jxl<R: BufRead + Seek>(
    reader: R,
) -> Result<(DynamicImage, Color, u8, &'static str), String> {
    let mut image = JxlImage::builder()
        .alloc_tracker(AllocTracker::with_limit(MAX_DECODE_BYTES as usize))
        .read(reader)
        .map_err(|error| format!("invalid JPEG XL input: {error}"))?;
    check_size(image.width(), image.height())?;
    let format = image.pixel_format();
    let gray = format.is_grayscale();
    let source_color_format = if format.has_black() {
        "cmyk"
    } else if gray {
        if format.has_alpha() { "graya" } else { "gray" }
    } else if format.has_alpha() {
        "rgba"
    } else {
        "rgb"
    };
    let source_bit_depth =
        u8::try_from(image.image_header().metadata.bit_depth.bits_per_sample()).unwrap_or(8);
    if image.hdr_type().is_some() || format.has_black() {
        let intent = jxl_oxide::RenderingIntent::Relative;
        image.request_color_encoding(if gray {
            EnumColourEncoding::gray_srgb(intent)
        } else {
            EnumColourEncoding::srgb(intent)
        });
    }
    let render = image
        .render_frame(0)
        .map_err(|error| format!("JPEG XL decode failed: {error}"))?;
    let mut stream = render.stream();
    let (width, height) = (stream.width(), stream.height());
    let mut samples = vec![0u16; width as usize * height as usize * stream.channels() as usize];
    stream.write_to_buffer(&mut samples);
    let decoded = match stream.channels() {
        1 => image::ImageBuffer::from_raw(width, height, samples).map(DynamicImage::ImageLuma16),
        2 => image::ImageBuffer::from_raw(width, height, samples).map(DynamicImage::ImageLumaA16),
        3 => image::ImageBuffer::from_raw(width, height, samples).map(DynamicImage::ImageRgb16),
        4 => image::ImageBuffer::from_raw(width, height, samples).map(DynamicImage::ImageRgba16),
        _ => None,
    }
    .ok_or("bad JPEG XL pixels")?;
    Ok((
        decoded,
        Color::Icc(image.rendered_icc()),
        source_bit_depth,
        source_color_format,
    ))
}

/// Converts to 8-bit sRGB using the decoder's color metadata with relative colorimetric intent
/// (matching libvips' thumbnail behavior). Profiles that do not match the decoded pixel layout
/// (e.g., CMYK profiles after RGB conversion, or invalid profiles) are ignored.
fn to_srgb(image: DynamicImage, color: &Color) -> Raster {
    let alpha = image.color().has_alpha();
    let (width, height) = (image.width(), image.height());
    let depth = image.color().bytes_per_pixel() / image.color().channel_count();
    let float = matches!(image.color(), ColorType::Rgb32F | ColorType::Rgba32F);
    let gray = matches!(
        image.color(),
        ColorType::L8 | ColorType::La8 | ColorType::L16 | ColorType::La16
    );
    let output_format = if alpha {
        PixelFormat::RGBA_8
    } else {
        PixelFormat::RGB_8
    };
    let profile = match color {
        Color::Unspecified => None,
        Color::Icc(bytes) => Profile::new_icc(bytes).ok(),
        Color::Cicp {
            primaries,
            transfer,
        } => cicp_profile(*primaries, *transfer),
    };
    // Gray profiles only describe gray pixels; RGB profiles describe anything the decoder
    // already expanded to RGB. Anything else (CMYK after conversion) is left as sRGB.
    let input_format = match &profile {
        Some(profile) if profile.color_space() == ColorSpaceSignature::RgbData => {
            Some(match (float, depth > 1, alpha) {
                (true, _, false) => PixelFormat::RGB_FLT,
                (true, _, true) => PixelFormat::RGBA_FLT,
                (false, false, false) => PixelFormat::RGB_8,
                (false, false, true) => PixelFormat::RGBA_8,
                (false, true, false) => PixelFormat::RGB_16,
                (false, true, true) => PixelFormat::RGBA_16,
            })
        }
        Some(profile) if profile.color_space() == ColorSpaceSignature::GrayData && gray => {
            Some(match (depth > 1, alpha) {
                (false, false) => PixelFormat::GRAY_8,
                (false, true) => PixelFormat::GRAYA_8,
                (true, false) => PixelFormat::GRAY_16,
                (true, true) => PixelFormat::GRAYA_16,
            })
        }
        _ => None,
    };
    let srgb = Profile::new_srgb();
    let transform = |format| {
        let profile = profile.as_ref()?;
        Transform::<u8, u8>::new_flags(
            profile,
            format,
            &srgb,
            output_format,
            Intent::RelativeColorimetric,
            Flags::COPY_ALPHA,
        )
        .ok()
    };
    let channels = if alpha { 4 } else { 3 };
    let converted = |source: &[u8], format| {
        let transform = transform(format)?;
        let mut pixels = vec![0u8; width as usize * height as usize * channels];
        transform.transform_pixels(source, &mut pixels);
        Some(pixels)
    };
    let pixels = match input_format {
        // Same layout in and out: convert without a second 100-megapixel buffer.
        Some(format) if format == output_format => {
            let mut pixels = if alpha {
                image.into_rgba8().into_raw()
            } else {
                image.into_rgb8().into_raw()
            };
            if let Some(transform) = transform(format) {
                transform.transform_in_place(&mut pixels);
            }
            pixels
        }
        other => other
            .and_then(|format| match &image {
                DynamicImage::ImageRgb32F(buffer) if format == PixelFormat::RGB_FLT => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageRgba32F(buffer) if format == PixelFormat::RGBA_FLT => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageRgb16(buffer) if format == PixelFormat::RGB_16 => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageRgba16(buffer) if format == PixelFormat::RGBA_16 => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageLuma16(buffer) if format == PixelFormat::GRAY_16 => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageLumaA16(buffer) if format == PixelFormat::GRAYA_16 => {
                    converted(bytemuck::cast_slice(buffer.as_raw()), format)
                }
                DynamicImage::ImageLuma8(buffer) if format == PixelFormat::GRAY_8 => {
                    converted(buffer.as_raw(), format)
                }
                DynamicImage::ImageLumaA8(buffer) if format == PixelFormat::GRAYA_8 => {
                    converted(buffer.as_raw(), format)
                }
                _ => None,
            })
            .unwrap_or_else(|| {
                if alpha {
                    image.into_rgba8().into_raw()
                } else {
                    image.into_rgb8().into_raw()
                }
            }),
    };
    Raster {
        width,
        height,
        alpha,
        pixels,
    }
}

#[cfg(test)]
mod tests {
    use image::{
        ExtendedColorType, ImageEncoder, RgbImage,
        codecs::{jpeg::JpegEncoder, png::PngEncoder, webp::WebPEncoder},
    };
    use lcms2::{CIExyY, CIExyYTRIPLE, ToneCurve};

    use super::*;
    use crate::image::heif::{encode_cicp_test_image, encode_cicp_test_image_8bit};

    const RED: [u8; 3] = [220, 30, 30];
    const GREEN: [u8; 3] = [30, 200, 60];
    const BLUE: [u8; 3] = [40, 60, 210];
    const WHITE: [u8; 3] = [240, 240, 240];

    /// 32×16 with a different color in each quadrant, so every orientation looks different.
    fn quadrants() -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(32, 16, |x, y| {
            image::Rgb(match (x < 16, y < 8) {
                (true, true) => RED,
                (false, true) => GREEN,
                (true, false) => BLUE,
                (false, false) => WHITE,
            })
        }))
    }

    /// A little-endian TIFF chunk holding only an Orientation tag.
    fn exif(orientation: u16) -> Vec<u8> {
        let mut chunk = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
        chunk.extend_from_slice(&orientation.to_le_bytes());
        chunk.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        chunk
    }

    fn encode(
        image: &DynamicImage,
        format: ImageFormat,
        icc: Option<Vec<u8>>,
        exif: Option<Vec<u8>>,
    ) -> Vec<u8> {
        fn write(
            mut encoder: impl ImageEncoder,
            image: &DynamicImage,
            icc: Option<Vec<u8>>,
            exif: Option<Vec<u8>>,
        ) {
            if let Some(icc) = icc {
                encoder.set_icc_profile(icc).unwrap();
            }
            if let Some(exif) = exif {
                encoder.set_exif_metadata(exif).unwrap();
            }
            let color: ExtendedColorType = image.color().into();
            encoder
                .write_image(image.as_bytes(), image.width(), image.height(), color)
                .unwrap();
        }
        let mut bytes = Vec::new();
        match format {
            ImageFormat::Jpeg => write(
                JpegEncoder::new_with_quality(&mut bytes, 100),
                image,
                icc,
                exif,
            ),
            ImageFormat::Png => write(PngEncoder::new(&mut bytes), image, icc, exif),
            ImageFormat::WebP => write(WebPEncoder::new_lossless(&mut bytes), image, icc, exif),
            _ => unreachable!(),
        }
        bytes
    }

    fn pixel(raster: &Raster, x: u32, y: u32) -> [u8; 3] {
        let at = (y * raster.width + x) as usize * raster.channels();
        raster.pixels[at..at + 3].try_into().unwrap()
    }

    fn assert_close(actual: [u8; 3], expected: [u8; 3], tolerance: u8, what: &str) {
        assert!(
            actual
                .iter()
                .zip(expected)
                .all(|(a, e)| a.abs_diff(e) <= tolerance),
            "{what}: {actual:?} is not {expected:?}"
        );
    }

    #[test]
    fn applies_every_exif_orientation() {
        let source = quadrants();
        for format in [ImageFormat::Jpeg, ImageFormat::Png, ImageFormat::WebP] {
            for value in 1..=8u8 {
                let orientation = Orientation::from_exif(value).unwrap();
                let mut expected = source.clone();
                expected.apply_orientation(orientation);
                let expected = expected.into_rgb8();
                let raster =
                    decode(&encode(&source, format, None, Some(exif(value.into())))).unwrap();
                assert_eq!(
                    (raster.width, raster.height),
                    expected.dimensions(),
                    "{format:?} orientation {value}"
                );
                // The middle of each quadrant, away from JPEG's blurred edges.
                let (w, h) = expected.dimensions();
                for (x, y) in [(w / 4, h / 4), (w * 3 / 4, h / 4), (w / 4, h * 3 / 4)] {
                    assert_close(
                        pixel(&raster, x, y),
                        expected.get_pixel(x, y).0,
                        6,
                        &format!("{format:?} orientation {value} at {x},{y}"),
                    );
                }
            }
        }
    }

    fn display_p3() -> Profile {
        let srgb =
            ToneCurve::new_parametric(4, &[2.4, 1.0 / 1.055, 0.055 / 1.055, 1.0 / 12.92, 0.04045])
                .unwrap();
        let xy = |x, y| CIExyY { x, y, Y: 1.0 };
        Profile::new_rgb(
            &xy(0.3127, 0.3290),
            &CIExyYTRIPLE {
                Red: xy(0.680, 0.320),
                Green: xy(0.265, 0.690),
                Blue: xy(0.150, 0.060),
            },
            &[&srgb, &srgb, &srgb],
        )
        .unwrap()
    }

    /// Converts a Display P3 color to sRGB using Little CMS.
    fn p3_in_srgb(color: [u8; 3]) -> [u8; 3] {
        let transform = Transform::<[u8; 3], [u8; 3]>::new(
            &display_p3(),
            PixelFormat::RGB_8,
            &Profile::new_srgb(),
            PixelFormat::RGB_8,
            Intent::RelativeColorimetric,
        )
        .unwrap();
        let mut out = [[0u8; 3]];
        transform.transform_pixels(&[color], &mut out);
        out[0]
    }

    const P3_COLOR: [u8; 3] = [200, 100, 50];

    fn flat(color: [u8; 3]) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_pixel(16, 16, image::Rgb(color)))
    }

    #[test]
    fn converts_through_an_embedded_icc_profile() {
        let expected = p3_in_srgb(P3_COLOR);
        assert!(
            expected[0] > P3_COLOR[0],
            "P3 orange is more saturated in sRGB"
        );
        let icc = display_p3().icc().unwrap();
        for (format, tolerance) in [(ImageFormat::Png, 1), (ImageFormat::Jpeg, 4)] {
            let raster = decode(&encode(&flat(P3_COLOR), format, Some(icc.clone()), None)).unwrap();
            assert_close(
                pixel(&raster, 8, 8),
                expected,
                tolerance,
                &format!("{format:?}"),
            );
        }
        // 16 bits per sample go through the same profile.
        let wide = DynamicImage::ImageRgb16(image::ImageBuffer::from_pixel(
            16,
            16,
            image::Rgb(P3_COLOR.map(|c| u16::from(c) * 257)),
        ));
        let raster = decode(&encode(&wide, ImageFormat::Png, Some(icc), None)).unwrap();
        assert_close(pixel(&raster, 8, 8), expected, 1, "16-bit PNG");
    }

    #[test]
    fn converts_16_bit_gray_through_a_gray_profile() {
        let linear = ToneCurve::new_parametric(1, &[1.0]).unwrap();
        let profile = Profile::new_gray(
            &CIExyY {
                x: 0.3127,
                y: 0.3290,
                Y: 1.0,
            },
            &linear,
        )
        .unwrap();
        let gray = DynamicImage::ImageLuma16(image::ImageBuffer::from_pixel(
            16,
            16,
            image::Luma([32_768u16]),
        ));
        let raster = decode(&encode(
            &gray,
            ImageFormat::Png,
            Some(profile.icc().unwrap()),
            None,
        ))
        .unwrap();
        // Half of linear light is 188 in sRGB, not 128.
        assert_close(pixel(&raster, 8, 8), [188; 3], 2, "linear gray");
    }

    #[test]
    fn converts_heif_colors_described_by_code_points() {
        let expected = p3_in_srgb(P3_COLOR);
        let pixels: Vec<u8> = (0..16 * 16).flat_map(|_| P3_COLOR).collect();
        // Display P3 primaries (12) with the sRGB transfer (13).
        let raster = decode(&encode_cicp_test_image_8bit(16, 16, &pixels, 12, 13)).unwrap();
        assert_close(pixel(&raster, 8, 8), expected, 4, "8-bit");
        let samples: Vec<u16> = (0..16 * 16)
            .flat_map(|_| P3_COLOR.map(|c| (f32::from(c) / 255.0 * 1023.0).round() as u16))
            .collect();
        let raster = decode(&encode_cicp_test_image(16, 16, &samples, 12, 13)).unwrap();
        assert_close(pixel(&raster, 8, 8), expected, 4, "10-bit");
    }

    fn gray_10bit(signal: f32) -> Vec<u16> {
        vec![(signal * 1023.0).round() as u16; 16 * 16 * 3]
    }

    #[test]
    fn tone_maps_hdr_heif_to_sdr() {
        // BT.2020 primaries (9). Reference white lands just under SDR white.
        let pq_white = decode(&encode_cicp_test_image(16, 16, &gray_10bit(0.5807), 9, 16)).unwrap();
        assert_close(pixel(&pq_white, 8, 8), [247; 3], 4, "PQ reference white");
        let hlg_white = decode(&encode_cicp_test_image(16, 16, &gray_10bit(0.75), 9, 18)).unwrap();
        assert_close(pixel(&hlg_white, 8, 8), [247; 3], 4, "HLG reference white");
        // A 1,000-nit highlight stays white instead of wrapping or clipping early.
        let highlight =
            decode(&encode_cicp_test_image(16, 16, &gray_10bit(0.7518), 9, 16)).unwrap();
        assert!(pixel(&highlight, 8, 8).iter().all(|&c| c >= 252));
        // 10 nits stays a dark gray, as SDR would show it.
        let shadow = decode(&encode_cicp_test_image(16, 16, &gray_10bit(0.3), 9, 16)).unwrap();
        assert_close(pixel(&shadow, 8, 8), [63; 3], 4, "PQ shadow");
    }

    fn jxl(
        samples: &[u8],
        size: usize,
        colorspace: ZuneColorSpace,
        depth: zune_core::bit_depth::BitDepth,
        transfer: zune_core::colorspace::ColorCharacteristics,
        primaries: Option<[(f64, f64); 3]>,
    ) -> Vec<u8> {
        use zune_core::colorspace::{ColorPrimaries, SingleColorPrimary};
        let options = zune_core::options::EncoderOptions::new(size, size, colorspace, depth);
        let mut encoder = zune_jpegxl::JxlSimpleEncoder::new(samples, options);
        encoder.set_color_characteristics(transfer);
        if let Some([red, green, blue]) = primaries {
            let primary = |(x, y)| SingleColorPrimary { x, y, z: 0.0 };
            encoder.set_color_primaries(ColorPrimaries {
                red: primary(red),
                green: primary(green),
                blue: primary(blue),
                white_point: primary((0.3127, 0.3290)),
            });
        }
        let mut bytes = Vec::new();
        encoder.encode(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn decodes_jpeg_xl_layouts_and_colors() {
        use zune_core::{bit_depth::BitDepth, colorspace::ColorCharacteristics as Trc};
        let source = quadrants().resize_exact(16, 16, image::imageops::FilterType::Nearest);
        let raster = decode(&jxl(
            source.as_bytes(),
            16,
            ZuneColorSpace::RGB,
            BitDepth::Eight,
            Trc::sRGB,
            None,
        ))
        .unwrap();
        assert_eq!(raster.pixels, source.as_bytes(), "lossless sRGB");

        let rgba: Vec<u8> = (0..16 * 16).flat_map(|_| [10, 20, 30, 40]).collect();
        let raster = decode(&jxl(
            &rgba,
            16,
            ZuneColorSpace::RGBA,
            BitDepth::Eight,
            Trc::sRGB,
            None,
        ))
        .unwrap();
        assert!(raster.alpha);
        assert_eq!(&raster.pixels[..4], &[10, 20, 30, 40]);

        let gray: Vec<u8> = (0..16 * 16).flat_map(|_| 32_768u16.to_ne_bytes()).collect();
        let raster = decode(&jxl(
            &gray,
            16,
            ZuneColorSpace::Luma,
            BitDepth::Sixteen,
            Trc::sRGB,
            None,
        ))
        .unwrap();
        assert_close(pixel(&raster, 8, 8), [128; 3], 1, "16-bit gray");

        let p3: Vec<u8> = (0..16 * 16).flat_map(|_| P3_COLOR).collect();
        let raster = decode(&jxl(
            &p3,
            16,
            ZuneColorSpace::RGB,
            BitDepth::Eight,
            Trc::sRGB,
            Some([(0.680, 0.320), (0.265, 0.690), (0.150, 0.060)]),
        ))
        .unwrap();
        assert_close(pixel(&raster, 8, 8), p3_in_srgb(P3_COLOR), 2, "Display P3");
    }

    #[test]
    fn tone_maps_hdr_jpeg_xl_to_sdr() {
        use zune_core::{bit_depth::BitDepth, colorspace::ColorCharacteristics as Trc};
        let bt2020 = Some([(0.708, 0.292), (0.170, 0.797), (0.131, 0.046)]);
        let level = |signal: f32| {
            let samples: Vec<u8> = (0..16 * 16 * 3)
                .flat_map(|_| ((signal * 65_535.0) as u16).to_ne_bytes())
                .collect();
            let raster = decode(&jxl(
                &samples,
                16,
                ZuneColorSpace::RGB,
                BitDepth::Sixteen,
                Trc::PQ,
                bt2020,
            ))
            .unwrap();
            pixel(&raster, 8, 8)
        };
        let (shadow, white, highlight) = (level(0.3), level(0.5807), level(0.7518));
        // Neutral stays neutral, and the levels keep their order within SDR, instead of PQ
        // signal read as sRGB (shadow 77, white 148).
        for color in [shadow, white, highlight] {
            assert!(color[0].abs_diff(color[1]) <= 2 && color[1].abs_diff(color[2]) <= 2);
        }
        assert!(white[0] >= 200, "reference white {white:?}");
        assert!(highlight[0] >= white[0], "highlight {highlight:?}");
        assert!(shadow[0] < white[0] / 2, "shadow {shadow:?}");
    }

    /// A CMYK profile whose colored inks only darken (each by L* 40) and whose black reaches
    /// L* 10, so that converting through it differs visibly from converting the inks
    /// arithmetically, which would make cyan cyan and black pure black.
    fn cmyk_profile() -> Vec<u8> {
        use lcms2_sys as ffi;
        let encode = |lightness: f64| [(lightness / 100.0 * 65_535.0) as u16, 32_896, 32_896];
        // Grid of two points per ink, cyan varying slowest.
        let mut table = Vec::new();
        for corner in 0..16u8 {
            let inks = [
                corner >> 3 & 1,
                corner >> 2 & 1,
                corner >> 1 & 1,
                corner & 1,
            ];
            let lightness =
                100.0 - 40.0 * f64::from(inks[0] + inks[1] + inks[2]) - 90.0 * f64::from(inks[3]);
            table.extend(encode(lightness.max(5.0)));
        }
        unsafe {
            let profile = ffi::cmsCreateProfilePlaceholder(std::ptr::null_mut());
            ffi::cmsSetProfileVersion(profile, 2.1);
            ffi::cmsSetDeviceClass(profile, ffi::ProfileClassSignature::OutputClass);
            ffi::cmsSetColorSpace(profile, ffi::ColorSpaceSignature::CmykData);
            ffi::cmsSetPCS(profile, ffi::ColorSpaceSignature::LabData);
            let pipeline = ffi::cmsPipelineAlloc(std::ptr::null_mut(), 4, 3);
            let clut = ffi::cmsStageAllocCLut16bit(std::ptr::null_mut(), 2, 4, 3, table.as_ptr());
            ffi::cmsPipelineInsertStage(pipeline, ffi::StageLoc::AT_END, clut);
            ffi::cmsWriteTag(profile, ffi::TagSignature::AToB0Tag, pipeline.cast());
            ffi::cmsPipelineFree(pipeline);
            let mut size = 0;
            ffi::cmsSaveProfileToMem(profile, std::ptr::null_mut(), &mut size);
            let mut bytes = vec![0u8; size as usize];
            ffi::cmsSaveProfileToMem(profile, bytes.as_mut_ptr().cast(), &mut size);
            ffi::cmsCloseProfile(profile);
            bytes
        }
    }

    #[test]
    fn converts_cmyk_jpeg_through_its_profile() {
        // Left half full cyan, right half full black.
        let inks: Vec<u8> = (0..16 * 16)
            .flat_map(|i| {
                if i % 16 < 8 {
                    [255, 0, 0, 0]
                } else {
                    [0, 0, 0, 255]
                }
            })
            .collect();
        let icc = cmyk_profile();
        for color in [
            jpeg_encoder::ColorType::Cmyk,
            jpeg_encoder::ColorType::CmykAsYcck,
        ] {
            let mut bytes = Vec::new();
            let mut encoder = jpeg_encoder::Encoder::new(&mut bytes, 100);
            encoder.add_icc_profile(&icc).unwrap();
            encoder.encode(&inks, 16, 16, color).unwrap();
            let raster = decode(&bytes).unwrap();
            // L* 60 and L* 10 gray, where arithmetic gives cyan and black.
            assert_close(
                pixel(&raster, 2, 8),
                [146; 3],
                4,
                &format!("{color:?} cyan"),
            );
            assert_close(
                pixel(&raster, 13, 8),
                [27; 3],
                6,
                &format!("{color:?} black"),
            );
        }
        // Without an ICC profile, fall back to arithmetic CMYK-to-RGB conversion.
        let mut bytes = Vec::new();
        jpeg_encoder::Encoder::new(&mut bytes, 100)
            .encode(&inks, 16, 16, jpeg_encoder::ColorType::Cmyk)
            .unwrap();
        let raster = decode(&bytes).unwrap();
        assert_close(pixel(&raster, 2, 8), [0, 255, 255], 2, "unprofiled cyan");
        assert_close(pixel(&raster, 13, 8), [0; 3], 2, "unprofiled black");
    }
}
