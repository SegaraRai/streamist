# @streamist/api

## 0.3.0

### Minor Changes

- Measure a 96-bin linear long-term frequency spectrum and effective cutoff frequency (`streamist-audio-analysis/2`) on decoded audio sources, and extend library repair to backfill missing image placeholders, source technical info, and updated audio analysis without re-encoding media variants.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- Exporting an encoded image now uses its largest rendered rendition instead of the 640 px preview. Offline storage now lets each device choose its saved audio quality (96 kbps or 192 kbps) and maximum artwork width (640, 960, or 1600 px), avoiding caching 2560/4096 px images offline.

- Credits now support editing and preserving per-credit display names (`creditedAs`): the credit editor exposes a "Credited as" field, playback views show `creditedAs`, and merging artists keeps the source artist's name as `creditedAs` by default (with an option to turn it off in the UI, CLI, and MCP). Artists can now edit their aliases in the UI, and imports match unique aliases against existing artists while keeping the tag's wording in `creditedAs`. Merged albums and artists also record redirects so old album and artist URLs redirect to the target.

- Track details show the CUE sheet a track was cut from, with a button to export it, and the image viewer and image manager show the original image's file name and size. The public library now carries the CUE sheet of a track's source file and an image's own source file.

- Artist pages now separate Albums, Appears on, Tracks, and Credits (with role labels), and playing an artist plays their albums and performing tracks without non-performing credits. Track details open in a read-only panel with linked credits, album, release date, tags, comment, and lyrics, with an Edit button to switch to the form. Album pages show non-performing album credits beneath the hero.

- Ingesting and refreshing media now records original technical metadata on source files: audio codec, lossless flag, sample rate, bit depth, channels, and bitrate; and image original dimensions (uncapped), format, bit depth, color format, color space, and alpha. Image management displays original resolution and specs, and Track Details shows original audio specs.

- Images are now rendered at 80, 160, 320, 640, 960, 1600, 2560 and 4096 pixels wide, so every screen gets a size close to what it shows. Repairing the library (`streamist library repair`, or the `repair_library` tool) renders images of the old sizes again from their originals on the server and deletes the old files; check reports how many are left.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Add library check and repair UI in Settings (with live progress, persisted last-check summary, and local repair on Windows native), weekly scheduled dry-run library checks, a "Reload library" cache reset button in Settings, and automatic recovery when the native `offline.db` SQLite database is corrupt.

- Agents can answer questions about the library with one read-only SQL query through the new `query_library` tool (its tables come from `get_library_schema`), and so can you with `streamist library query`. Queries read tables of tracks, albums, artists, credits, tags and playlists that hold only what your profile shows, kept apart from the library so that a slow query cannot hold up playback or sync.

- Support running library repair metadata backfills and image refreshes locally via `streamist library repair --local` using `streamist-transcoder local` against signed R2 URLs instead of Cloudflare Containers.

- A managed profile now only views the library: the server refuses edits, deletions, playlists, profile changes, trash restores, repairs, job actions and uploads made through it, and the web app no longer offers to create playlists or import music there. Each browser page keeps the profile it opened with, so switching profiles in another tab no longer moves its requests, and an upload finishes in the profile it started in.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- Audio variants now expose their variant id and bitrateKbps, Track.audioUrl is replaced by shared variant selection helpers, and Track.sourceFile shares the core PublicSourceFile type. Track Details displays each variant's bitrate when recorded.

- Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

- Artwork objects now carry their image id and structured renditions (src, width, height) instead of a fixed default src or srcset string, so artist hero backgrounds, exports, offline storage, and media sessions each pick the right size directly.

### Patch Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- Importing an album without a CUE sheet gives the same album whichever file finishes first. Its title, artist and release date come from the tags of all its tracks, so artwork that finishes first no longer leaves the album titled after a file and credited to Unknown Artist, and a compilation without an album artist is credited to Various Artists.

- Limit concurrent cloud imports and repairs per account and automatically recover stalled transforms.

- Instances no longer serve `/.well-known/assetlinks.json` or the Android App Link sign-in page: the Android app returns from sign-in through its own scheme, which works with any instance. `STREAMIST_ANDROID_PACKAGE` and `STREAMIST_ANDROID_CERT_SHA256` are no longer read.

- Record effective PCM bit depth and stereo phase correlation in audio analysis, and capture raw source tags during inspect-only audio metadata backfills.

- Importing many files at once no longer fails some of them because the transcoder was busy: files wait for their turn, and up to four are transcoded at a time.

- Checking or repairing a library while files are being imported no longer mistakes a file that finished during the check for one that is missing its tracks, and no longer converts it again.

- Checking or repairing a library of thousands of tracks no longer fails with an internal error after half a minute.

- Checking a library takes far less work for each imported file: what a file made is recorded when it finishes, and the check looks that up instead of reading every import again. Files imported earlier are recorded during the first few checks.

- The daily backup is now written. It used to fail on every instance before writing anything, because it tried to copy a table of Cloudflare's own that D1 does not let a Worker read.

- Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.

