//! Minimal WebM writer for one Opus track.
//!
//! The layout follows what browsers seek reliably and what the FFmpeg pipeline produced:
//! a SeekHead, Info with Duration, Tracks with CodecDelay and SeekPreRoll, Cues before the
//! first Cluster, one Cluster per second and DiscardPadding on the final block.

use std::io::{self, Write};

use super::opus::{FRAME_SAMPLES, SAMPLE_RATE};

const EBML: u32 = 0x1A45_DFA3;
const SEGMENT: u32 = 0x1853_8067;
const SEEK_HEAD: u32 = 0x114D_9B74;
const SEEK: u32 = 0x4DBB;
const SEEK_ID: u32 = 0x53AB;
const SEEK_POSITION: u32 = 0x53AC;
const INFO: u32 = 0x1549_A966;
const TRACKS: u32 = 0x1654_AE6B;
const CUES: u32 = 0x1C53_BB6B;
const CLUSTER: u32 = 0x1F43_B675;

/// Packets per cluster: one second of 20 ms frames.
const CLUSTER_PACKETS: usize = 50;
const SEEK_PRE_ROLL_NS: u64 = 80_000_000;

fn id_bytes(id: u32) -> Vec<u8> {
    let bytes = id.to_be_bytes();
    let skip = bytes.iter().take_while(|byte| **byte == 0).count();
    bytes[skip..].to_vec()
}

fn size_bytes(size: u64) -> Vec<u8> {
    // Shortest EBML variable-size integer, never using the all-ones "unknown" value.
    let mut length = 1;
    while length < 8 && size >= (1u64 << (7 * length)) - 1 {
        length += 1;
    }
    let marked = size | (1u64 << (7 * length));
    marked.to_be_bytes()[8 - length..].to_vec()
}

fn element(id: u32, body: &[u8]) -> Vec<u8> {
    let mut out = id_bytes(id);
    out.extend(size_bytes(body.len() as u64));
    out.extend_from_slice(body);
    out
}

fn uint(id: u32, value: u64) -> Vec<u8> {
    let bytes = value.to_be_bytes();
    let skip = bytes.iter().take_while(|byte| **byte == 0).count().min(7);
    element(id, &bytes[skip..])
}

fn sint(id: u32, value: i64) -> Vec<u8> {
    let bytes = value.to_be_bytes();
    let mut skip = 0;
    while skip < 7 {
        let redundant = (bytes[skip] == 0x00 && bytes[skip + 1] & 0x80 == 0)
            || (bytes[skip] == 0xFF && bytes[skip + 1] & 0x80 != 0);
        if !redundant {
            break;
        }
        skip += 1;
    }
    element(id, &bytes[skip..])
}

fn float(id: u32, value: f64) -> Vec<u8> {
    element(id, &value.to_be_bytes())
}

fn string(id: u32, value: &str) -> Vec<u8> {
    element(id, value.as_bytes())
}

fn master(id: u32, children: &[Vec<u8>]) -> Vec<u8> {
    element(id, &children.concat())
}

fn opus_head(pre_skip: u16) -> Vec<u8> {
    let mut head = b"OpusHead".to_vec();
    head.push(1); // version
    head.push(2); // channels
    head.extend(pre_skip.to_le_bytes());
    head.extend(SAMPLE_RATE.to_le_bytes()); // original input rate, informational
    head.extend(0i16.to_le_bytes()); // output gain
    head.push(0); // mapping family: mono/stereo
    head
}

fn block_header(timecode: i16, keyframe: bool) -> Vec<u8> {
    let mut header = vec![0x81]; // track number 1 as a 1-byte vint
    header.extend(timecode.to_be_bytes());
    header.push(if keyframe { 0x80 } else { 0x00 });
    header
}

