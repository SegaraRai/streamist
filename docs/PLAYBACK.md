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

Devices share how to build the queue rather than its entries (`PlaybackQueueSchema`, in
`packages/core/src/shared-queue.ts`): the context, its tracks for a listed context, where it
started, the shuffle seed, and the edits made since, each with the entry that was current and
any seed it needs. Every device replays them with the same seeded randomness and gets the same
entries with the same ids; a device that already built the queue replays only the new edits.
The current entry is shared by id and by track; the track wins when a library change moved the
entries. Beside the queue the state has `playing`, `positionMs`, `repeat` and `shuffled`.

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

- One account has one durable session. Every connected page follows it even while paused or
  without a player. IndexedDB holds a local fallback and device preferences.
- The hub sends playback commands to the connection playing audio, including across tabs.
  Starting while paused or disconnected selects the requesting playable connection. Explicit
  transfers select a device. Each ownership change advances a generation so late reports from
  a previous grant cannot overwrite the session.
- The session retains the last 50 successful track starts. A resume, transfer or reconnect
  continues the same play. Home shows the current track followed by distinct recent tracks,
  resolved against the active profile both on the server and in the browser.
- Volume is per device and not part of the shared state; a remote's slider leads the device's
  reported volume for a second after it moves, since the device's reports trail it.

## Large contexts

The whole library can hold tens of thousands of tracks, more than a state message
(`LIMITS.playbackMessageBytes`) or a command can carry. So a context is one of two kinds:

- **Listed contexts** (an album, a playlist, search results, any other selection) carry their
  track ids, at most `LIMITS.playlistTracks`.
- **Referenced contexts** (the whole library, an artist) carry only their kind and id. Every
  device builds the tracks from the library it syncs with `referencedContextTrackIds`: by album,
  disc and track, then id, an order that is total and independent of locale. The library's
  track list uses the same order, so the list on screen is the context.

A referenced context keeps the tracks it had when it started: tracks added later do not join it,
and tracks deleted later are skipped when their turn comes. A remote starts one with
`playContext`, naming the context, the index of the track and the track itself.

The CLI (`streamist playback queue`) and agents (`get_playback_queue`) read the queue a page at
a time from `GET /api/playback/queue`, from the current entry on unless they give an offset. The
server builds it as a device would, from the caller's library, and lists each entry's index,
entry id and track; the entry ids are what `skipToEntry`, `removeEntries` and `moveEntry` take.

A queue keeps at most `MAX_QUEUE_OPS` edits and `LIMITS.playlistTracks` queued tracks. Past them
edits are dropped until a new context starts; when the queue ends with no room to record that,
the context starts afresh without its edits.

## References

- Spotify, "How does the Play Queue work?": the user queue plays before the context and is not
  shuffled.
- Android Media3 playlists: shuffle is a precomputed order over stable indices; removing the
  current item plays its successor.
- Apple Music "Playing Next": reports of shuffle and "Play Next" interfering are a reason to keep
  user entries apart from the shuffled order.
