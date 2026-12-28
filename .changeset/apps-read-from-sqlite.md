---
"@streamist/api": minor
"@streamist/web": minor
"@streamist/native": minor
---

The Windows and Android apps no longer hold the whole library in memory, so that libraries of 100,000 tracks work on phones. The library is still on the device for browsing, searching and editing offline. After the update, the apps copy it from the server once more; music saved offline stays.
