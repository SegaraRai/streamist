---
"@streamist/api": patch
"@streamist/core": patch
"@streamist/web": patch
---

Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.
