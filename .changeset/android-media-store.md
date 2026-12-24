---
"@streamist/native": minor
---

On Android, a track is fetched ahead as a whole, so it plays on when the connection is lost for a while, and one that has played recently plays again without a download. Up to 500 MB is kept for this, and signing out removes it. A track that cannot play is now skipped instead of leaving playback stopped. The app needs Android 14 or later.