- Removing an import that a computer is still converting also deletes what that computer uploads for it afterwards, once its upload links have expired, instead of leaving those files in storage.

- The transcoder moves to Containers managed by a Durable Object, because Cloudflare deprecated the scheduling it used before. The first deployment creates the application `<prefix>-transcoder-v2` and prints the command that deletes the old one.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- Importing a CUE sheet with an empty value such as `PERFORMER ""` no longer fails with a server error. The empty value counts as missing, so the track takes the album's performer.

- The page of an album, an artist or a playlist loads faster in a large library: the server reads only the files and loudness of what the page shows.

- Open pages ask the server less often while a library is being imported, and back off when it refuses or fails to answer. An account may now make 500,000 requests a day instead of 50,000, so that a day of importing no longer locks it out.

- Checking a library now looks at every file in storage and every finished import, not just the latest 500 of each, so a check that finds nothing means nothing is missing. It also takes far fewer requests to storage. `streamist library check` and `repair` say when an older server checked only part of the library.

- AAC files in MP4 import without the silence their encoder added at the start and end, so albums play without gaps. Opus files can be imported, and Matroska and WebM files are no longer rejected for having an unknown length.

- Preserve earlier maintenance alarms and keep cloud retries available when dispatch expires before processing starts.

- Open pages hear from the server, through the connection that carries playback, when an import moves on, and show it at once instead of asking every few seconds. A page without that connection still asks as before.

- The library repair no longer reports imports without embedded artwork as incomplete, nor transcodes them again.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- Load session, profiles, playback and library together on startup while retaining offline access and compatibility with existing clients.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- A library of thousands of tracks no longer runs the server out of memory: its nightly backup is compressed as it is written, and the library is sent to the apps in parts. Settings add up the storage used at once, where that took minutes, and a profile plays and shows such a library without a delay.

- Deleting an album with many tracks, listing imports of many files, and repairing a library with many images no longer fail with an internal error. A repair also sends again what waited for over an hour to be rendered.

- The library no longer fails to load with schema errors after an update; a cached library is reused only by the server release that stored it.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Changes to your library made elsewhere, such as on another device, in another tab, from the command line or by an agent, now show in open pages at once, without reloading. Pages also ask the server whether it converts media far less often: only while it cannot, while offline, while uploaded files wait to be imported, or while the import screen is open.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- Local transcoding no longer fails for files with more than 256 outputs, such as a CUE sheet with many tracks; the server takes as many as it asks for.

- Fix library backups failing with SQLITE_AUTH when Cloudflare's internal KV table is present.

- Agent tools over MCP work again: every tool failed because Workers refuse the redirect setting their API requests used.

- Imported files without a track number in their tags are numbered by their filenames.

- An imported album keeps one image of a picture that several of its files embed, or that a file embeds and its folder also holds. A folder image becomes the artwork whether it finishes before or after embedded artwork.

- Library queries refuse a statement that writes even when it starts with WITH, such as `WITH x AS (SELECT 1) DELETE FROM tags`, instead of running it and rolling it back.

- A library query that runs too long, such as a recursive WITH without an end, answers `query_timeout` instead of failing with a server error.

- A job that renders images again lists and counts only those images, so its progress moves as they finish instead of starting near the end with the other files of their imports.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- Deleting an album or track also deletes the artists nothing credits any more, unless you gave them a description, sort name, alias or image.

- A browser that signs in again replaces its earlier session instead of being listed twice. Settings list this browser first, then the others by when they were last used, and show the list as the page opens.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

- `streamist library usage` also counts the import history and sync history the library keeps, so that what grows can be found.

- Share playback and the last 50 track starts across devices, render recent music on Home, and resume on the requesting device when idle. Keep the latest 10,000 merge redirects.

- Updated dependencies:
  - @streamist/core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.2.1

## 0.2.0

### Minor Changes

- The first release of Streamist, a personal music streaming service that you host on your own Cloudflare account.

  - **Import**: upload FLAC, WAV, AIFF, ALAC, AAC, MP3, Vorbis, Monkey's Audio, TAK, TTA and WavPack, with CUE sheets in many text encodings. Tags, credits, lyrics and artwork are read from the files, and every track is measured for loudness and transcoded to Opus. The originals are kept.
  - **Library**: albums with several discs, artist credits with roles, playlists, tags, and images for albums, artists and playlists. Profiles show only part of the library.
  - **Playback**: play in the browser or in the Windows and Android apps, and control any open device from another one.
  - **Offline**: save tracks, albums, artists and playlists on a device. The web app and the native apps open without a connection and send your edits when it returns.
  - **Export**: download the files of an album, artist or playlist as one ZIP archive.
  - **Accounts**: sign in with passkeys, invite others with single-use links, and see and disconnect browsers and connected apps.
  - **CLI**: `streamist` imports, downloads and edits music, controls playback, and can transcode on your own computer.
  - **AI agents**: the MCP endpoint at `/mcp`, WebMCP in the web app, and the CLI offer the library to the agent you choose, within the permissions you grant. Streamist itself contains no AI features.

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.2.0
