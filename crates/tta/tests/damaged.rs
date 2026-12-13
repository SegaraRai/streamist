//! Damaged files, handled like the reference `tta` 2.3 decoder where that is sound. The fixture is
//! a three-frame stream: header (22 bytes), seek table (3 sizes and a CRC), then the frames.

use std::path::{Path, PathBuf};

use streamist_tta::TtaReader;

fn fixture() -> Vec<u8> {
    std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/silence-tail.tta"))
        .unwrap()
}

fn write(name: &str, data: &[u8]) -> PathBuf {
    let path = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    std::fs::write(&path, data).unwrap();
    path
}

fn frame_size(data: &[u8], index: usize) -> usize {
    let at = 22 + index * 4;
    u32::from_le_bytes(data[at..at + 4].try_into().unwrap()) as usize
}

#[test]
fn damaged_seek_table_decodes_in_order() {
    let mut data = fixture();
    data[34] ^= 1; // seek table CRC
    let mut reader = TtaReader::open(&write("bad-seek-table.tta", &data)).unwrap();
    assert!(!reader.has_seek_table());
    assert_eq!(reader.seek(2 * 8359), None, "frame 2 is not located yet");
    let mut frame = Vec::new();
    let mut lengths = Vec::new();
    while let Some(start) = reader.next_frame(&mut frame).unwrap() {
        assert_eq!(start, lengths.len() as u64 * 8359);
        assert!(frame.iter().all(|&sample| sample == 0));
        lengths.push(frame.len());
    }
    assert_eq!(lengths, [8359, 8359, 8358]);
    assert_eq!(
        reader.seek(2 * 8359 + 5),
        Some(2 * 8359),
        "decoded frames become seekable"
    );
    assert_eq!(reader.next_frame(&mut frame).unwrap(), Some(2 * 8359));
    assert_eq!(frame.len(), 8358);
}

#[test]
fn damaged_seek_table_with_wrong_sizes_still_decodes() {
    let mut data = fixture();
    data[22] ^= 0x10; // first frame size, which also breaks the table CRC
    let mut reader = TtaReader::open(&write("bad-frame-size.tta", &data)).unwrap();
    let mut frame = Vec::new();
    let mut frames = 0;
    while reader.next_frame(&mut frame).unwrap().is_some() {
        frames += 1;
    }
    assert_eq!(frames, 3);
}

#[test]
fn frame_checksum_mismatch_is_an_error() {
    let mut data = fixture();
    let end = 38 + frame_size(&data, 0) + frame_size(&data, 1);
    data[end - 1] ^= 1; // CRC of frame 1
    let mut reader = TtaReader::open(&write("bad-frame-crc.tta", &data)).unwrap();
    let mut frame = Vec::new();
    assert!(reader.next_frame(&mut frame).unwrap().is_some());
    let error = reader.next_frame(&mut frame).unwrap_err();
    assert_eq!(error.to_string(), "frame checksum mismatch");
    assert!(
        reader.next_frame(&mut frame).unwrap().is_some(),
        "later frames still decode"
    );
}
