---
"@streamist/core": patch
"@streamist/cli": patch
"@streamist/api": patch
---

Checking a library now looks at every file in storage, not just 500 of them, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when a check covered only part of the library.
