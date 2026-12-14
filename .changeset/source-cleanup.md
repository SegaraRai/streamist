---
"@streamist/api": patch
"@streamist/web": patch
---

Deleting a track now deletes its uploaded original, together with the CUE sheet and other files uploaded with it once none of them is used. Artwork embedded in an audio file no longer offers that audio file as its original. Failed imports can be discarded from the upload page, and uploads never committed are removed after a week.
