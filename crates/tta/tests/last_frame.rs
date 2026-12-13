//! Regression: FFmpeg's "4 bytes left" end-of-stream check also fires inside earlier frames whose
//! remaining samples code to a few bits. The fixture was encoded with the reference `tta` 2.3:
//! 16-bit mono silence at 8 kHz, 2 * 8359 + 8358 samples, so every frame reaches the last-frame
//! length with almost no data left.

use std::path::Path;

#[test]
fn earlier_frames_keep_every_sample() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/silence-tail.tta");
    let mut reader = streamist_tta::TtaReader::open(&path).unwrap();
    let info = reader.info().clone();
    assert_eq!(info.samples, 2 * 8359 + 8358);
    let mut frame = Vec::new();
    let mut lengths = Vec::new();
    while reader.next_frame(&mut frame).unwrap().is_some() {
        assert!(frame.iter().all(|&sample| sample == 0));
        lengths.push(frame.len());
    }
    assert_eq!(lengths, [8359, 8359, 8358]);
}
