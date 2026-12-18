//! libheif: HEIF/HEIC/AVIF decoding (libde265, libaom) and AVIF encoding (libaom).

use std::{
    ffi::{CStr, c_void},
    sync::Once,
};

use image::DynamicImage;
use streamist_media_sys::heif as sys;

use super::{
    MAX_DIMENSION, Raster,
    color::{Color, TRANSFER_HLG, TRANSFER_LINEAR, TRANSFER_PQ, tone_map},
    decode::check_size,
};

/// libheif refuses to encode larger images, as libvips did.
const MAX_ENCODE_DIMENSION: u32 = 16_384;

/// Confirm the statically linked AV1 encoder is usable.
pub fn verify() -> Result<(), String> {
    init();
    let context = Context(unsafe { sys::heif_context_alloc() });
    let mut encoder = std::ptr::null_mut();
    check(
        unsafe {
            sys::heif_context_get_encoder_for_format(
                context.0,
                sys::heif_compression_AV1,
                &mut encoder,
            )
        },
        "AV1 encoder unavailable",
    )?;
    unsafe { sys::heif_encoder_release(encoder) };
    Ok(())
}

fn init() {
    static INIT: Once = Once::new();
    INIT.call_once(|| unsafe {
        sys::heif_init(std::ptr::null_mut());
    });
}

fn check(error: sys::heif_error, what: &str) -> Result<(), String> {
    if error.code == 0 {
        return Ok(());
    }
    let message = if error.message.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(error.message) }
            .to_string_lossy()
            .into_owned()
    };
    Err(format!("{what}: {message}"))
}

struct Context(*mut sys::heif_context);

impl Drop for Context {
    fn drop(&mut self) {
        unsafe { sys::heif_context_free(self.0) };
    }
}

struct Handle(*mut sys::heif_image_handle);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { sys::heif_image_handle_release(self.0) };
    }
}

struct Image(*mut sys::heif_image);

impl Drop for Image {
    fn drop(&mut self) {
        unsafe { sys::heif_image_release(self.0) };
    }
}

