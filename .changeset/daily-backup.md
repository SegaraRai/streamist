---
"@streamist/api": patch
---

The daily backup is now written. It used to fail on every instance before writing anything, because it tried to copy a table of Cloudflare's own that D1 does not let a Worker read.
