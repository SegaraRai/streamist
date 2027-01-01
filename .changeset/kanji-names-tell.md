---
"@streamist/web": patch
"@streamist/cli": patch
---

When the text encoding of a CUE sheet is unclear, the importer now picks the one in which the sheet names the audio files that are actually there, and asks only if that does not settle it.
