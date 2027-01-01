---
"@streamist/native": patch
---

The Android app no longer forgets that you are signed in after the phone has slept. Previously, it could keep using an expired access token, delete the saved sign-in when the server refused it, and show the server selection at the next start.
