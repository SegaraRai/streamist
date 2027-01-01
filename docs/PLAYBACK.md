# Playback model

This document specifies how the playback queue behaves across all devices. The queue model is
implemented in `packages/core/src/playback/play-queue.ts`; both the web player and the preview hub
apply commands through it, and its unit tests enforce the rules below.

The core player is `PlayerCore` (`packages/player`), which manages the queue, audio backend, hub
connection, and play history. It accesses host-specific capabilities through `PlayerEnvironment`,
so it has no dependency on a browser page or Svelte. `PlayerState`
(`apps/web/src/lib/playback/player`) wraps it for web pages with UI-specific state. The player
stores its state in reactive cells provided by the host environment: web pages supply Svelte
reactive cells, while the native host supplies plain value cells.

## Concepts

- **Context**: the source from which playback was started: an album, artist, playlist, tag, search
  result, the full library, or an ad-hoc selection (`PlaybackContext`). Its track list is a
  snapshot captured when playback started, not a live view.
- **Entry**: a single occurrence of a track in the queue, identified by its own entry ID. Because
  the same track may appear multiple times, every command targets queue entry IDs rather than
  track IDs or indices. This prevents a remote with a stale view from affecting an adjacent entry:
  targeting a removed entry is a no-op.
- **Queue**: entries in playback order. Already-played entries remain before the current entry so
  Previous steps backward through played tracks.
- **User entries** ("Play next", "Add to queue"): play before the remaining context entries and
  are never shuffled. When the queue restarts from the beginning, already-played user entries are
  dropped.
- **Natural order**: the context entries in their original unshuffled order, retained so disabling
  shuffle can restore them.

Devices synchronize the instructions to build the queue rather than the full entry list
(`PlaybackQueueSchema` in `packages/core/src/playback/shared-queue.ts`): the context, the track
list (for listed contexts), the starting point, the shuffle seed, and subsequent queue edits (each
recording the current entry at the time and any required seed). Every device replays these
operations using the same seeded PRNG to produce identical entries and entry IDs; a device that
has already built the queue only replays newly arrived edits. The current entry is identified by
both entry ID and track ID; if a library change shifts entries, the track ID takes precedence.
Alongside the queue, shared state includes `playing`, `positionMs`, `repeat`, and `shuffled`.

## Starting playback

- Playing track _k_ of a list builds the queue from that list with entry _k_ current;
  _k+1, k+2, …_ follow, and tracks before _k_ are treated as already played. With repeat all
  enabled, playback wraps from the last track back to the first.
- Lists that only gather tracks play the clicked track within its album instead, with the album as
  the context: search results, recently played tracks on the home page, and the player's history.
  The other tracks of such a list are no reason to play them next. A track without an album plays
  alone. "Your tracks" on the home page shows the first tracks of the full library, so it plays the
  library.
- With shuffle on, the clicked track plays first and the rest follow in a random order. "Shuffle
  play" starts at a random track.
- Starting a new context replaces the whole queue, user entries included.
- Clicking an entry in the queue view plays it without changing the order.
- The play button of an album, artist, playlist or the full library, on its page and its card,
  compares the queue's context with what it stands for (`stateOf`). If they match, it pauses or
  resumes the queue, also while a user entry plays; otherwise it plays from the start. "Play" in the
  menu always plays from the start.
- Pressing Play in the player when nothing was playing plays the full library.

## Next, previous, end of track

- Repeat one replays the current entry when it ends naturally without advancing the queue. Manual
  skips—via Next, selecting another entry, or Previous when it moves to an earlier track—switch
  back to repeat all. Turning repeat off leaves the rest of the queue and its order unchanged.
- Up next displays the entries that will play on forward progression. With repeat enabled, it
  wraps into the next pass up to the current track (or the first already-displayed entry),
  excluding already-played user-queued tracks. Swipe previews use the same list.
- Tracks deleted from the library, lacking audio, or failing to load or play are skipped
  automatically. After 3 consecutive failures, playback stops with an error.

### Going back

Previous does the first of these that applies:

1. Past 3 seconds, it restarts the current track. Swiping back skips this step (`restart: false`).
2. If the queue has an entry before the current one, it moves to that entry.
3. If the last recorded edit is the wrap that started this pass (`rewind`), it takes the wrap back
   and moves to the last entry of the pass before, whether or not repeat is on. No other edit is
   ever removed from the record.
4. While repeating, it moves to the last entry of the queue. User entries still to come move behind
   that entry (`wrapBack`), so that they still play.
5. Otherwise, or when the queue has no other entry to go to, it restarts the current track.

For example, after playing A to E once and going on to B in the second pass:

```text
first pass    A  B  C  D  E
second pass   A  B
Previous      B → A → E (first pass) → D (first pass)
```

