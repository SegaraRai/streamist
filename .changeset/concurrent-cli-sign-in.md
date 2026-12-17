---
"@streamist/cli": patch
---

Several `streamist` commands can run at the same time for one account without signing it out. They take turns refreshing the sign-in and reuse its access token until it expires.
