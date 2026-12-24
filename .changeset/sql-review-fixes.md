---
"@streamist/api": patch
"@streamist/native": patch
---

- An app, CLI or agent that is signed out just as it renews its sign-in now stays signed out.
- Files left over from a retried or repaired import are deleted again, and a repair no longer converts the same file each time it runs.
- An import that the server works on again after a retry or a repair gets its full number of automatic restarts.
- Checking and repairing a large library, opening the playback history, importing many files, and removing saved tracks in the apps are much faster.
