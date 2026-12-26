# Playback model

How the queue behaves on every device. The model is `packages/core/src/playback/play-queue.ts`; the web
player and the preview hub apply commands through it, and its tests state the rules below.

The player itself is `PlayerCore` (`packages/player`): the queue, the audio, the hub and the
history. It asks for whatever depends on where it runs through `PlayerEnvironment`, so it needs
neither a page nor Svelte. `PlayerState` (`apps/web/src/lib/playback/player`) is the player of a
page, with what the page shows. The player keeps its state in cells that its environment makes: a
page's are followed by Svelte, and those of the app's host are plain values.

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
`packages/core/src/playback/shared-queue.ts`): the context, its tracks for a listed context, where it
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

- Repeat one replays the current entry when it finishes on its own, without advancing the queue.
  Skipping manually — with Next, by picking another entry, or with Previous when it moves to an
  earlier track — drops back to repeat all. Turning repeat off leaves the rest of the queue and
  its order untouched.
- Up next shows what will play if you skip forward. When repeat is on, it continues into the next
  pass up to the current track (or the first entry already shown), leaving out user-queued tracks
  that have already played. Swipe previews follow the same list.
- Previous restarts the track after 3 s of it, and otherwise plays the entry before; at the first
  entry it restarts the track.
- A track that the library lost, that has no audio, or that fails to load or play is skipped.
  After 3 failures in a row playback stops with an error.

### From one track to the next

The player reserves what plays next with its backend (`setNext`), and reserves again whenever the
queue, repeat, shuffle, the settings or the library change that. The backend then goes on into it by
itself, without a gap, and says so ("advanced"); the page moves the queue along without loading
anything. Nothing is reserved after the last entry with repeat off, or while the device's setting
"Gapless playback" is off. What cannot be reserved, such as a track without audio, is loaded when
the current one ends, as is any track that failed ahead of its turn.

- **Browsers** append both tracks to one timeline with Media Source Extensions
  (`packages/client/src/html-playback.ts`). Files over 16 MB, files that are not WebM Opus, and
  browsers without it (Safari on iPhone) play from the address, with a short gap between tracks.
- **Windows** plays a `MediaPlaybackList`, which leaves about 4 ms of silence.
- **Android** plays an ExoPlayer playlist.

Apart from that, a native app fetches the next three tracks while music plays, or only the next one
on a mobile connection (`prefetch`), also with gapless playback off. They come one after another
while neither the current nor the reserved track needs the connection, and stay on the device once
they have arrived. A track of more than 32 MB is not fetched ahead.

### End of the queue

With repeat off, after the last entry ends the queue starts over: the first entry becomes
current, loaded and paused at 0, and play plays the context again. Play is never a no-op.
With repeat all it plays on from the first entry. Either way a shuffled queue gets a new order
that does not start with the track that just ended.

## Shuffle

- Turning shuffle on shuffles the context entries still to come. When at least two entries remain,
  a shuffle that happens to land on the same order is rotated so the order visibly changes. Played
  entries and upcoming user entries keep their place; upcoming user entries stay first.
- Turning it off puts the upcoming context entries back in natural order, starting after the
  current track's place in it and wrapping around to the tracks before it.

## Loudness

The setting "Volume normalization" belongs to the device and is off by default. It turns tracks down
to −14 LUFS and never up, since a player's volume ends at 1: quieter tracks stay as they are
(`playbackGain`). By album, every track is turned down as much as its album, which keeps the
differences it was mastered with. Auto does that while entries play in album order, which is an
album, an artist or the library without shuffle, and goes by track otherwise. The gain travels with
the media, so that it changes together with the track, and is no part of the volume that the slider
and other devices show.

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

- Each profile of an account shares one durable playback session across all its connected pages,
  even while paused or when no device is actively playing. IndexedDB, or SQLite in the native
  apps, keeps an offline fallback copy of the queue.
