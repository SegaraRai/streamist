---
"@streamist/cli": patch
---

A long-running command now continues when the connection drops for a moment while its sign-in is being renewed. Previously, every later request of that command failed until you ran it again.
