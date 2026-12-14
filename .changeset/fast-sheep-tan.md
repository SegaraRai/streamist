---
"@streamist/api": patch
---

Imports match artist names when each conversion result is stored, so uploads committed close together no longer create the same new artist twice. Importing a conversion result no longer fails on a malformed mutation ID.
