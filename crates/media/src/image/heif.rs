//! libheif: HEIF/HEIC/AVIF decoding (libde265, libaom) and AVIF encoding (libaom).

use std::{
    ffi::{CStr, c_void},
    sync::Once,
};

use image::DynamicImage;
use streamist_media_sys::heif as sys;

use super::{MAX_DIMENSION, Raster, decode::check_size};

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

pub(super) fn decode(bytes: &[u8]) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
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
    let profile = unsafe {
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
    let chroma = if alpha {
        sys::heif_chroma_interleaved_RGBA
    } else {
        sys::heif_chroma_interleaved_RGB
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
    let mut stride = 0;
    let plane = unsafe {
        sys::heif_image_get_plane_readonly(decoded.0, sys::heif_channel_interleaved, &mut stride)
    };
    if plane.is_null() {
        return Err("HEIF decode produced no pixels".into());
    }
    let channels = if alpha { 4 } else { 3 };
    let (width, height) = (width as usize, height as usize);
    let row = width * channels;
    let mut pixels = Vec::with_capacity(row * height);
    for y in 0..height {
        let line = unsafe { std::slice::from_raw_parts(plane.add(y * stride as usize), row) };
        pixels.extend_from_slice(line);
    }
    let image = if alpha {
        DynamicImage::ImageRgba8(
            image::RgbaImage::from_raw(width as u32, height as u32, pixels)
                .ok_or("bad HEIF pixels")?,
        )
    } else {
        DynamicImage::ImageRgb8(
            image::RgbImage::from_raw(width as u32, height as u32, pixels)
                .ok_or("bad HEIF pixels")?,
        )
    };
    Ok((image, profile))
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
    if raster.width > MAX_ENCODE_DIMENSION || raster.height > MAX_ENCODE_DIMENSION {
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
    let chroma = if raster.alpha {
        sys::heif_chroma_interleaved_RGBA
    } else {
        sys::heif_chroma_interleaved_RGB
    };
    let mut image = std::ptr::null_mut();
    check(
        unsafe {
            sys::heif_image_create(
                raster.width as i32,
                raster.height as i32,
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
                raster.width as i32,
                raster.height as i32,
                8,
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
    let row = raster.width as usize * raster.channels();
    for (y, line) in raster.pixels.chunks_exact(row).enumerate() {
        unsafe {
            std::ptr::copy_nonoverlapping(line.as_ptr(), plane.add(y * stride as usize), row)
        };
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
