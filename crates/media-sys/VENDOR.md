# Vendored C libraries

Each library under `vendor/` is a shallow Git submodule pinned to an upstream release tag.
`build.rs` compiles them with CMake (WavPack with `cc`) and links them statically. Fetch them with
`git submodule update --init --depth 1`.

| Directory   | Library  | Tag       | Upstream                                 |
| ----------- | -------- | --------- | ---------------------------------------- |
| `opus/`     | libopus  | `v1.6.1`  | <https://github.com/xiph/opus>           |
| `soxr/`     | libsoxr  | `0.1.3`   | <https://sourceforge.net/projects/soxr/> |
| `wavpack/`  | WavPack  | `5.9.0`   | <https://github.com/dbry/WavPack>        |
| `aom/`      | libaom   | `v3.15.3` | <https://aomedia.googlesource.com/aom>   |
| `libde265/` | libde265 | `v1.1.3`  | <https://github.com/strukturag/libde265> |
| `libheif/`  | libheif  | `v1.23.7` | <https://github.com/strukturag/libheif>  |

To update one, check out the new release tag in its submodule
(`git -C vendor/aom fetch --depth 1 origin tag v3.16.0 && git -C vendor/aom checkout v3.16.0`),
update the table, the expected versions in `tests/link.rs` (and `OPUS_VERSION` in `build.rs` for
libopus), run `cargo test --workspace`, and rewrite the licenses that ship with the transcoder
(`vp run @streamist/tool-release#licenses write`, also after a dependency changes). Keep them on
current releases: they decode untrusted uploads.

libaom uses NASM for its SIMD paths when it is on `PATH` and falls back to portable C otherwise.
libheif is built without plugin loading and with only the libde265 and libaom codecs.

The finished archives are kept in `target/codecs/<key>` and reused by every Cargo command and
profile. The key covers the sources, `build.rs`, the target, the C and C++ compilers and NASM, so a
change to any of them builds the libraries again.
