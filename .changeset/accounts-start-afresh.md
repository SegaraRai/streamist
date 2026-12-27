---
"@streamist/api": minor
---

The accounts database is rebuilt, and no longer keeps a record of every file ever uploaded: one is forgotten a week after its import. Signing out a connected app deletes its tokens at once. Browsers and apps stay signed in, but someone who is signing in or connecting an app while the instance is updated has to start again.
