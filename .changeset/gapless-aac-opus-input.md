---
"@streamist/api": patch
"@streamist/cli": patch
---

AAC files in MP4 import without the silence their encoder added at the start and end, so albums play without gaps. Opus files can be imported, and Matroska and WebM files are no longer rejected for having an unknown length.
