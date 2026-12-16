//! Raw bindings for the parts of libopus and libsoxr the transcoder uses.
#![allow(non_camel_case_types)]

use std::ffi::{c_char, c_double, c_int, c_uint, c_ulong, c_void};

pub type opus_int32 = i32;

#[repr(C)]
pub struct OpusEncoder {
    _private: [u8; 0],
}

#[repr(C)]
pub struct OpusMSDecoder {
    _private: [u8; 0],
}

pub const OPUS_OK: c_int = 0;
pub const OPUS_APPLICATION_AUDIO: c_int = 2049;
pub const OPUS_SET_BITRATE_REQUEST: c_int = 4002;
pub const OPUS_SET_VBR_REQUEST: c_int = 4006;
pub const OPUS_SET_COMPLEXITY_REQUEST: c_int = 4010;
pub const OPUS_SET_VBR_CONSTRAINT_REQUEST: c_int = 4020;
pub const OPUS_GET_LOOKAHEAD_REQUEST: c_int = 4027;
pub const OPUS_SET_GAIN_REQUEST: c_int = 4034;
pub const OPUS_SET_EXPERT_FRAME_DURATION_REQUEST: c_int = 4040;
pub const OPUS_FRAMESIZE_20_MS: c_int = 5004;

unsafe extern "C" {
    pub fn opus_get_version_string() -> *const c_char;
    pub fn opus_encoder_create(
        fs: opus_int32,
        channels: c_int,
        application: c_int,
        error: *mut c_int,
    ) -> *mut OpusEncoder;
    pub fn opus_encoder_ctl(st: *mut OpusEncoder, request: c_int, ...) -> c_int;
    pub fn opus_encode_float(
        st: *mut OpusEncoder,
        pcm: *const f32,
        frame_size: c_int,
        data: *mut u8,
        max_data_bytes: opus_int32,
    ) -> opus_int32;
    pub fn opus_encoder_destroy(st: *mut OpusEncoder);
    pub fn opus_multistream_decoder_create(
        fs: opus_int32,
        channels: c_int,
        streams: c_int,
        coupled_streams: c_int,
        mapping: *const u8,
        error: *mut c_int,
    ) -> *mut OpusMSDecoder;
    pub fn opus_multistream_decoder_ctl(st: *mut OpusMSDecoder, request: c_int, ...) -> c_int;
    pub fn opus_multistream_decode_float(
        st: *mut OpusMSDecoder,
        data: *const u8,
        len: opus_int32,
        pcm: *mut f32,
        frame_size: c_int,
        decode_fec: c_int,
    ) -> c_int;
    pub fn opus_multistream_decoder_destroy(st: *mut OpusMSDecoder);
}

pub type soxr_t = *mut c_void;
pub type soxr_error_t = *const c_char;
pub type soxr_datatype_t = c_int;
pub const SOXR_FLOAT32_I: soxr_datatype_t = 0;
pub const SOXR_HQ: c_ulong = 4;

#[repr(C)]
pub struct soxr_io_spec_t {
    pub itype: soxr_datatype_t,
    pub otype: soxr_datatype_t,
    pub scale: c_double,
    pub e: *mut c_void,
    pub flags: c_ulong,
}

#[repr(C)]
pub struct soxr_quality_spec_t {
    pub precision: c_double,
    pub phase_response: c_double,
    pub passband_end: c_double,
    pub stopband_begin: c_double,
    pub e: *mut c_void,
    pub flags: c_ulong,
}

unsafe extern "C" {
    pub fn soxr_create(
        input_rate: c_double,
        output_rate: c_double,
        num_channels: c_uint,
        error: *mut soxr_error_t,
        io_spec: *const soxr_io_spec_t,
        quality_spec: *const soxr_quality_spec_t,
        runtime_spec: *const c_void,
    ) -> soxr_t;
    pub fn soxr_process(
        resampler: soxr_t,
        input: *const c_void,
        ilen: usize,
        idone: *mut usize,
        output: *mut c_void,
        olen: usize,
        odone: *mut usize,
    ) -> soxr_error_t;
    pub fn soxr_delete(resampler: soxr_t);
    pub fn soxr_io_spec(itype: soxr_datatype_t, otype: soxr_datatype_t) -> soxr_io_spec_t;
    pub fn soxr_quality_spec(recipe: c_ulong, flags: c_ulong) -> soxr_quality_spec_t;
}

// libwavpack

#[repr(C)]
pub struct WavpackContext {
    _private: [u8; 0],
}