- Step 3 works however far the pass has played, and again at the start of each earlier pass. With
  shuffle on, each pass has the order it had before, and going forward again leads to the same next
  pass.
- It reaches back only to the last edit, such as queueing, removing or moving an entry, or switching
  shuffle. After an edit in the current pass, the first entry leads to step 4 or 5 instead.
- Previous follows the order of the queue, not the order in which tracks were heard. If B plays with
  repeat all on and the user picks A from the next pass in Up next, Previous leads to E, the end of
  the pass before, not to B.

### From one track to the next

The player pre-queues the next track with its audio backend (`setNext`) and updates that
reservation whenever the queue, repeat mode, shuffle mode, settings, or library change the next
track. When the current track ends, the backend transitions seamlessly into the reserved track
and emits an `"advanced"` event; the player advances its queue state without reloading. Nothing is
reserved after the last entry when repeat is off, or when the device's "Gapless playback" setting
is disabled. Unreservable tracks (such as tracks without audio) and tracks that failed pre-loading
are loaded when the current track ends.

- **Browsers** append consecutive tracks onto a single timeline using Media Source Extensions
  (`packages/client/src/html-playback.ts`). Files over 16 MB, non-WebM Opus files, and browsers
  without MSE support (such as Safari on iOS) fall back to direct URL playback, which introduces a
  brief gap between tracks.
- **Windows** plays a `MediaPlaybackList`, which leaves about 4 ms of silence.
- **Android** plays an ExoPlayer playlist.

Separately, native apps prefetch the next three tracks during playback—or only the next one on
mobile data (`prefetch`)—even when gapless playback is off. Tracks are downloaded sequentially
whenever neither the current nor reserved track is using the network, and remain cached on the
device once downloaded. Tracks larger than 32 MB are not prefetched.

### End of the queue

With repeat off, finishing the last entry resets the queue: the first entry becomes current,
loaded and paused at position 0, so pressing Play replays the context from the start (Play is
never a no-op). With repeat all enabled, playback continues immediately from the first entry. In
both cases, a shuffled queue generates a new shuffle order that does not begin with the track that
just finished.

## Shuffle

- Turning shuffle on shuffles the context entries still to come. When at least two entries remain,
  a shuffle that happens to land on the same order is rotated so the order visibly changes. Played
  entries and upcoming user entries keep their place; upcoming user entries stay first.
- Turning it off puts the upcoming context entries back in natural order, starting after the
  current track's place in it and wrapping around to the tracks before it.

## Loudness

The "Volume normalization" setting is per-device and disabled by default. It attenuates tracks
down to −14 LUFS and never applies positive gain (since player volume caps at 1.0); quieter
tracks play unadjusted (`playbackGain`). In album mode, all tracks on an album share the album's
attenuation to preserve relative mastering dynamics. Auto mode uses album gain when playing in
album order (an unshuffled album, artist, or library context) and track gain otherwise.
Normalization gain is attached to the media item so it switches atomically with the track and is
independent of the user-facing volume slider and remote volume display.

## Editing the queue

- "Play next" inserts right after the current entry; "Add to queue" after the user entries already
  waiting there. A track already queued is queued again.
- Removing the current entry plays its successor if playback was playing, and otherwise waits
  paused on it.
- Moving an entry changes the playing order only, never the natural order.
- Clearing removes everything after the current entry.

## Library changes during playback

- The current track and queue view resolve track metadata from the live library, so edited titles
  or artwork appear immediately.
- Entries whose tracks were deleted from the library remain in the shared queue, are hidden from
  the queue view, and are skipped when reached.

## Persistence and devices

- Each profile of an account shares one durable playback session across all its connected pages,
  even while paused or when no device is actively playing. IndexedDB, or SQLite in the native
  apps, keeps an offline fallback copy of the queue.
- The hub routes playback commands to whichever connection currently owns audio output, including
  across browser tabs. A paused player retains ownership for 15 minutes (`PAUSED_PLAYER_MILLIS`):
  starting playback on any client (including a new track) plays on that paused player, matching
  Spotify Connect (which deactivates a paused device after ~10 minutes). After 15 minutes the
  session becomes `dormant`: other devices stop displaying that player as active, though it can
  still resume locally at any time. While dormant—or when no player is connected—any user action
  on a tab or device (even skipping or editing the queue) claims playback for that device.
  Explicit device transfers move playback to the target device and reset the 15-minute timer if it
  arrives paused. Every ownership change increments a generation counter so delayed state reports
  from a previous player cannot overwrite the session.
