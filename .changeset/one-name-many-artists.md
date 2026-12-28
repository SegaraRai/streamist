---
"@streamist/api": minor
"@streamist/cli": minor
"@streamist/core": minor
"@streamist/web": minor
---

An artist whose name holds several, such as "A feat. B", can be split: its credits are replaced in place by credits of each artist, after a preview that shows every artist line that would change. Use Split on the artist page, `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The browser fills in the artists it finds in the name, such as those joined by "&", "/" or "×" and singers given as "(CV. Actor)". Split is unavailable for an artist that no album or track credits.
