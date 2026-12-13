# streamist-tak

A pure-Rust TAK decoder. The bitstream decoding is a line-by-line port of FFmpeg's
`libavcodec/takdec.c`, `tak.c` and `takdsp.c` (FFmpeg commit
`38b88335f99e76ed89ff3c93f877fdefce736c13`, Copyright (c) 2012 Paul B Mahol and others), so
this crate is distributed under the GNU Lesser General Public License, version 2.1 or later,
like the code it derives from. The container reader and seeking are written for this crate.

TAK has no published specification; FFmpeg's reverse-engineered decoder is the only
independent implementation, and the output is verified sample-for-sample against it.

## Codec 0 (TAK 1.0)

Files written by TAK 1.0.x use codec 0, which FFmpeg does not decode. `src/codec0.rs`
implements it from an analysis of the reference decoder's behaviour (TAK 2.3's `Takc.exe`,
which still decodes codec 0). It shares the container, frame headers and checksums with
codec 2; the frame body differs. Output is verified byte-for-byte against `Takc -d`,
including seeking, on a 53-minute stereo 16-bit 44.1 kHz file from TAK 1.0.4 (`-p5`).
Mono, 8-bit and 24-bit codec 0 streams follow the same code paths but have not been
checked against real files.
