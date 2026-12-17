---
"@streamist/core": patch
"@streamist/api": patch
"@streamist/cli": patch
---

Importing a CUE sheet with an empty value such as `PERFORMER ""` no longer fails with a server error. The empty value counts as missing, so the track takes the album's performer.
