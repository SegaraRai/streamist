---
"@streamist/web": patch
"@streamist/native": patch
---

Stop automatically redownloading offline copies on sync, startup, or settings changes. Offline downloads now run only on explicit save actions, and Settings provides an explicit redownload action when saved tracks differ from the chosen audio quality or artwork size.
