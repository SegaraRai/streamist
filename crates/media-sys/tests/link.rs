use std::ffi::CStr;
use streamist_media_sys::*;

#[test]
fn links_pinned_libraries() {
    let version = unsafe { CStr::from_ptr(opus_get_version_string()) };
    assert_eq!(version.to_str().unwrap(), "libopus 1.6.1");
    let mut error = std::ptr::null();
    let io = unsafe { soxr_io_spec(SOXR_FLOAT32_I, SOXR_FLOAT32_I) };
    let quality = unsafe { soxr_quality_spec(SOXR_HQ, 0) };
    let soxr = unsafe {
        soxr_create(
            44_100.0,
            48_000.0,
            2,
            &mut error,
            &io,
            &quality,
            std::ptr::null(),
        )
    };
    assert!(error.is_null() && !soxr.is_null());
    unsafe { soxr_delete(soxr) };
}

#[test]
fn links_wavpack() {
    let version = unsafe { CStr::from_ptr(WavpackGetLibraryVersionString()) };
    assert_eq!(version.to_str().unwrap(), "5.9.0");
}

#[test]
fn links_heif_with_aom_and_de265() {
    use streamist_media_sys::heif::*;
    let version = unsafe { CStr::from_ptr(heif_get_version()) };
    assert_eq!(version.to_str().unwrap(), "1.23.1");
    unsafe { heif_init(std::ptr::null_mut()) };
    let ctx = unsafe { heif_context_alloc() };
    let mut encoder = std::ptr::null_mut();
    let error =
        unsafe { heif_context_get_encoder_for_format(ctx, heif_compression_AV1, &mut encoder) };
    assert_eq!(error.code, 0, "AV1 encoder missing");
    unsafe {
        heif_encoder_release(encoder);
        heif_context_free(ctx);
    }
}
