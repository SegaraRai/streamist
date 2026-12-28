---
"@streamist/api": minor
"@streamist/cli": patch
---

The server no longer sends a whole library at once: `GET /api/library/snapshot` and `GET /api/library/sync` are gone, and `GET /api/bootstrap` needs a `view`. Update the Windows and Android apps along with the server: older ones cannot load the library from it. `streamist library usage` no longer lists the sync history, which is not kept any more.
