---
"@streamist/web": patch
"@streamist/native": patch
---

The menu of the playing track, and the dialogs opened from it, keep their track when the next one starts. Before, they switched to the track that had started: saving an edit wrote the title, lyrics and the rest to it, and adding to a playlist or deleting acted on it. When an agent asks for confirmation while the full player is open, its buttons can be pressed.