- Losing the hub connection does not interrupt the active player: it continues playing locally and
  responds to local controls. Upon reconnecting, it retains the player role and reports its
  current state unless another device has started playing in the meantime, in which case it stops
  and mirrors that device. If it paused while disconnected, its position is preserved unless
  another device played since. Reclaiming playback includes the last known session generation,
  which the hub rejects if another device has already taken over. A player that fails to reconnect
  within 15 seconds (`RECONNECT_GRACE_MILLIS`) is marked paused at its last known position. Remote
  devices mirroring that player show it as stopped while disconnected from the hub. The active
  player also applies commands from its own UI immediately without waiting for a hub round-trip,
  since a dead WebSocket can take up to 40 seconds to detect.
- On Android, a headset button can resume playback after the app process has been killed, without
  contacting the hub first. The app claims playback for the device and resumes its last local
  queue; if another device is already playing when it reconnects, local playback stops.
- The session keeps the last 50 successful track starts; resuming, transferring, or reconnecting
  does not record a duplicate play. Home lists the current track followed by distinct recent
  tracks, resolved against the active profile on both the server and the browser.
- Server-rendered pages include an initial player snapshot (`PlayerView`): the server queries the
  hub, builds the queue the same way a client does, and sends the entries surrounding the current
  entry along with their track metadata (for pages that only loaded a partial library). The page
  displays this snapshot until it connects to the hub, queuing any user actions until then, and
  never mutates, persists, or plays from it directly. If the hub is unreachable, the page discards
  the snapshot and restores the device's last local queue.
- OS media controls (media keys, lock screen, notifications, and the Windows taskbar) control the
  same playback session. When the local device is the active player, native apps apply play,
  pause, and seek immediately without waiting for the hub, then report the updated state. When
  another device is playing (`forwardControls`), OS controls display that device's track and
  forward commands through the hub. Where the OS cannot display remote track metadata (such as in
  a browser or when the track is not yet loaded locally), it shows the local device's track as
  paused: pressing Play toggles playback on the remote device, and seeking is a no-op. Previous is
  always handled by the active player, as is Next unless the Android app already has the next
  track queued.
- Volume is per device and excluded from shared playback state; a remote's volume slider ignores
  incoming volume reports for one second after user adjustment so lagging device updates do not
  cause jitter.

## In the native apps

In native apps, the player runs inside the native host process rather than inside a web page. It
uses the same `PlayerCore` as the browser with a host-specific `PlayerEnvironment`, bundled as a
standalone script (`packages/player/src/host`) and executed by fetchlet in a long-lived session
(`playback/session`). The host supplies the native audio player, API client, hub WebSocket, and
SQLite storage for the cached library, last queue, and pending play history.

- **Web pages act as remotes to the host.** A page sends user actions and mirrors state updates
  from the host (`HostLink`), just as a page mirrors another device, so reloading or navigating
  away does not interrupt playback. The host omits unchanged queues from updates and only sends
  position updates when the page's estimate would drift by more than 0.5 seconds.
- **The player is bound to the most recently opened account and profile.** Opening a different
  account or profile pauses playback, reports the paused state to the hub, and then disconnects
  (preventing the hub from waiting out the reconnect grace period). Play history is recorded under
  the account that played the track. The player then joins the new hub and mirrors its state
  without auto-playing. Selecting or signing into an account changes nothing until a page for that
  account opens.
- **No reactive effects run in the host.** After each event, `follow` explicitly pushes state
  changes to the native player.
- **Low memory footprint.** Loading a large library into JS memory would exceed 100 MB, so the
  host script keeps only the track ordering in memory and reads individual track records from
  SQLite on demand.
- **The page owns device settings** and forwards playback-relevant settings to the host. Volume
  can also be changed remotely via the host, which then syncs the updated value back to the page.
- **Background playback on Android.** Closing the UI leaves the player running in the host: tracks
  advance automatically, remote devices can control it, and play history continues to sync. The
  host persists the last opening parameters (`opening`) so a headset button can restart playback
  after the process is killed. When no page is open, the host also pulls library updates directly.
- **Close behavior is user-configurable** (`src/closing` in the host, stored there because no page
  may be open). On Android, closing the app either continues playback or stops it (reporting
  paused to the hub and dismissing the notification while still allowing headset resume). On
  Windows, closing the window either exits the app or minimizes it to the notification area. App
  updates and Windows session shutdown always exit the app.
- **OS media controls display the active device**, even when it is a remote device—showing its
  track, position, and device name (plus its volume on Android). The session exposes this as
  `RemotePlayback`, and the host displays it in place of its own player without altering local
  player state. A remote device that has remained paused since app startup is not shown.
- **Android output switcher integration (`OutputDevices`).** Other devices on the account appear
  in Android's system media output picker. Selecting a remote device transfers playback to it;
  selecting a local output transfers playback back; stopping a remote device from the picker
  (supported on Android 17+) transfers playback back paused. Because Android derives the displayed
  device name from the selected output route and offers no API to set it directly, the app selects
  the corresponding output route whenever playback moves externally. Android only honors
  programmatic route selection while the app is in the foreground; if a remote device takes over
  while the app is backgrounded, its name is appended beside the artist name until foregrounded
  (which is also the permanent fallback on Windows, where system controls have no device-name
  field).
