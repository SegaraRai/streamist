//! Builds the vendored codec libraries: Git submodules pinned to release tags (see VENDOR.md).

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Command;

/// The `vendor/opus` release tag. libopus reads its version from `git describe`, which finds no
/// tags in a shallow submodule, so it is passed in instead; keep it in step with VENDOR.md.
const OPUS_VERSION: &str = "1.6.1";

/// The archives are the same for every Cargo command and profile, but Cargo runs this script once
/// for each of check, clippy and test, and again whenever a file time changes, as in every fresh
/// checkout. So finished archives are kept in `target/codecs/<key>`, where the key covers
/// everything that goes into them, and CI caches that directory.
fn main() {
    watch_sources();
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
    let archives = out.join("archives");
    let _ = std::fs::remove_dir_all(&archives);
    let shared = Path::new("../../target/codecs").join(cache_key());
    if copy_archives(&shared, &archives).is_err() {
        let built = build_codecs();
        for directory in &built {
            copy_archives(directory, &archives).expect("copy the codec archives");
        }
        if let Err(error) = share(&archives, &shared) {
            println!("cargo:warning=could not keep the built codecs for reuse: {error}");
        }
    }
    link(&archives);
}

/// Watches the sources without `.git`, which any Git command in a submodule touches.
fn watch_sources() {
    println!("cargo:rerun-if-changed=build.rs");
    for library in sorted_entries(Path::new("vendor")) {
        for path in sorted_entries(&library) {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
}

/// The entries of a directory in a stable order, without Git's own files.
fn sorted_entries(directory: &Path) -> Vec<PathBuf> {
    let mut paths: Vec<_> = std::fs::read_dir(directory)
        .unwrap_or_else(|error| panic!("read {}: {error}", directory.display()))
        .map(|entry| entry.expect("directory entry").path())
        .filter(|path| path.file_name().is_some_and(|name| name != ".git"))
        .collect();
    paths.sort();
    paths
}

/// Hashes the sources, this script, the target and the tools. The sources count by content, so
/// local edits are noticed and file times do not matter.
fn cache_key() -> String {
    fn hash_tree(path: &Path, hasher: &mut DefaultHasher) {
        path.to_string_lossy().replace('\\', "/").hash(hasher);
        if path.is_dir() {
            for entry in sorted_entries(path) {
                hash_tree(&entry, hasher);
            }
        } else if let Ok(contents) = std::fs::read(path) {
            contents.hash(hasher);
        }
    }
    fn hash_tool(path: &Path, version_flag: &str, hasher: &mut DefaultHasher) {
        path.hash(hasher);
        if let Ok(output) = Command::new(path).arg(version_flag).output() {
            output.stdout.hash(hasher);
        }
    }

    let mut hasher = DefaultHasher::new();
    hash_tree(Path::new("vendor"), &mut hasher);
    include_str!("build.rs").hash(&mut hasher);
    for name in ["TARGET", "CARGO_CFG_TARGET_FEATURE"] {
        std::env::var(name).ok().hash(&mut hasher);
    }
    for cpp in [false, true] {
        // The profile must not matter, so the flags that follow it are fixed.
        let compiler = cc::Build::new()
            .cpp(cpp)
            .opt_level(2)
            .debug(false)
            .get_compiler();
        // MSVC has no version flag, but its path contains the version.
        hash_tool(compiler.path(), "--version", &mut hasher);
        compiler.args().hash(&mut hasher);
    }
    if let Some(nasm) = which("nasm") {
        hash_tool(Path::new(&nasm), "-v", &mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

/// Copies the static libraries of a directory; fails if there are none.
fn copy_archives(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    let mut copied = false;
    for entry in std::fs::read_dir(from)? {
        let path = entry?.path();
        if path
            .extension()
            .is_some_and(|extension| extension == "a" || extension == "lib")
        {
            std::fs::copy(&path, to.join(path.file_name().expect("file name")))?;
            copied = true;
        }
    }
    if copied {
        Ok(())
    } else {
        Err(std::io::ErrorKind::NotFound.into())
    }
}

/// Publishes the archives with a rename, so a concurrent build never sees a partial directory.
fn share(archives: &Path, shared: &Path) -> std::io::Result<()> {
    let partial = shared.with_extension(format!("partial-{}", std::process::id()));
    let result = copy_archives(archives, &partial).and_then(|()| std::fs::rename(&partial, shared));
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&partial);
        if shared.is_dir() {
            return Ok(()); // Another build was faster.
        }
    }
    result
}

/// Builds every library and returns the directories that hold the archives.
fn build_codecs() -> Vec<PathBuf> {
    let opus = cmake::Config::new("vendor/opus")
        .define("CMAKE_DISABLE_FIND_PACKAGE_Git", "TRUE")
        .define("OPUS_PACKAGE_VERSION", OPUS_VERSION)
        .define("OPUS_BUILD_SHARED_LIBRARY", "OFF")
        .define("OPUS_BUILD_TESTING", "OFF")
        .define("OPUS_BUILD_PROGRAMS", "OFF")
        .define("OPUS_INSTALL_PKG_CONFIG_MODULE", "OFF")
        .define("OPUS_INSTALL_CMAKE_CONFIG_MODULE", "OFF")
        // Browsers cannot use these extensions; matching the container build keeps output identical.
        .define("OPUS_DRED", "OFF")
        .define("OPUS_OSCE", "OFF")
        .define("OPUS_DEEP_PLC", "OFF")
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .profile("Release")
        .build();
    let soxr = cmake::Config::new("vendor/soxr")
        .define("BUILD_SHARED_LIBS", "OFF")
        .define("BUILD_TESTS", "OFF")
        .define("BUILD_EXAMPLES", "OFF")
        .define("WITH_OPENMP", "OFF")
        .define("WITH_LSR_BINDINGS", "OFF")
        .define("WITH_DEV_TRACE", "OFF")
        .define("BUILD_SHARED_RUNTIME", "ON")
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .profile("Release")
        .build();
    // libwavpack's own CMake build needs MASM and CPack, so compile its library sources directly
    // with the portable C paths.
    let mut wavpack = cc::Build::new();
    wavpack
        .include("vendor/wavpack/include")
        .define("ENABLE_DSD", None)
        .warnings(false)
        .cargo_metadata(false)
        .debug(false)
        .opt_level(2);
    for entry in std::fs::read_dir("vendor/wavpack/src").expect("wavpack sources") {
        let path = entry.expect("wavpack source").path();
        if path.extension().is_some_and(|extension| extension == "c") {
            wavpack.file(path);
        }
    }
    let wavpack_out = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR")).join("wavpack");
    wavpack.out_dir(&wavpack_out).compile("wavpack");
    let (aom, de265, heif) = build_heif();
    [opus, soxr, aom, de265, heif]
        .iter()
        .flat_map(|root| [root.join("lib"), root.join("lib64")])
        .filter(|directory| directory.is_dir())
        .chain([wavpack_out])
        .collect()
}

fn link(archives: &Path) {
    println!("cargo:rustc-link-search=native={}", archives.display());
    println!("cargo:rustc-link-lib=static=wavpack");
    println!("cargo:rustc-link-lib=static=opus");
    println!("cargo:rustc-link-lib=static=soxr");
    println!("cargo:rustc-link-lib=static=heif");
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    // libde265's CMake names the archive libde265.lib under MSVC and libde265.a elsewhere.
    let de265 = if target_env == "msvc" {
        "libde265"
    } else {
        "de265"
    };
    println!("cargo:rustc-link-lib=static={de265}");
    println!("cargo:rustc-link-lib=static=aom");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "macos" {
        println!("cargo:rustc-link-lib=c++");
    } else if target_env != "msvc" {
        println!("cargo:rustc-link-lib=stdc++");
        println!("cargo:rustc-link-lib=pthread");
    }
    if !std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc") {
        println!("cargo:rustc-link-lib=m");
    }
}

/// libaom (AV1 encode and decode), libde265 (HEVC decode) and libheif on top of both, matching
/// the encoder the container's libvips used. Without NASM, libaom falls back to its portable C
/// paths, which encode several times slower.
fn build_heif() -> (PathBuf, PathBuf, PathBuf) {
    let nasm = which("nasm");
    if nasm.is_none() {
        println!("cargo:warning=nasm not found; building libaom without SIMD (slow AVIF encoding)");
    }
    let mut aom = cmake::Config::new("vendor/aom");
    // libaom takes its version from `git describe` when it can, and otherwise from its CHANGELOG;
    // the two format it differently, and a shallow submodule has no tags. A Git path that does
    // not exist makes every build read the CHANGELOG. Reported upstream:
    // https://aomedia.issues.chromium.org/issues/596675583
    aom.define("GIT_EXECUTABLE", "git-disabled")
        .define("ENABLE_DOCS", "0")
        .define("ENABLE_EXAMPLES", "0")
        .define("ENABLE_TESTS", "0")
        .define("ENABLE_TESTDATA", "0")
        .define("ENABLE_TOOLS", "0")
        .define("CONFIG_AV1_ENCODER", "1")
        .define("CONFIG_AV1_DECODER", "1")
        .define("BUILD_SHARED_LIBS", "0")
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .profile("Release");
    match &nasm {
        Some(path) => {
            aom.define("CMAKE_ASM_NASM_COMPILER", path);
        }
        None => {
            aom.define("AOM_TARGET_CPU", "generic");
        }
    }
    let aom = aom.build();
    let de265 = cmake::Config::new("vendor/libde265")
        .define("BUILD_SHARED_LIBS", "OFF")
        .define("ENABLE_SDL", "OFF")
        .define("ENABLE_DECODER", "OFF")
        .define("ENABLE_ENCODER", "OFF")
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .profile("Release")
        .build();
    let prefix = format!("{};{}", aom.display(), de265.display());
    let mut heif = cmake::Config::new("vendor/libheif");
    heif.define("CMAKE_PREFIX_PATH", &prefix)
        // libde265's header marks its API dllimport unless told the library is static.
        .cflag("-DLIBDE265_STATIC_BUILD")
        .cxxflag("-DLIBDE265_STATIC_BUILD")
        .define("BUILD_SHARED_LIBS", "OFF")
        .define("BUILD_TESTING", "OFF")
        .define("BUILD_DOCUMENTATION", "OFF")
        .define("ENABLE_PLUGIN_LOADING", "OFF")
        .define("WITH_EXAMPLES", "OFF")
        .define("WITH_GDK_PIXBUF", "OFF")
        .define("WITH_LIBSHARPYUV", "OFF")
        .define("WITH_AOM_DECODER", "ON")
        .define("WITH_AOM_ENCODER", "ON")
        .define("WITH_LIBDE265", "ON");
    for codec in [
        "X265",
        "DAV1D",
        "RAV1E",
        "SvtEnc",
        "KVAZAAR",
        "FFMPEG_DECODER",
        "JPEG_DECODER",
        "JPEG_ENCODER",
        "OpenJPEG_DECODER",
        "OpenJPEG_ENCODER",
        "OPENJPH_ENCODER",
        "OpenH264_DECODER",
        "X264",
        "UVG266",
        "VVDEC",
        "VVENC",
        "WEBP",
    ] {
        heif.define(format!("WITH_{codec}"), "OFF");
    }
    for package in ["JPEG", "PNG", "TIFF", "ZLIB", "Brotli", "Doxygen"] {
        heif.define(format!("CMAKE_DISABLE_FIND_PACKAGE_{package}"), "ON");
    }
    let heif = heif
        .define("CMAKE_POLICY_VERSION_MINIMUM", "3.5")
        .profile("Release")
        .build();
    (aom, de265, heif)
}

fn which(program: &str) -> Option<String> {
    if let Ok(path) = std::env::var(program.to_ascii_uppercase()) {
        return Some(path);
    }
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).find_map(|dir| {
        [program.to_owned(), format!("{program}.exe")]
            .into_iter()
            .map(|name| dir.join(name))
            .find(|candidate| candidate.is_file())
            .map(|candidate| candidate.display().to_string())
    })
}
