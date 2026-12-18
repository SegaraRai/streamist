---
"@streamist/core": minor
"@streamist/cli": minor
"@streamist/api": minor
"@streamist/web": minor
---

The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.
