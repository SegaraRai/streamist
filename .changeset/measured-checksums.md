---
"@streamist/web": patch
---

Uploads no longer need to declare a SHA-256: the server measures every file it stores and records its SHA-256 and CRC-32. A file that is given one is still checked against it. CUE sheets, like supplemental files, are now limited to 1 MiB.
