---
"@streamist/api": patch
---

OAuth metadata and Device Bound Session Credentials offer only the signing algorithms the server can verify, and a refused DPoP proof now says why. Refusals are logged, as errors when the server itself could not check the signature.
