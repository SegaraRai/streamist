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
    embed_web_artifact();
    tauri_build::build()
}

/// The SvelteKit build for the fetchlet runtime, embedded with `include_artifact!`.
fn embed_web_artifact() {
    let manifest_directory = std::env::var("CARGO_MANIFEST_DIR").unwrap();
    let artifact = std::path::Path::new(&manifest_directory).join("../../web/dist/native");
    let artifact = artifact.canonicalize().unwrap_or_else(|_| {
        panic!(
            "{} has no web build: run `vp run --filter @streamist/web build:native` first",
            artifact.display()
        )
    });
    for file in ["fetchlet.json", "server.js", "assets.flpk"] {
        let path = artifact.join(file);
        println!("cargo::rerun-if-changed={}", path.display());
        assert!(
            path.is_file(),
            "{} is missing: run `vp run --filter @streamist/web build:native` first",
            path.display()
        );
    }
    // include_bytes! takes forward slashes on every platform.
    let path = artifact.display().to_string().replace('\\', "/");
    let path = path.strip_prefix("//?/").unwrap_or(&path);
    println!("cargo::rustc-env=STREAMIST_WEB_ARTIFACT={path}");
}