- The hub routes playback commands to whichever connection currently owns audio, including across
  browser tabs. A paused player keeps playback for 15 minutes (`PAUSED_PLAYER_MILLIS`): starting
  playback anywhere, a new track included, plays there, as with Spotify Connect, whose paused
  device stops being active after about 10 minutes. After that the session is `dormant`: other
  devices no longer name that player, as this would promise that the music comes from there, though
  it can still go on by itself at once. Then, or with no player connected, whatever the user does
  on a tab or device, even a skip or a change of the queue, moves playback to it. Explicit
  transfers move playback to the chosen device and restart the 15 minutes when it arrives paused.
  Every ownership change increments a generation counter so delayed reports from a previous player
  cannot overwrite the session.
- Losing the hub does not stop the player: it plays on by itself, and its controls act here. Back
  at the hub, it goes on as the player and reports what it has. Only if another device plays by
  then does it stop and show that one. If it was paused meanwhile, its place counts unless another
  device has played since. It asks for playback on the session it knows, and the hub refuses if
  that has changed, so a device that starts in that moment keeps playing. A player that does not
  come back within 15 seconds (`RECONNECT_GRACE_MILLIS`) is paused where it was lost. A device that
  mirrors another one shows it as stopped while the hub is away. The player also obeys its own page
  at once, without the hub, as a connection can be dead for 40 seconds before anyone notices.
- A headset can resume music on Android after the app has ended, without the hub. The app then takes
  playback for this device and goes on, with the queue it had here last, unless another device
  plays: then the music here stops.
- The session keeps the last 50 successful track starts; resuming, transferring, or reconnecting
  does not record a duplicate play. Home lists the current track followed by distinct recent
  tracks, resolved against the active profile on both the server and the browser.
- A page comes with what the player shows (`PlayerView`): the server asks the hub, builds the queue
  as a device does and sends the entries around the current one, with their tracks where the page
  has only a part of the library. The page shows it until it has joined the hub, and holds what the
  user does until then. It never edits, saves or plays it. If the hub cannot be reached, the page
  drops it and restores the queue this device had last.
- The system's controls (media keys, the lock screen, the notification, the Windows taskbar) steer
  the same playback. While this device plays, a native app obeys play, pause and seek at once,
  without the hub, and the player then reports the change. While another device plays
  (`forwardControls`), they show its track and send it what they are asked for, through the hub.
  Where the system cannot show that track, as in a browser or while its data is missing here, it
  shows this device's own, paused: its play button then both starts and stops the other device, and
  a seek does nothing. Previous is always the player's to decide, and so is Next unless an Android
  app already holds the track that follows.
- Volume is per device and not part of the shared state; a remote's slider leads the device's
  reported volume for a second after it moves, since the device's reports trail it.

## In the native apps

The player of a native app runs in its host, so that it does not depend on a page. It is the player
of a browser page (`PlayerCore`) with another environment, built as a script of its own
(`packages/player/src/host`) and run by fetchlet in a single call that lasts as long as the app
(`playback/session` in the host). The host gives it the native player, the API, the connection to the
hub and what it keeps in SQLite: the library, the last queue and the history that waits.

- **A page is a remote of its host.** It sends what the user does and mirrors what the host tells it
  (`HostLink`), just as a page mirrors another device, so reloading or leaving it does not touch the
  music. The host leaves out a queue that has not changed, and tells a position only when the page
  would be off by more than half a second.
- **The player belongs to the account and profile opened last.** Opening another stops the music,
  reports it to the hub as paused and only then leaves that hub, which would otherwise wait for the
  device and count on. The history goes to the account that played. The player then joins the
  other hub and shows what it has; it never starts by itself. Choosing an account or signing in to
  one changes nothing until a page of it opens.
- **Nothing runs effects in the host.** `follow` tells the native player what changed, after every
  event.
- **It holds few tracks.** A large library whole would take over 100 MB, so the script has only what
  orders the tracks and reads a track from SQLite when its turn comes.
- **The page keeps the device's settings** and tells the host those that playback goes by. The
  volume can also change in the host, by another device, which then tells the page.
