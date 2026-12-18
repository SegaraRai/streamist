---
"@streamist/api": minor
"@streamist/web": minor
"@streamist/native": minor
---

Artwork objects now carry their image id and structured renditions (src, width, height) instead of a fixed default src or srcset string, so artist hero backgrounds, exports, offline storage, and media sessions each pick the right size directly.
