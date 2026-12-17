---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/cli": minor
---

Agents can answer questions about the library with one read-only SQL query through the new `query_library` tool (its tables come from `get_library_schema`), and so can you with `streamist library query`. Queries read tables of tracks, albums, artists, credits, tags and playlists that hold only what your profile shows, kept apart from the library so that a slow query cannot hold up playback or sync.
