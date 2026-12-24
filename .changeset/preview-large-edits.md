---
"@streamist/api": minor
"@streamist/web": minor
"@streamist/native": minor
"@streamist/cli": minor
"@streamist/core": minor
---

See what an album merge or an edit of many tracks would do before it happens. In the CLI, `streamist track batch-update` and `streamist album merge` take `--dry-run`, and `album merge` shows the same summary before it asks. It names what would be lost too, such as discs whose number is taken and artists that nothing credits any more. If the library changes while you decide, the merge stops instead of going ahead.

Agents get the same with the tools `preview_batch_update` and `preview_album_merge`. They must preview an album merge before they can make it, as with artists.

A managed profile can no longer preview artist merges, which showed names that it hides. It never could make them.