/// Mux encoded 20 ms stereo Opus packets into a writer.
///
/// `valid_samples` is the number of real 48 kHz samples after the encoder delay; the padding
/// beyond it is signalled as DiscardPadding so decoders output exactly that many samples.
/// Clusters are built twice, once to size the cues and once to write, so only one cluster is
/// ever held beside the packets.
pub fn mux_to(
    out: &mut impl Write,
    packets: &[Vec<u8>],
    pre_skip: usize,
    valid_samples: u64,
) -> io::Result<()> {
    let total_samples = (packets.len() * FRAME_SAMPLES) as u64;
    let discard = total_samples.saturating_sub(pre_skip as u64 + valid_samples);
    let ns_per_sample = 1_000_000_000 / u64::from(SAMPLE_RATE);
    let duration_ms = valid_samples as f64 * 1_000.0 / f64::from(SAMPLE_RATE);

    let header = master(
        EBML,
        &[
            uint(0x4286, 1),
            uint(0x42F7, 1),
            uint(0x42F2, 4),
            uint(0x42F3, 8),
            string(0x4282, "webm"),
            uint(0x4287, 4),
            uint(0x4285, 2),
        ],
    );
    let info = master(
        INFO,
        &[
            uint(0x2A_D7B1, 1_000_000),
            string(0x4D80, "streamist"),
            string(0x5741, "streamist"),
            float(0x4489, duration_ms),
        ],
    );
    let tracks = master(
        TRACKS,
        &[master(
            0xAE,
            &[
                uint(0xD7, 1),
                uint(0x73C5, 1),
                uint(0x9C, 0),
                string(0x22_B59C, "und"),
                string(0x86, "A_OPUS"),
                uint(0x56AA, pre_skip as u64 * ns_per_sample),
                uint(0x56BB, SEEK_PRE_ROLL_NS),
                uint(0x83, 2),
                master(0xE1, &[uint(0x9F, 2), float(0xB5, f64::from(SAMPLE_RATE))]),
                element(0x63A2, &opus_head(pre_skip as u16)),
            ],
        )],
    );

    // Clusters, with positions relative to the start of their own cluster list.
    let last = packets.len().saturating_sub(1);
    let cluster = |index: usize, chunk: &[Vec<u8>]| -> (u64, usize, Vec<u8>) {
        let first = index * CLUSTER_PACKETS;
        let cluster_ms = (first * FRAME_SAMPLES) as u64 * 1_000 / u64::from(SAMPLE_RATE);
        let timestamp = uint(0xE7, cluster_ms);
        let timestamp_len = timestamp.len();
        let mut body = timestamp;
        for (offset, packet) in chunk.iter().enumerate() {
            let number = first + offset;
            let packet_ms = (number * FRAME_SAMPLES) as u64 * 1_000 / u64::from(SAMPLE_RATE);
            let relative = (packet_ms - cluster_ms) as i16;
            if number == last && discard > 0 {
                let mut block = block_header(relative, false);
                block.extend_from_slice(packet);
                body.extend(master(
                    0xA0,
                    &[
                        element(0xA1, &block),
                        sint(0x75A2, (discard * ns_per_sample) as i64),
                    ],
                ));
            } else {
                let mut block = block_header(relative, true);
                block.extend_from_slice(packet);
                body.extend(element(0xA3, &block));
            }
        }
        (cluster_ms, timestamp_len, element(CLUSTER, &body))
    };
    let mut cue_points = Vec::new();
    let mut clusters_len = 0u64;
    for (index, chunk) in packets.chunks(CLUSTER_PACKETS).enumerate() {
        let (cluster_ms, timestamp_len, bytes) = cluster(index, chunk);
        cue_points.push((cluster_ms, clusters_len, timestamp_len as u64));
        clusters_len += bytes.len() as u64;
    }

    // Positions use a fixed 8-byte width so element sizes never depend on the values they hold.
    let seek_head = |positions: [u64; 3]| {
        master(
            SEEK_HEAD,
            &[INFO, TRACKS, CUES]
                .iter()
                .zip(positions)
                .map(|(id, position)| {
                    master(
                        SEEK,
                        &[
                            element(SEEK_ID, &id_bytes(*id)),
                            wide(SEEK_POSITION, position),
                        ],
                    )
                })
                .collect::<Vec<_>>(),
        )
    };
    let cues = |clusters_at: u64| {
        master(
            CUES,
            &cue_points
                .iter()
                .map(|(time, position, relative)| {
                    master(
                        0xBB,
                        &[
                            uint(0xB3, *time),
                            master(
                                0xB7,
                                &[
                                    uint(0xF7, 1),
                                    wide(0xF1, clusters_at + position),
                                    uint(0xF0, *relative),
                                ],
                            ),
                        ],
                    )
                })
                .collect::<Vec<_>>(),
        )
    };
    let info_at = seek_head([0; 3]).len() as u64;
    let tracks_at = info_at + info.len() as u64;
    let cues_at = tracks_at + tracks.len() as u64;
    let clusters_at = cues_at + cues(0).len() as u64;
    let seek_head = seek_head([info_at, tracks_at, cues_at]);
    let cues = cues(clusters_at);

    let segment_len = clusters_at + clusters_len;

    out.write_all(&header)?;
    out.write_all(&id_bytes(SEGMENT))?;
    // Fixed 8-byte size keeps the segment header length independent of the content.
    out.write_all(&[0x01])?;
    out.write_all(&segment_len.to_be_bytes()[1..])?;
    out.write_all(&seek_head)?;
    out.write_all(&info)?;
    out.write_all(&tracks)?;
    out.write_all(&cues)?;
    for (index, chunk) in packets.chunks(CLUSTER_PACKETS).enumerate() {
        out.write_all(&cluster(index, chunk).2)?;
    }
    Ok(())
}

fn wide(id: u32, value: u64) -> Vec<u8> {
    element(id, &value.to_be_bytes())
}
