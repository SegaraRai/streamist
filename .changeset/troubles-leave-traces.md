---
"@streamist/native": patch
---

The Windows and Android apps now keep a log of errors to help find the cause of a problem. Windows writes it to `%LOCALAPPDATA%\app.streamist.player\logs`, up to about 2 MB, and Android to the system log under the tag `streamist`.
