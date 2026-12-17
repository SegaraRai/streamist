---
"@streamist/api": patch
"@streamist/web": patch
---

Instances no longer serve `/.well-known/assetlinks.json` or the Android App Link sign-in page: the Android app returns from sign-in through its own scheme, which works with any instance. `STREAMIST_ANDROID_PACKAGE` and `STREAMIST_ANDROID_CERT_SHA256` are no longer read.
