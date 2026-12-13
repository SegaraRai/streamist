//! `render_image INPUT OUT_PREFIX WIDTH:QUALITY...`: write AVIF variants, print the palette
//! and report timing. Set `RESIZE_SPACE=srgb` to resample gamma-encoded values instead of
//! linear light.

use std::{path::Path, sync::atomic::AtomicBool, time::Instant};

use streamist_media::image::{self, OutputFormat, ResizeSpace};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let specs: Vec<(u32, u8)> = args[3..]
        .iter()
        .map(|spec| {
            let (width, quality) = spec.split_once(':').unwrap();
            (width.parse().unwrap(), quality.parse().unwrap())
        })
        .collect();
    let space = match std::env::var("RESIZE_SPACE").as_deref() {
        Ok("srgb") => ResizeSpace::Srgb,
        _ => ResizeSpace::Linear,
    };
    let started = Instant::now();
    let source = image::decode_file(Path::new(&args[1])).unwrap();
    let rendition = image::render(
        source,
        &specs,
        OutputFormat::Avif,
        space,
        &AtomicBool::new(false),
    )
    .unwrap();
    println!(
        "source {}x{} in {:?}",
        rendition.width,
        rendition.height,
        started.elapsed()
    );
    for ((width, quality), output) in specs.iter().zip(rendition.outputs) {
        let path = format!("{}-{width}-{quality}.avif", args[2]);
        println!(
            "{path}: {}x{}, {} bytes",
            output.width,
            output.height,
            output.data.len()
        );
        std::fs::write(path, output.data).unwrap();
    }
    let palette = image::palette(&rendition.thumbnail);
    println!("palette {} / {}", palette.dominant, palette.accent);
}