pub const OPEN_WVC: c_int = 0x1;
pub const OPEN_NORMALIZE: c_int = 0x10;
pub const OPEN_FILE_UTF8: c_int = 0x80;
pub const OPEN_DSD_AS_PCM: c_int = 0x200;
pub const MODE_FLOAT: c_int = 0x8;

unsafe extern "C" {
    pub fn WavpackOpenFileInput(
        infilename: *const c_char,
        error: *mut c_char,
        flags: c_int,
        norm_offset: c_int,
    ) -> *mut WavpackContext;
    pub fn WavpackCloseFile(wpc: *mut WavpackContext) -> *mut WavpackContext;
    pub fn WavpackGetMode(wpc: *mut WavpackContext) -> c_int;
    pub fn WavpackUnpackSamples(wpc: *mut WavpackContext, buffer: *mut i32, samples: u32) -> u32;
    pub fn WavpackGetNumSamples64(wpc: *mut WavpackContext) -> i64;
    pub fn WavpackGetSampleIndex64(wpc: *mut WavpackContext) -> i64;
    pub fn WavpackGetNumErrors(wpc: *mut WavpackContext) -> c_int;
    pub fn WavpackSeekSample64(wpc: *mut WavpackContext, sample: i64) -> c_int;
    pub fn WavpackGetSampleRate(wpc: *mut WavpackContext) -> u32;
    pub fn WavpackGetBytesPerSample(wpc: *mut WavpackContext) -> c_int;
    pub fn WavpackGetNumChannels(wpc: *mut WavpackContext) -> c_int;
    pub fn WavpackGetChannelMask(wpc: *mut WavpackContext) -> c_int;
    pub fn WavpackGetLibraryVersionString() -> *const c_char;
}

// libheif

#[allow(non_upper_case_globals, non_camel_case_types)]
pub mod heif {
    use std::ffi::{c_char, c_int, c_void};

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct heif_error {
        pub code: c_int,
        pub subcode: c_int,
        pub message: *const c_char,
    }

    macro_rules! opaque {
        ($($name:ident),*) => {$(
            #[repr(C)]
            pub struct $name {
                _private: [u8; 0],
            }
        )*};
    }
    opaque!(
        heif_context,
        heif_image_handle,
        heif_image,
        heif_encoder,
        heif_encoding_options,
        heif_decoding_options
    );

    pub type heif_item_id = u32;

    pub const heif_colorspace_RGB: c_int = 1;
    pub const heif_chroma_interleaved_RGB: c_int = 10;
    pub const heif_chroma_interleaved_RGBA: c_int = 11;
    pub const heif_chroma_interleaved_RRGGBB_LE: c_int = 14;
    pub const heif_chroma_interleaved_RRGGBBAA_LE: c_int = 15;
    pub const heif_channel_interleaved: c_int = 10;
    pub const heif_compression_AV1: c_int = 4;
    pub const heif_color_profile_type_prof: u32 = u32::from_be_bytes(*b"prof");
    pub const heif_color_profile_type_rICC: u32 = u32::from_be_bytes(*b"rICC");

    /// ITU-T H.273 code points. The C enums are `int`s.
    #[repr(C)]
    pub struct heif_color_profile_nclx {
        pub version: u8,
        pub color_primaries: c_int,
        pub transfer_characteristics: c_int,
        pub matrix_coefficients: c_int,
        pub full_range_flag: u8,
        pub color_primary_red_x: f32,
        pub color_primary_red_y: f32,
        pub color_primary_green_x: f32,
        pub color_primary_green_y: f32,
        pub color_primary_blue_x: f32,
        pub color_primary_blue_y: f32,
        pub color_primary_white_x: f32,
        pub color_primary_white_y: f32,
    }

    #[repr(C)]
    pub struct heif_writer {
        pub writer_api_version: c_int,
        pub write: Option<
            unsafe extern "C" fn(
                ctx: *mut heif_context,
                data: *const c_void,
                size: usize,
                userdata: *mut c_void,
            ) -> heif_error,
        >,
    }

