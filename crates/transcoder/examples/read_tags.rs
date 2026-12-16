//! `read_tags INPUT [ARTWORK_OUT]`: print source tags and duration, and save the artwork.

use std::path::Path;

use streamist_media::{
    audio::{Container, Decoder},
    tags,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = Path::new(&args[1]);
    let tags = tags::read(path);
    println!("{}", serde_json::to_string_pretty(&tags.metadata).unwrap());
    match Decoder::open(path) {
        Ok(decoder) => println!(
            "{:?}, rate {} duration {:?} ms",
            Container::detect(path).unwrap(),
            decoder.sample_rate,
            decoder.duration_ms()
        ),
        Err(error) => println!("decoder: {error}"),
    }
    if let Some(artwork) = tags.pictures.into_iter().next() {
        println!(
            "artwork {} bytes {:?}",
            artwork.data.len(),
            artwork.media_type
        );
        if let Some(out) = args.get(2) {
            std::fs::write(out, artwork.data).unwrap();
        }
    }
}
