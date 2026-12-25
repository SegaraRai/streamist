---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/cli": minor
---

Library queries can find albums, artists and playlists without artwork, tracks without lyrics or with timed (LRC) lyrics, tracks by codec, sample rate and bit depth, tracks cut by a CUE sheet, tracks that cannot be streamed, discs by catalog number, and tracks whose file had other tags. `source_files` counts an uploaded file once however many tracks share it, `disc_count` of an album now counts the discs that have tracks, and the schema tells the limits a query runs into.