    unsafe extern "C" {
        pub fn heif_get_version() -> *const c_char;
        pub fn heif_init(params: *mut c_void) -> heif_error;
        pub fn heif_context_alloc() -> *mut heif_context;
        pub fn heif_context_free(ctx: *mut heif_context);
        pub fn heif_context_read_from_memory_without_copy(
            ctx: *mut heif_context,
            mem: *const c_void,
            size: usize,
            options: *const c_void,
        ) -> heif_error;
        pub fn heif_context_get_primary_image_handle(
            ctx: *mut heif_context,
            handle: *mut *mut heif_image_handle,
        ) -> heif_error;
        pub fn heif_context_set_maximum_image_size_limit(
            ctx: *mut heif_context,
            maximum_width: c_int,
        );
        pub fn heif_image_handle_release(handle: *const heif_image_handle);
        pub fn heif_image_handle_get_width(handle: *const heif_image_handle) -> c_int;
        pub fn heif_image_handle_get_height(handle: *const heif_image_handle) -> c_int;
        pub fn heif_image_handle_has_alpha_channel(handle: *const heif_image_handle) -> c_int;
        pub fn heif_image_handle_get_luma_bits_per_pixel(handle: *const heif_image_handle)
        -> c_int;
        pub fn heif_image_handle_get_color_profile_type(handle: *const heif_image_handle) -> u32;
        pub fn heif_image_handle_get_raw_color_profile_size(
            handle: *const heif_image_handle,
        ) -> usize;
        pub fn heif_image_handle_get_raw_color_profile(
            handle: *const heif_image_handle,
            out_data: *mut c_void,
        ) -> heif_error;
        pub fn heif_decode_image(
            handle: *const heif_image_handle,
            out_img: *mut *mut heif_image,
            colorspace: c_int,
            chroma: c_int,
            options: *const heif_decoding_options,
        ) -> heif_error;
        pub fn heif_image_create(
            width: c_int,
            height: c_int,
            colorspace: c_int,
            chroma: c_int,
            out_image: *mut *mut heif_image,
        ) -> heif_error;
        pub fn heif_image_add_plane(
            image: *mut heif_image,
            channel: c_int,
            width: c_int,
            height: c_int,
            bit_depth: c_int,
        ) -> heif_error;
        pub fn heif_image_get_plane_readonly(
            image: *const heif_image,
            channel: c_int,
            out_stride: *mut c_int,
        ) -> *const u8;
        pub fn heif_image_get_plane(
            image: *mut heif_image,
            channel: c_int,
            out_stride: *mut c_int,
        ) -> *mut u8;
        pub fn heif_image_release(image: *const heif_image);
        pub fn heif_image_get_bits_per_pixel_range(
            image: *const heif_image,
            channel: c_int,
        ) -> c_int;
        pub fn heif_image_handle_get_nclx_color_profile(
            handle: *const heif_image_handle,
            out_data: *mut *mut heif_color_profile_nclx,
        ) -> heif_error;
        pub fn heif_image_set_nclx_color_profile(
            image: *mut heif_image,
            color_profile: *const heif_color_profile_nclx,
        ) -> heif_error;
        pub fn heif_nclx_color_profile_alloc() -> *mut heif_color_profile_nclx;
        pub fn heif_nclx_color_profile_free(nclx_profile: *mut heif_color_profile_nclx);
        pub fn heif_context_get_encoder_for_format(
            ctx: *mut heif_context,
            format: c_int,
            encoder: *mut *mut heif_encoder,
        ) -> heif_error;
        pub fn heif_encoder_release(encoder: *mut heif_encoder);
        pub fn heif_encoder_set_lossy_quality(
            encoder: *mut heif_encoder,
            quality: c_int,
        ) -> heif_error;
        pub fn heif_encoder_set_lossless(encoder: *mut heif_encoder, enable: c_int) -> heif_error;
        pub fn heif_encoder_set_parameter_integer(
            encoder: *mut heif_encoder,
            name: *const c_char,
            value: c_int,
        ) -> heif_error;
        pub fn heif_encoder_set_parameter_string(
            encoder: *mut heif_encoder,
            name: *const c_char,
            value: *const c_char,
        ) -> heif_error;
        pub fn heif_encoder_set_parameter_boolean(
            encoder: *mut heif_encoder,
            name: *const c_char,
            value: c_int,
        ) -> heif_error;
        pub fn heif_encoding_options_alloc() -> *mut heif_encoding_options;
        pub fn heif_encoding_options_free(options: *mut heif_encoding_options);
        pub fn heif_context_encode_image(
            ctx: *mut heif_context,
            image: *const heif_image,
            encoder: *mut heif_encoder,
            options: *const heif_encoding_options,
            out_image_handle: *mut *mut heif_image_handle,
        ) -> heif_error;
        pub fn heif_context_write(
            ctx: *mut heif_context,
            writer: *mut heif_writer,
            userdata: *mut c_void,
        ) -> heif_error;
    }
}
