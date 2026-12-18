---
"@streamist/api": patch
---

Checking a library takes far less work for each imported file: what a file made is recorded when it finishes, and the check looks that up instead of reading every import again. Files imported earlier are recorded during the first few checks.
