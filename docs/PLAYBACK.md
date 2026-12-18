# Playback model

How the queue behaves on every device. The model is `packages/core/src/play-queue.ts`; the web
player and the preview hub apply commands through it, and its tests state the rules below.

## Concepts

- **Context**: what playback was started from: an album, artist, playlist, tag, search result,
  the library, or an ad-hoc selection (`PlaybackContext`). Its tracks are a snapshot taken when
  playback started, not a live view.
- **Entry**: one occurrence of a track in the queue, with an id of its own. The same track may be
  queued several times; every command names entries, never track ids or positions, so a remote
  whose view lags never hits a neighbour: an entry that is gone makes the command a no-op.
- **Queue**: the entries in playing order. Entries that already played stay before the current
  one, so Previous walks back through what played.
- **User entries** ("Play next", "Add to queue"): they play before the rest of the context and
  are never shuffled. When the queue starts over, the ones that played are dropped.
- **Natural order**: the context entries in the context's own order, kept so that shuffle can be
  undone.

The shared state (`PlaybackQueueSchema`) is compact parallel arrays: `trackIds` and `entryIds` in
playing order, the `user` entry ids, the `natural` order, the `current` index, `nextId` and the
`context`; beside it `playing`, `positionMs`, `repeat` and `shuffled`.

## Starting playback

- Playing track _k_ of a list makes the list the queue with entry _k_ current; _k+1, k+2, …_
  follow, and the tracks before _k_ count as played. With repeat all, after the last track it
  wraps to the first.
- With shuffle on, the clicked track plays first and the rest follow in a random order. "Shuffle
  play" starts at a random track.
- Starting a new context replaces the whole queue, user entries included.
- Clicking an entry in the queue view plays it without changing the order.

## Next, previous, end of track

- Next plays the following entry. Repeat one replays the track only at its natural end; Next
  pressed by the user still moves on.
- Previous restarts the track after 3 s of it, and otherwise plays the entry before; at the first
  entry it restarts the track.
- A track that the library lost, that has no audio, or that fails to load or play is skipped.
  After 3 failures in a row playback stops with an error.

### End of the queue

With repeat off, after the last entry ends the queue starts over: the first entry becomes
current, loaded and paused at 0, and play plays the context again. Play is never a no-op.
With repeat all it plays on from the first entry. Either way a shuffled queue gets a new order
that does not start with the track that just ended.

## Shuffle

- Turning shuffle on shuffles the context entries still to come. Played entries and upcoming user
  entries keep their place; upcoming user entries stay first.
- Turning it off puts the upcoming context entries back in natural order, starting after the
  current track's place in it and wrapping around to the tracks before it.

## Editing the queue

- "Play next" inserts right after the current entry; "Add to queue" after the user entries already
  waiting there. A track already queued is queued again.
- Removing the current entry plays its successor if playback was playing, and otherwise waits
  paused on it.
- Moving an entry changes the playing order only, never the natural order.
- Clearing removes everything after the current entry.

## Library changes during playback

- The current track and the queue view read tracks from the library as it is now, so a changed
  title or artwork shows at once.
- Entries whose track the library no longer has stay in the shared queue, are hidden from the
  queue view, and are skipped when their turn comes.

## Persistence and devices

- The queue, repeat and shuffle are saved locally and on the hub, so a reload or another device
  resumes exactly, including user entries and the shuffled order.
- Only the playing device changes the state; remotes send commands naming entries.
- Volume is per device and not part of the shared state; a remote's slider leads the device's
  reported volume for a second after it moves, since the device's reports trail it.

## Large contexts (not implemented yet)

Today every context is listed, bounded by `LIMITS.playlistTracks`.


A library-wide context can hold tens of thousands of tracks, more than a list of track ids can
carry in a state message (`LIMITS.playbackMessageBytes`) or a command. So a context is one of two
kinds:

- **Listed contexts** (an ad-hoc selection, search results, an album, a playlist) carry their
  track ids, bounded by `LIMITS.playlistTracks`.
- **Referenced contexts** (the library, a tag, an artist, any sorted or filtered library view)
  carry only a reference: kind, id, sort and filter. Every device and the server build the same
  track list from the synced library with a shared core function; the sort must be total
  (ties broken by track id) so every device gets the same order.

The shared state of a referenced context is small:

```text
context: { kind, id | null, sort, filter }
naturalCurrent: { index, trackId }     // position in the natural order
shuffleSeed: number | null             // the shuffled order is a seeded permutation
edits: { removed: entryId[], moved: …, userQueue: Entry[] }
history: entryId[]                     // bounded
```

- The list is snapshotted at start: a referenced context keeps the tracks it had when playback
  started, in that order. Tracks added later do not join it; tracks deleted later are skipped.
  Devices keep the snapshot as the ordered id list they built (not shared), and a device that
  joins later rebuilds it from the reference plus the library revision recorded at start, or
  falls back to the current library with the current track located by `trackId`.
- The current position is kept both as an index and as a track id; when they disagree after a
  library change, the track id wins.
- Entry ids of a referenced context are derived from the natural index, so edits can name them
  without listing the context.
- The CLI and MCP render the queue through the same core function on the server.

A listed context larger than the limit keeps a window around the starting track; in practice the
large cases are referenced contexts.

## References

- Spotify, "How does the Play Queue work?": the user queue plays before the context and is not
  shuffled.
- Android Media3 playlists: shuffle is a precomputed order over stable indices; removing the
  current item plays its successor.
- Apple Music "Playing Next": reports of shuffle and "Play Next" interfering are a reason to keep
  user entries apart from the shuffled order.
