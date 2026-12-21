---
"@streamist/api": patch
"@streamist/web": patch
"@streamist/native": patch
"@streamist/cli": patch
---

Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.
