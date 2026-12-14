use std::ffi::{CStr, c_char};

use streamist_media_sys::*;

// Version functions the crate does not otherwise need; declared here so the test can check that
// each library reports the release in VENDOR.md, even when built from a shallow submodule.
unsafe extern "C" {
    fn aom_codec_version_str() -> *const c_char;
    fn de265_get_version() -> *const c_char;
    fn soxr_version() -> *const c_char;
}

fn version(string: *const c_char) -> &'static str {
    unsafe { CStr::from_ptr(string) }.to_str().unwrap()
}

#[test]
fn reports_vendored_releases() {
    assert_eq!(
        version(unsafe { opus_get_version_string() }),
        "libopus 1.6.1"
    );
    assert_eq!(version(unsafe { soxr_version() }), "libsoxr-0.1.3");
    assert_eq!(
        version(unsafe { WavpackGetLibraryVersionString() }),
        "5.9.0"
    );
    assert_eq!(version(unsafe { aom_codec_version_str() }), "v3.15.3");
    assert_eq!(version(unsafe { de265_get_version() }), "1.1.3");
    assert_eq!(version(unsafe { heif::heif_get_version() }), "1.23.7");
}

#[test]
fn links_pinned_libraries() {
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
fn links_heif_with_aom_and_de265() {
    use streamist_media_sys::heif::*;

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
