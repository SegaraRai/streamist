---
"@streamist/api": patch
"@streamist/native": patch
---

Artwork keeps its colors in more formats: AVIF and HEIF that describe their colors without an ICC profile (such as Display P3) are converted to sRGB, HDR artwork in AVIF, HEIF and JPEG XL is tone mapped instead of looking washed out or dim, CMYK JPEGs are converted through their embedded profile, and 16-bit grayscale images through theirs.