pub(super) fn decode(bytes: &[u8]) -> Result<(DynamicImage, Color, u8), String> {
    init();
    let context = Context(unsafe { sys::heif_context_alloc() });
    unsafe { sys::heif_context_set_maximum_image_size_limit(context.0, MAX_DIMENSION as i32) };
    check(
        unsafe {
            sys::heif_context_read_from_memory_without_copy(
                context.0,
                bytes.as_ptr().cast(),
                bytes.len(),
                std::ptr::null(),
            )
        },
        "invalid HEIF input",
    )?;
    let mut handle = std::ptr::null_mut();
    check(
        unsafe { sys::heif_context_get_primary_image_handle(context.0, &mut handle) },
        "HEIF input has no primary image",
    )?;
    let handle = Handle(handle);
    let (width, height) = unsafe {
        (
            sys::heif_image_handle_get_width(handle.0),
            sys::heif_image_handle_get_height(handle.0),
        )
    };
    check_size(width.max(0) as u32, height.max(0) as u32)?;
    let alpha = unsafe { sys::heif_image_handle_has_alpha_channel(handle.0) } != 0;
    let icc = unsafe {
        let kind = sys::heif_image_handle_get_color_profile_type(handle.0);
        if kind == sys::heif_color_profile_type_prof || kind == sys::heif_color_profile_type_rICC {
            let size = sys::heif_image_handle_get_raw_color_profile_size(handle.0);
            let mut profile = vec![0u8; size];
            let error =
                sys::heif_image_handle_get_raw_color_profile(handle.0, profile.as_mut_ptr().cast());
            (error.code == 0 && size > 0).then_some(profile)
        } else {
            None
        }
    };
    // Decode more than 8 bits as they are: HDR needs them, and so does a wide gamut.
    let luma_bits = unsafe { sys::heif_image_handle_get_luma_bits_per_pixel(handle.0) };
    let source_bit_depth = u8::try_from(luma_bits.clamp(8, 16)).unwrap_or(8);
    let wide = luma_bits > 8;
    let chroma = match (alpha, wide) {
        (false, false) => sys::heif_chroma_interleaved_RGB,
        (true, false) => sys::heif_chroma_interleaved_RGBA,
        (false, true) => sys::heif_chroma_interleaved_RRGGBB_LE,
        (true, true) => sys::heif_chroma_interleaved_RRGGBBAA_LE,
    };
    let mut decoded = std::ptr::null_mut();
    check(
        unsafe {
            sys::heif_decode_image(
                handle.0,
                &mut decoded,
                sys::heif_colorspace_RGB,
                chroma,
                std::ptr::null(),
            )
        },
        "HEIF decode failed",
    )?;
    let decoded = Image(decoded);
    // The code points of the `colr` box; libheif does not keep them on the decoded RGB image.
    // An ICC profile, when there is one, takes precedence as it does in libheif.
    let cicp = unsafe {
        let mut nclx = std::ptr::null_mut();
        let error = sys::heif_image_handle_get_nclx_color_profile(handle.0, &mut nclx);
        (error.code == 0 && !nclx.is_null()).then(|| {
            let code = |value: std::ffi::c_int| u16::try_from(value).unwrap_or(2);
            let cicp = (
                code((*nclx).color_primaries),
                code((*nclx).transfer_characteristics),
            );
            sys::heif_nclx_color_profile_free(nclx);
            cicp
        })
    };
    let mut stride = 0;
    let plane = unsafe {
        sys::heif_image_get_plane_readonly(decoded.0, sys::heif_channel_interleaved, &mut stride)
    };
    if plane.is_null() {
        return Err("HEIF decode produced no pixels".into());
    }
    let channels = if alpha { 4 } else { 3 };
    let bytes_per_sample = if wide { 2 } else { 1 };
    let (width, height) = (width as u32, height as u32);
    let row = width as usize * channels * bytes_per_sample;
    let mut bytes = Vec::with_capacity(row * height as usize);
    for y in 0..height as usize {
        let line = unsafe { std::slice::from_raw_parts(plane.add(y * stride as usize), row) };
        bytes.extend_from_slice(line);
    }
    if !wide {
        let image = if alpha {
            DynamicImage::ImageRgba8(
                image::RgbaImage::from_raw(width, height, bytes).ok_or("bad HEIF pixels")?,
            )
        } else {
            DynamicImage::ImageRgb8(
                image::RgbImage::from_raw(width, height, bytes).ok_or("bad HEIF pixels")?,
            )
        };
        let color = match (icc, cicp) {
            (Some(icc), _) => Color::Icc(icc),
            (None, Some((primaries, transfer))) => Color::Cicp {
                primaries,
                transfer,
            },
            (None, None) => Color::Unspecified,
        };
        return Ok((image, color, source_bit_depth));
    }
    let bits = unsafe {
        sys::heif_image_get_bits_per_pixel_range(decoded.0, sys::heif_channel_interleaved)
    }
    .clamp(9, 16);
    let max = f32::from(u16::MAX >> (16 - bits));
    let mut samples: Vec<f32> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| f32::from(u16::from_le_bytes(*pair)) / max)
        .collect();
    let color = match (icc, cicp) {
        (Some(icc), _) => Color::Icc(icc),
        (None, Some((primaries, transfer @ (TRANSFER_PQ | TRANSFER_HLG)))) => {
            tone_map(&mut samples, channels, transfer);
            Color::Cicp {
                primaries,
                transfer: TRANSFER_LINEAR,
            }
        }
        (None, Some((primaries, transfer))) => Color::Cicp {
            primaries,
            transfer,
        },
        (None, None) => Color::Unspecified,
    };
    let image = if alpha {
        DynamicImage::ImageRgba32F(
            image::Rgba32FImage::from_raw(width, height, samples).ok_or("bad HEIF pixels")?,
        )
    } else {
        DynamicImage::ImageRgb32F(
            image::Rgb32FImage::from_raw(width, height, samples).ok_or("bad HEIF pixels")?,
        )
    };
    Ok((image, color, source_bit_depth))
}

unsafe extern "C" fn collect_output(
    _context: *mut sys::heif_context,
    data: *const c_void,
    size: usize,
    userdata: *mut c_void,
) -> sys::heif_error {
    let output = unsafe { &mut *userdata.cast::<Vec<u8>>() };
    output.extend_from_slice(unsafe { std::slice::from_raw_parts(data.cast::<u8>(), size) });
    sys::heif_error {
        code: 0,
        subcode: 0,
        message: c"Success".as_ptr(),
    }
}

pub(super) fn encode_avif(raster: &Raster, quality: u8) -> Result<Vec<u8>, String> {
    let chroma = if raster.alpha {
        sys::heif_chroma_interleaved_RGBA
    } else {
        sys::heif_chroma_interleaved_RGB
    };
    let row = raster.width as usize * raster.channels();
    encode(
        raster.width,
        raster.height,
        chroma,
        8,
        &raster.pixels,
        row,
        None,
        quality,
    )
}

