---
"@streamist/api": patch
---

An import no longer fails with "job is already running" when the connection to the transcoder drops, such as during a deployment: the file is converted again.
