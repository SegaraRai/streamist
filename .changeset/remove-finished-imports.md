---
"@streamist/api": patch
"@streamist/core": patch
"@streamist/web": patch
"@streamist/cli": patch
---

A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.