- **On Android it goes on without a page.** Closing the app leaves the player as it is: tracks follow
  each other, other devices control it, and the history is sent. The host remembers what the last
  page opened the player with (`opening`), so that it can start over without one when a headset
  resumes music after the process ended. Without a page it also pulls library changes itself, which
  the page does otherwise.
- **What closing the app does is the user's choice** (`src/closing` in the host, which keeps it as no
  page may be there). On Android the music plays on, or it stops: the hub hears that it is paused,
  the notification goes, and a headset can still resume it. On Windows the window closes and ends the
  app, or it is only hidden and the app stays in the notification area. An update and the end of the
  Windows session end the app either way.
- **The system's controls show the device that plays**, even when that is another one: its track,
  position and name, with the device's volume on Android. The session describes it (`RemotePlayback`); the host shows it in place of its own
  player, which stays as it is. A device that has only stood paused since this app started is not
  shown, as nobody asked for it.
- **On Android the account's other devices are outputs of music** (`OutputDevices`), listed where the
  media controls name the output. Choosing one sends playback there, and choosing an output of this
  device brings it back. Stopping the device there, as Android 17 offers, brings it back paused. The controls also take the name of the device that plays from there, so the
  app chooses its output itself when playback moved by other means; no permission to name it
  directly is given to apps. The system only listens to that while the app is in front. A device
  that takes over behind it stands beside the artist until then, as it always does on Windows, whose
  controls have no place for it.
- **The notification of Android is the way to stop the music** once the app is closed, so dismissing
  it pauses what plays here. What another device plays goes on, and is only not shown any more. The
  notification comes back when the user returns to the app, or when music plays here again.

## History

What a profile played is kept in the library's Durable Object (`plays`), apart from the 50 recent
starts of the session, which only serve the player and Home. It is not part of the library:
recording a play makes no new revision, and managed profiles record too, each for itself.

- **A record is one stretch** of playing a track on one device (`PlaySchema`). It says when it
  began and ended, how long the track sounded, where it stopped, and why it began and ended.
  Stretches of a play that moved between devices share a `playId`, the ID the hub knows the start
  by. A track that never sounded leaves no record.
- **What counts is decided when reading.** A play counts when its stretches together sounded for
  half of the track or for 4 minutes, and it was skipped when it was left with Next before that.
  Only the `track_plays` view knows the rule, so it can change for the past as well.
- **The device that plays records** (`PlayRecorder`). Time listened adds up from the position: a
  jump further than the clock went is a seek. The device saves the record every 5 seconds while the
  play lasts, under a lock of its tab, and sends it once it ended, in batches and without the hub;
  what cannot be sent waits. A record whose tab is gone ends where it was saved last, as
  `interrupted`.
- **Records arrive late and more than once.** The device mints their IDs, so a repeated one is
  kept once, and copies follow the order of arrival (`seq`), not the time played.
- **Names are kept as they were**, since a record outlives its track. A managed profile sees only
  plays of tracks that it can see now, so the plays of deleted tracks are the owner's alone.
- **Erasing is final** and takes `history:purge`, which no token carries. The erased time is
  remembered (`play_purges`), so that a device which was offline does not bring it back.
- **Agents and the CLI read it with SQL**, given `history:read`. Callers with it query a copy of
  their own (`querySandboxName`); the copy that others query holds no plays at all.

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

- [Spotify Community on skipping in repeat one](https://community.spotify.com/forum/en/discussion/4761431/spotify-is-changing-back-to-repeat-all-when-i-change-songs-even-though-i-put-it-on-repeat-all):
  skipping manually leaves repeat one and returns to repeat all. Streamist keeps the upcoming
  entries visible while repeat one is active so you can see what a manual skip will play.
- Spotify, "How does the Play Queue work?": the user queue plays before the context and is not
  shuffled.
- Android Media3 playlists: shuffle is a precomputed order over stable indices; removing the
  current item plays its successor.
- Apple Music "Playing Next": reports of shuffle and "Play Next" interfering are a reason to keep
  user entries apart from the shuffled order.
