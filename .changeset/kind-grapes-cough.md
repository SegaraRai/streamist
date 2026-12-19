---
"@streamist/api": patch
"@streamist/cli": patch
"@streamist/core": patch
"@streamist/web": patch
"@streamist/native": patch
---

Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.