- **Dismissing the Android notification stops playback** once the app UI is closed: swiping away
  the notification pauses local playback, or stops mirroring remote playback without pausing the
  remote device. The notification reappears when the user reopens the app or starts local playback
  again.
- **Tapping the Android notification opens the album of the track it shows**, also when that track
  plays on another device. The app finds the album at the tap, from the track the system's controls
  show or, after the process has ended, from the one saved for headset resume. A new window starts
  on the album's page; an open one navigates to it. Without an album, the app just opens.

## History

Playback history per profile is stored in the Library Durable Object (`plays`), separate from the
session's 50 recent starts (which only back the player and Home view). History is outside the
synced library model: recording a play does not increment the library revision, and managed
profiles record their own history independently.

- **Each record represents one continuous playback segment** on a single device (`PlaySchema`),
  recording start and end timestamps, elapsed playback duration, stop position, and start/end
  reasons. Segments from a play transferred across devices share the same `playId` (assigned by
  the hub when playback started). A track that never produced audible playback is not recorded.
- **Play and skip thresholds are evaluated at query time.** A play counts if its combined segments
  played for at least half the track's duration or 4 minutes, and is classified as skipped if ended
  via Next before reaching that threshold. Because this rule lives only in the `track_plays` SQL
  view, changing the threshold applies retroactively.
- **The active player records plays** (`PlayRecorder`). Listened duration is accumulated from
  playback position; a jump larger than elapsed wall-clock time is treated as a seek. The device
  checkpoints the in-progress record every 5 seconds under a tab lock and uploads completed
  records in batches directly to the API (bypassing the hub), queuing any that fail to send. If a
  tab crashes or closes unexpectedly, its record ends at the last checkpoint with reason
  `interrupted`.
- **Out-of-order and duplicate delivery.** Devices generate record IDs locally so duplicate
  uploads are deduplicated idempotently, and incremental sync copies follow server arrival order
  (`seq`) rather than play timestamp.
- **Metadata is snapshotted at play time** so history records outlive deleted tracks. Managed
  profiles only see history for tracks currently visible to them; plays of deleted tracks are
  visible only to the owner.
- **Purging history is permanent** and requires `history:purge` (which no OAuth token can hold).
  Purge timestamps are recorded in `play_purges` so offline devices cannot re-upload
  already-purged plays.
- **SQL access for agents and CLI** requires `history:read`. Callers with `history:read` query a
  dedicated sandbox copy (`querySandboxName`); sandboxes created without it contain no play
  records.

## Large contexts

A full library can contain tens of thousands of tracks—too large to fit in a single state message
(`LIMITS.playbackMessageBytes`) or command payload. Contexts are therefore divided into two types:

- **Listed contexts** (albums, playlists, or ad-hoc selections) carry their
  explicit track IDs, capped at `LIMITS.playlistTracks`.
- **Referenced contexts** (the full library or an artist) carry only their kind and ID. Each device
  reconstructs the track list from its synced library using `referencedContextTrackIds` (sorted by
  album, disc, track number, and ID—a total, locale-independent order). The library track list
  uses the same order, matching what is shown on screen.

A referenced context preserves the tracks that existed when playback started: tracks added
afterward are not inserted, and deleted tracks are skipped when reached. A remote starts a
referenced context via `playContext`, specifying the context, the starting index, and the starting
track ID.

The CLI (`streamist playback queue`) and agents (`get_playback_queue`) paginate the queue via
`GET /api/playback/queue`, starting from the current entry unless an offset is given. The server
reconstructs the queue from the caller's library just as a client does, returning each entry's
index, entry ID, and track; `skipToEntry`, `removeEntries`, and `moveEntry` accept those entry
IDs.

A queue retains at most `MAX_QUEUE_OPS` edits and `LIMITS.playlistTracks` queued tracks. Beyond
those limits, further edits are dropped until a new context starts; if the queue ends with no room
to record the restart, the context restarts cleanly without prior edits.

## References

- [Spotify Community on skipping in repeat one](https://community.spotify.com/forum/en/discussion/4761431/spotify-is-changing-back-to-repeat-all-when-i-change-songs-even-though-i-put-it-on-repeat-all):
  skipping manually leaves repeat one and returns to repeat all. Streamist keeps the upcoming
  entries visible while repeat one is active so you can see what a manual skip will play.
- Spotify, "How does the Play Queue work?": the user queue plays before the context and is not
  shuffled.
- Android Media3 playlists: shuffle is a precomputed order over stable indices; removing the
  current item plays its successor.
- Apple Music "Playing Next": reports of shuffle and "Play Next" interfering are a reason to keep
  user entries apart from the shuffled order.
