---
"@streamist/core": patch
"@streamist/cli": patch
"@streamist/api": patch
---

Checking a library now looks at every file in storage and every finished import, not just the latest 500 of each, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when an older server checked only part of the library.
