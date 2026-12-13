//! `tak_dump INPUT OUTPUT [SEEK_SAMPLE]`: decode to little-endian PCM at the stream's depth.

use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
    time::Instant,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut reader = streamist_tak::TakReader::open(Path::new(&args[1])).unwrap();
    let info = reader.info().clone();
    eprintln!("{info:?}");
    if let Some(sample) = args.get(3) {
        let start = reader.seek(sample.parse().unwrap()).unwrap();
        eprintln!("seeked to {start:?}");
    }
    let started = Instant::now();
    let mut out = BufWriter::new(File::create(&args[2]).unwrap());
    let mut frame = Vec::new();
    let mut samples = 0u64;
    let mut first = None;
    while let Some(position) = reader.next_frame(&mut frame).unwrap() {
        first.get_or_insert(position);
        samples += (frame.len() / info.channels as usize) as u64;
        for &sample in &frame {
            match info.bps {
                16 => out.write_all(&(sample as i16).to_le_bytes()).unwrap(),
                24 => out.write_all(&sample.to_le_bytes()[..3]).unwrap(),
                _ => out.write_all(&[(sample + 128) as u8]).unwrap(),
            }
        }
    }
    eprintln!(
        "first {first:?}, {samples} samples in {:?}",
        started.elapsed()
    );
}
