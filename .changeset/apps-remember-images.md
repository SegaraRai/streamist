---
"@streamist/native": patch
---

The native apps now cache loaded images on disk across restarts, so covers and scans open faster and use less data. Signing out clears the cache. On Android, large scans that time out after 30 seconds now load on retry.
