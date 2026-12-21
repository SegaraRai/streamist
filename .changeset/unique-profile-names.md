---
"@streamist/core": patch
"@streamist/api": patch
"@streamist/web": patch
"@streamist/native": patch
---

A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.