/// Encodes interleaved RGB(A) rows of `row` bytes, tagged with H.273 colour primaries and
/// transfer characteristics when given.
#[allow(clippy::too_many_arguments)]
fn encode(
    width: u32,
    height: u32,
    chroma: std::ffi::c_int,
    bit_depth: std::ffi::c_int,
    pixels: &[u8],
    row: usize,
    cicp: Option<(u16, u16)>,
    quality: u8,
) -> Result<Vec<u8>, String> {
    if width > MAX_ENCODE_DIMENSION || height > MAX_ENCODE_DIMENSION {
        return Err("image too large to encode".into());
    }
    init();
    let context = Context(unsafe { sys::heif_context_alloc() });
    let mut encoder = std::ptr::null_mut();
    check(
        unsafe {
            sys::heif_context_get_encoder_for_format(
                context.0,
                sys::heif_compression_AV1,
                &mut encoder,
            )
        },
        "AV1 encoder unavailable",
    )?;
    struct Encoder(*mut sys::heif_encoder);
    impl Drop for Encoder {
        fn drop(&mut self) {
            unsafe { sys::heif_encoder_release(self.0) };
        }
    }
    let encoder = Encoder(encoder);
    let quality = i32::from(quality.clamp(1, 100));
    unsafe {
        check(
            sys::heif_encoder_set_lossy_quality(encoder.0, quality),
            "cannot set quality",
        )?;
        check(
            sys::heif_encoder_set_lossless(encoder.0, 0),
            "cannot disable lossless",
        )?;
        // libvips effort 3 maps to libaom speed 9 - 3.
        check(
            sys::heif_encoder_set_parameter_integer(encoder.0, c"speed".as_ptr(), 6),
            "cannot set speed",
        )?;
        let chroma = if quality >= 90 { c"444" } else { c"420" };
        check(
            sys::heif_encoder_set_parameter_string(encoder.0, c"chroma".as_ptr(), chroma.as_ptr()),
            "cannot set chroma",
        )?;
        check(
            sys::heif_encoder_set_parameter_integer(encoder.0, c"threads".as_ptr(), 1),
            "cannot set threads",
        )?;
        check(
            sys::heif_encoder_set_parameter_boolean(encoder.0, c"auto-tiles".as_ptr(), 1),
            "cannot set auto-tiles",
        )?;
        check(
            sys::heif_encoder_set_parameter_boolean(encoder.0, c"enable-intrabc".as_ptr(), 0),
            "cannot set intrabc",
        )?;
    }
    let mut image = std::ptr::null_mut();
    check(
        unsafe {
            sys::heif_image_create(
                width as i32,
                height as i32,
                sys::heif_colorspace_RGB,
                chroma,
                &mut image,
            )
        },
        "cannot create HEIF image",
    )?;
    let image = Image(image);
    check(
        unsafe {
            sys::heif_image_add_plane(
                image.0,
                sys::heif_channel_interleaved,
                width as i32,
                height as i32,
                bit_depth,
            )
        },
        "cannot add HEIF plane",
    )?;
    let mut stride = 0;
    let plane =
        unsafe { sys::heif_image_get_plane(image.0, sys::heif_channel_interleaved, &mut stride) };
    if plane.is_null() {
        return Err("cannot write HEIF plane".into());
    }
    for (y, line) in pixels.chunks_exact(row).enumerate() {
        unsafe {
            std::ptr::copy_nonoverlapping(line.as_ptr(), plane.add(y * stride as usize), row)
        };
    }
    if let Some((primaries, transfer)) = cicp {
        unsafe {
            let nclx = sys::heif_nclx_color_profile_alloc();
            if nclx.is_null() {
                return Err("cannot describe HEIF colors".into());
            }
            (*nclx).color_primaries = primaries.into();
            (*nclx).transfer_characteristics = transfer.into();
            let error = sys::heif_image_set_nclx_color_profile(image.0, nclx);
            sys::heif_nclx_color_profile_free(nclx);
            check(error, "cannot describe HEIF colors")?;
        }
    }
    let options = unsafe { sys::heif_encoding_options_alloc() };
    let result = check(
        unsafe {
            sys::heif_context_encode_image(
                context.0,
                image.0,
                encoder.0,
                options,
                std::ptr::null_mut(),
            )
        },
        "AVIF encode failed",
    );
    unsafe { sys::heif_encoding_options_free(options) };
    result?;
    let mut output = Vec::new();
    let mut writer = sys::heif_writer {
        writer_api_version: 1,
        write: Some(collect_output),
    };
    check(
        unsafe { sys::heif_context_write(context.0, &mut writer, (&raw mut output).cast()) },
        "cannot write AVIF",
    )?;
    Ok(output)
}

/// An AVIF of 10-bit RGB samples tagged with H.273 code points, for tests.
#[cfg(test)]
pub(super) fn encode_cicp_test_image(
    width: u32,
    height: u32,
    samples: &[u16],
    primaries: u16,
    transfer: u16,
) -> Vec<u8> {
    let bytes: Vec<u8> = samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    encode(
        width,
        height,
        sys::heif_chroma_interleaved_RRGGBB_LE,
        10,
        &bytes,
        width as usize * 6,
        Some((primaries, transfer)),
        100,
    )
    .unwrap()
}

/// An AVIF of 8-bit RGB pixels tagged with H.273 code points, for tests.
#[cfg(test)]
pub(super) fn encode_cicp_test_image_8bit(
    width: u32,
    height: u32,
    pixels: &[u8],
    primaries: u16,
    transfer: u16,
) -> Vec<u8> {
    encode(
        width,
        height,
        sys::heif_chroma_interleaved_RGB,
        8,
        pixels,
        width as usize * 3,
        Some((primaries, transfer)),
        100,
    )
    .unwrap()
}
