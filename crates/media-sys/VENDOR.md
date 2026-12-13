# Vendored C libraries

`build.rs` compiles these release sources with CMake and links them statically. To update one,
replace its directory with the new release, record the version and the SHA-256 of the archive
here, and run `cargo test --workspace`.

| Directory   | Library  | Version | Archive SHA-256                                                    |
| ----------- | -------- | ------- | ------------------------------------------------------------------ |
| `opus/`     | libopus  | 1.6.1   | `6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1` |
| `soxr/`     | libsoxr  | 0.1.3   | -                                                                  |
| `wavpack/`  | WavPack  | 5.9.0   | `b5291bc4e6d69ebbd3da3800c5bf4a70f19bb92679b23e09b3b612c1e648d1ff` |
| `aom/`      | libaom   | 3.12.1  | `9e9775180dec7dfd61a79e00bda3809d43891aee6b2e331ff7f26986207ea22e` |
| `libde265/` | libde265 | 1.0.16  | `b92beb6b53c346db9a8fae968d686ab706240099cdd5aff87777362d668b0de7` |
| `libheif/`  | libheif  | 1.23.1  | `0de0327f60fcd47de90d5654c6fe152232738d60d84fe084ec3e0f35e03b166a` |

libaom uses NASM for its SIMD paths when it is on `PATH` and falls back to portable C otherwise.
libheif is built without plugin loading and with only the libde265 and libaom codecs.
