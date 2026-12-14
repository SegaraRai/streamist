---
"@streamist/api": minor
"@streamist/web": minor
"@streamist/cli": minor
---

Playlists can list the same track more than once. Each appearance is an entry with its own ID: removing and moving work on entries, so the other appearances stay. The playlist.tracks.remove and playlist.tracks.reorder commands are replaced by playlist.entries.remove and playlist.entries.reorder, and the MCP and CLI follow.
