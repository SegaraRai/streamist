---
"@streamist/api": patch
"@streamist/native": patch
---

DPoP accepts ML-DSA-65 and ES384 in addition to ES256 and RS256, and Device Bound Session Credentials also offer and accept ES384. On a new sign-in, the Windows and Android apps discover the server's supported DPoP algorithms and create a dedicated per-account key preferring hardware-backed ML-DSA-65, ES384, then ES256 before non-exportable OS software keys. A sign-in saved before the apps had their own DPoP key, or whose key the keystore has lost, is ended on the server and the app asks to sign in again.
