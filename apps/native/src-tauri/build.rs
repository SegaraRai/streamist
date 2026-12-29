fn main() {
    const TASKBAR_ICON_SIZES: [u32; 16] = [
        32, 38, 40, 45, 48, 51, 56, 58, 64, 72, 80, 96, 112, 128, 144, 160,
    ];

    for name in ["previous", "play", "pause", "next"] {
        let source = format!("icons/taskbar/{name}.svg");
        println!("cargo:rerun-if-changed={source}");
        let svg = std::fs::read(&source).expect("taskbar SVG must be readable");
        let tree = resvg::usvg::Tree::from_data(
            &svg,
            &resvg::usvg::Options::default(),
            &resvg::usvg::Resolvers::default(),
        )
        .expect("taskbar SVG must be valid");
        let mut icon = ico::IconDir::new(ico::ResourceType::Icon);
        for size in TASKBAR_ICON_SIZES {
            let mut pixmap = resvg::tiny_skia::Pixmap::new(size, size)
                .expect("taskbar raster surface must be available");
            let scale = size as f32 / 32.0;
            resvg::render(
                &tree,
                resvg::tiny_skia::Transform::from_scale(scale, scale),
                &mut pixmap.as_mut(),
            );
            assert!(
                pixmap
                    .data()
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .any(|pixel| pixel[3] > 0 && pixel[3] < 255),
                "taskbar SVG rasterization must preserve antialiasing"
            );
            let mut rgba = pixmap.take();
            for pixel in rgba.as_chunks_mut::<4>().0 {
                let alpha = pixel[3] as u16;
                for channel in &mut pixel[..3] {
                    *channel = (*channel as u16 * 255 + alpha / 2)
                        .checked_div(alpha)
                        .unwrap_or(0)
                        .min(255) as u8;
                }
            }
            let image = ico::IconImage::from_rgba_data(size, size, rgba);
            icon.add_entry(
                ico::IconDirEntry::encode_as_png(&image)
                    .expect("taskbar raster must be PNG encodable"),
            );
        }
        let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap())
            .join(format!("taskbar-{name}.ico"));
        let file = std::fs::File::create(output).expect("taskbar ICO must be writable");
        icon.write(file).expect("taskbar ICO must be written");
    }
    list_languages();
    embed_web_artifact();
    tauri_build::build()
}

/// Generates a static table of compiled native host locale catalogs for all supported languages.
/// These catalogs are compiled alongside the web page catalogs and checked into the repository.
fn list_languages() {
    let manifest_directory = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let catalogs = std::path::Path::new(&manifest_directory)
        .join("../../web/src/lib/i18n/locales/native")
        .canonicalize()
        .expect("the words of the host must be there");
    println!("cargo::rerun-if-changed={}", catalogs.display());
    let mut languages: Vec<_> = std::fs::read_dir(&catalogs)
        .expect("the words of the host must be readable")
        .map(|entry| {
            entry
                .expect("the words of the host must be readable")
                .path()
        })
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .map(|path| {
            let name = path.file_stem().unwrap().to_string_lossy().into_owned();
            (name, path.to_string_lossy().into_owned())
        })
        .collect();
    languages.sort();
    let list: String = languages
        .iter()
        .map(|(name, path)| format!("    ({name:?}, include_str!({path:?})),\n"))
        .collect();
    let output =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("languages.rs");
    let code = format!("static LANGUAGES: &[(&str, &str)] = &[\n{list}];\n");
    std::fs::write(output, code).expect("the list of languages must be writable");
}

/// Web frontend bundle files and the standalone playback runtime bundle.
const WEB_FILES: [&str; 5] = [
    "fetchlet.json",
    "server.js",
    "assets.flpk",
    "playback/fetchlet.json",
    "playback/server.js",
];

/// Embeds the SvelteKit build for the fetchlet runtime via `include_artifact!`.
///
/// When `STREAMIST_NATIVE_WEB_STUB=1`, empty placeholder files are generated so host checks,
/// lints, and unit tests do not require a web build or re-run when it changes. Tests requiring
/// real pages are ignored under the stub; `test:native-web` runs them against a real web build.
fn embed_web_artifact() {
    println!("cargo::rerun-if-env-changed=STREAMIST_NATIVE_WEB_STUB");
    println!("cargo::rustc-check-cfg=cfg(streamist_web_stub)");
    if std::env::var_os("STREAMIST_NATIVE_WEB_STUB").is_some_and(|value| value == "1") {
        let stub = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("web-stub");
        std::fs::create_dir_all(stub.join("playback"))
            .expect("the web stub directory must be writable");
        for file in WEB_FILES {
            std::fs::write(stub.join(file), b"").expect("a web stub file must be writable");
        }
        let path = stub.display().to_string().replace('\\', "/");
        let path = path.strip_prefix("//?/").unwrap_or(&path);
        println!("cargo::rustc-env=STREAMIST_WEB_ARTIFACT={path}");
        println!("cargo::rustc-cfg=streamist_web_stub");
        return;
    }
    let manifest_directory = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    // Host checks on non-Windows/Android platforms use the Windows web build.
    let platform = match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("android") => "android",
        _ => "windows",
    };
    let artifact = std::path::Path::new(&manifest_directory)
        .join("../../web/dist/native")
        .join(platform);
    let artifact = artifact.canonicalize().unwrap_or_else(|_| {
        panic!(
            "{} has no web build: run `vp run --filter @streamist/web build:{platform}` first",
            artifact.display()
        )
    });
    for file in WEB_FILES {
        let path = artifact.join(file);
        println!("cargo::rerun-if-changed={}", path.display());
        assert!(
            path.is_file(),
            "{} is missing: run `vp run --filter @streamist/web build:{platform}` first",
            path.display()
        );
    }
    // include_bytes! takes forward slashes on every platform.
    let path = artifact.display().to_string().replace('\\', "/");
    let path = path.strip_prefix("//?/").unwrap_or(&path);
    println!("cargo::rustc-env=STREAMIST_WEB_ARTIFACT={path}");
}
