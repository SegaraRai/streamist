---
"@streamist/api": minor
"@streamist/cli": minor
"@streamist/web": minor
"@streamist/native": minor
---

Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.
