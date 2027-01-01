---
"@streamist/api": patch
---

The Windows and Android apps stay signed in when the connection drops, or the device goes to sleep, just as the app renews its sign-in. Previously, the server took the app's next attempt for a stolen token and signed the device out.
