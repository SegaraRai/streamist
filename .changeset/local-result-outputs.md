---
"@streamist/api": patch
---

Local transcoding no longer fails for files with more than 256 outputs, such as a CUE sheet with many tracks; the server takes as many as it asks for.
