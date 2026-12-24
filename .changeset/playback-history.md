---
"@streamist/api": minor
"@streamist/web": minor
"@streamist/native": minor
"@streamist/cli": minor
"@streamist/core": minor
---

Streamist remembers what you played: every play on every device, with when it was and how long you listened, also while offline. The new Playback history page, linked from Settings and from the player's recent activity, lists it and erases one play, a period or everything. Each profile has a history of its own, and it keeps a track's name after the track is deleted.

Agents and the CLI can query it as the SQL tables `plays` and `track_plays`, with play counts, skips and when a track was last played, if you allow them to see your playback history when they connect. Those connected already do not see it until they connect again. Erasing takes a browser signed in to Streamist.
