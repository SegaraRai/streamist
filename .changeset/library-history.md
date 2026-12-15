---
"@streamist/api": patch
---

A library no longer keeps every past edit: it drops changes too old to sync one by one and command receipts older than 30 days. Deleting an album, track, playlist or tag also deletes the profile rules about it.
