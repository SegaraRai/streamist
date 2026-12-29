---
"@streamist/api": patch
"@streamist/web": patch
"@streamist/native": patch
---

Merging an album while files for it are still being uploaded or converted no longer brings the merged album back with the files that finish later. Tracks, images and attachments go to the album that was kept, whose title and artwork stay as they are. Images added to an artist that is merged meanwhile go to the other artist too, instead of failing.
