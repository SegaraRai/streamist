---
"@streamist/web": minor
"@streamist/core": minor
"@streamist/client": minor
"@streamist/cli": minor
"@streamist/api": minor
"@streamist/native": minor
---

The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.
