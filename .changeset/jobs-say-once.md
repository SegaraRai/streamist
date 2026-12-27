---
"@streamist/api": minor
---

The import history keeps each status, time and error in one place instead of two copies that could disagree. A library is converted the first time it is opened after the update, and imports that wait or run go on. An earlier release cannot open a converted library, so going back means restoring a backup.
