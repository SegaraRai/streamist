---
"@streamist/api": patch
"@streamist/cli": minor
---

`streamist hash PATH` prints the hash of the decoded audio of local files, for each track that importing them would make. It is the `pcm_sha256` that the library records, so you can look up whether the library already has the same audio. The `queries` guide now says how the hash is made and how to reproduce it with FFmpeg.
