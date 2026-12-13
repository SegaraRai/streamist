//! `tta_dump INPUT OUTPUT [SEEK_SAMPLE]`: decode to little-endian PCM at the stream's depth.

use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut reader = streamist_tta::TtaReader::open(Path::new(&args[1])).unwrap();
    let info = reader.info().clone();
    eprintln!("{info:?}");
    if let Some(sample) = args.get(3) {
        eprintln!("seeked to {:?}", reader.seek(sample.parse().unwrap()));
    }
    let mut out = BufWriter::new(File::create(&args[2]).unwrap());
    let mut frame = Vec::new();
    while reader.next_frame(&mut frame).unwrap().is_some() {
        for &sample in &frame {
            match info.bits_per_sample.div_ceil(8) {
                2 => out.write_all(&(sample as i16).to_le_bytes()).unwrap(),
                3 => out.write_all(&sample.to_le_bytes()[..3]).unwrap(),
                _ => out.write_all(&[(sample + 128) as u8]).unwrap(),
            }
        }
    }
}
