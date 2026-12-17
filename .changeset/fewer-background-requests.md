---
"@streamist/api": patch
"@streamist/web": patch
---

Open pages ask the server less often while a library is being imported, and back off when it refuses or fails to answer. An account may now make 500,000 requests a day instead of 50,000, so that a day of importing no longer locks it out.
