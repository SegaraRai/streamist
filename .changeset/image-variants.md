---
"@streamist/api": patch
"@streamist/web": patch
"@streamist/native": patch
---

Small images are no longer stored several times at the same size, and deleting an image also deletes its uploaded original. The image manager accepts several files at once, waits longer for large images, and loads sharp previews on phones. Pages no longer report blocked inline handlers for images.
