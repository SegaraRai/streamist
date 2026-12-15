---
"@streamist/api": minor
"@streamist/core": minor
"@streamist/web": patch
---

Instances can import a whole music library from a tool their owner writes, in Streamist's own data model: tracks with their audio analyses, source file tags, images and playlists, in batches applied whole or not at all and checked as edits are. See docs/IMPORT.md. The import endpoint moved to `/internal/import/users/<userId>/library`, and `/internal/import/users/<username>` finds an account's ID. The library repair check in Settings works again; it always failed before.
