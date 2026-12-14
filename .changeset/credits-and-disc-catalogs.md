---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/web": minor
"@streamist/native": minor
---

Songwriters, composers and lyricists named in CUE sheets and file tags are now credited to tracks as artists instead of being kept as plain text, and a CUE sheet's catalog number is kept on the disc it describes, including discs added to an existing album. Tracks no longer have a sensitive flag; use a tag and profile rules instead. Library data sent to clients, the CLI and MCP now always carries every field of an artist, album, track and credit, with null or an empty list where there is no value.
