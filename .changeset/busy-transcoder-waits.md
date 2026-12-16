---
"@streamist/api": patch
---

Importing many files at once no longer fails some of them because the transcoder was busy: files wait for their turn, and up to four are transcoded at a time.
