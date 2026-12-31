---
"@streamist/cli": patch
"@streamist/web": patch
---

`streamist upload` and `streamist hash` now include loose audio files in a directory that are not referenced by its CUE sheets, matching the Import page (previously they were silently ignored). Alternate-format duplicates of audio referenced by a CUE sheet—such as `disc.flac` alongside `disc.wav`—are skipped and reported instead of being imported as a duplicate single-track file on the Import page. Rip logs, images, and other companion files are matched to the CUE sheet or audio file with the same filename stem (such as `Disc1.log` with `Disc1.cue`), even when importing multiple albums.
