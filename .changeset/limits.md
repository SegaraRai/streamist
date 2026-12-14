---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/web": minor
"@streamist/cli": minor
"@streamist/native": patch
---

The instance protects itself with rate limits and fixed ceilings: requests past a rate limit are refused briefly and the apps and CLI wait and retry, showing that they are waiting. Imports, images per item, playlists, tags, profiles and open invitations have upper limits, and the oldest sessions, grants and remembered devices are signed out or forgotten past theirs.
