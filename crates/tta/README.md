# streamist-tta

A pure-Rust TTA decoder. The frame decoding is a port of FFmpeg's `libavcodec/tta.c`,
`ttadata.c` and `ttadsp.c`, and the container reading follows `libavformat/tta.c` (FFmpeg commit
`38b88335f99e76ed89ff3c93f877fdefce736c13`; Copyright (c) 2006 Alex Beregszaszi and others), so
this crate is distributed under the GNU Lesser General Public License, version 2.1 or later,
like the code it derives from. Encrypted (format 2) streams are not supported.
