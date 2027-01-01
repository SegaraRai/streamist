# @streamist/api

## 0.16.0

### Patch Changes

- The `streamist` guide now explains how playback moves between devices and what profiles are for, including how to play different music on two devices with one account.

- Updated dependencies:
  - @streamist/core@0.16.0

## 0.15.0

### Patch Changes

- A link can no longer send a signed-in user straight to another site through the sign-in of a third-party MCP client. When such a client sends an invalid authorization request, Streamist now shows the error page instead of returning to the client.

- The Windows and Android apps stay signed in when the connection drops, or the device goes to sleep, just as the app renews its sign-in. Previously, the server took the app's next attempt for a stolen token and signed the device out.

- Updated dependencies:
  - @streamist/core@0.15.0

## 0.14.1

### Patch Changes

- Updated dependencies:
  - @streamist/core@0.14.1

## 0.14.0

### Minor Changes

- Merging albums now lets you remap each source disc's number on the target album so two single-disc albums do not get combined onto disc 1. The merge dialog suggests unused disc numbers when track numbers conflict; the CLI accepts `streamist album merge SOURCE TARGET --disc 1:2`, and agents pass `discNumbers`. Each disc's title and catalog number move with it, and when both albums define metadata for the same disc number, missing fields are filled in rather than dropped. Files that finish importing after the merge, and tracks restored from the trash, get the remapped disc numbers too.

- Importing files from multiple albums at once now creates a separate album for each instead of combining all tracks into one. The Import page and `streamist upload` read album title and album artist tags from loose audio files (without a CUE sheet) and match lyrics files by track filename. Ambiguous companion files (artwork, rip logs, notes) are skipped when multiple albums are detected and reported so you can add them on each album's page. `streamist upload` also no longer silently skips unmatched lyrics files: single-album imports now attach them to the album.

### Patch Changes

- Artist and album merge previews are now requested with `POST`, like the other previews. Update the CLI and the apps along with the server: older ones can no longer preview a merge. An agent whose artist merge preview is refused now gets the reason.

- The playback quality setting and the `streamist` guide now say that tracks saved offline play from the saved copy, at the quality they were saved in, even when online.

- Updated dependencies:
  - @streamist/core@0.14.0

## 0.13.0

### Minor Changes

- The language of an album, a track or an artist now says that it is the language of its title or name, not of its lyrics: "Title language" and "Name language" in the edit dialogs, `titleLanguage` and `nameLanguage` for the CLI (`--set titleLanguage=ja`) and agents, and `title_language`, `title_language_from_album` and `name_language` in SQL queries. Commands and queries that use `language` have to be changed; what you have set is kept.

- Added two guides: `streamist` (covering what can be undone, user-only actions, apps, and updating—referenced in MCP server instructions so agents can answer questions about Streamist itself) and `metadata` (recommendations for album, track, and artist metadata including editions, sort names, release dates, and tags). Read them with `streamist guide streamist` and `streamist guide metadata`.

### Patch Changes

- A tab left open after signing in to another account in the same browser no longer sends its plays and uploads to that account. It reloads for the account that is signed in.

- The dialog that edits an artist calls the name "Name" instead of "Title".

- The play buttons of albums, artists, playlists and the Tracks page pause and resume while what they show is in the queue, instead of starting it over.

- An import no longer fails with "job is already running" when the connection to the transcoder drops, such as during a deployment: the file is converted again.

- Registering with an invitation works again: every username was refused as already taken.

- Previous on the first track goes back to the track that played before the queue started over, and to the last track while repeating.

- Signing out a browser or an app also closes its connection to the account's playback, and signing in to another account no longer keeps the profile chosen before.

- Adding albums no longer changes the albums for today on the home page. They are picked from the albums that were in the library at midnight.

- A backup tries each library that failed again, up to twice, so that a deployment in the middle no longer leaves a library without its daily backup.

- Updated dependencies:
  - @streamist/core@0.13.0

## 0.12.1

### Patch Changes

- Changes to the display name, language, profiles, library policy, connected apps, sign-ins, passkeys, trash, and erased history show on other devices at once. What is being edited there is kept: for the library policy and the visibility of a profile, a notice says that something else was saved and offers to show it.

- The list of connected apps always starts with the app it is shown in. An app that had renewed its access more recently could come before it.

- Saving the visibility of a profile no longer overwrites what was saved on another device since the page was opened.

- Updated dependencies:
  - @streamist/core@0.12.1

## 0.12.0

### Minor Changes

- The page of all albums can be sorted by the date added, title, artist or release date, each in both directions, and the page of all playlists by title in both directions or by the last update. Each device remembers the choice. By artist, the albums of each are listed with the latest release first, and albums without a release date always come last among those sorted by it.

- The instance owner can back up the accounts and every library at any time, not only once a day: with "Back up now" on the Instance page, `streamist backups run`, or the `start_backup` agent tool. A backup cannot be started while another one runs, nor from 15 minutes before the daily one until 5 minutes after it.

- An instance has to run v0.11.0 before it can be updated to this release: one that is older stops the deployment without being changed. Library backups made before the instance ran v0.11.0 have to be converted before they can be restored; deploy/RESTORE.md says how.

### Patch Changes

- `streamist hash PATH` prints the hash of the decoded audio of local files, for each track that importing them would make. It is the `pcm_sha256` that the library records, so you can look up whether the library already has the same audio. The `queries` guide now says how the hash is made and how to reproduce it with FFmpeg.

- Merging an album while files for it are still being uploaded or converted no longer brings the merged album back with the files that finish later. Tracks, images and attachments go to the album that was kept, whose title and artwork stay as they are. Images added to an artist that is merged meanwhile go to the other artist too, instead of failing.

- The home page shows two rows of albums picked at random from the whole library, in place of the first five tracks. They change every day, and a profile sees the same ones on all its devices.

- Updated dependencies:
  - @streamist/core@0.12.0

## 0.11.0

### Minor Changes

- The Windows and Android apps no longer hold the whole library in memory, so that libraries of 100,000 tracks work on phones. The library is still on the device for browsing, searching and editing offline. After updating, the apps perform one full library sync from the server; downloaded offline music is preserved.

- The web app no longer loads the whole library, whatever its size. Offline, it shows the music saved on the device with its albums, artists and playlists, and editing needs a connection. The apps keep the whole library and offline editing.

- In large libraries, the web track list and search now fetch only the visible items from the server, so they load immediately without waiting for the full library.

- In large libraries, list, album, artist, and playlist pages as well as edit dialogs on the web now fetch only the data they display from the server, and playback starts without waiting for the entire library to load.

- Album, artist, and playlist pages now prefetch their data on link hover. Direct page loads (including lists and search results) no longer fetch data twice, and revisiting a page renders cached data immediately even after library changes.

- Library SQL queries can read the SHA-256 and CRC-32 of audio files, images and attachments, a hash of each track's audio that finds duplicates across lossless formats, clipping, effective bit depth, stereo correlation and silence of tracks, and the format and color of original images. Agents can also list every tag written in a track's file.

- Pages, search, agent tools and CLI commands read only what they need from the library, so they stay fast in large libraries. Search results from agents and the CLI now match the search page, including by release year and artist line. The CLI needs a server of this version.

- The server no longer sends a whole library at once: `GET /api/library/snapshot` and `GET /api/library/sync` are gone, and `GET /api/bootstrap` needs a `view`. Update the Windows and Android apps along with the server: older ones cannot load the library from it. `streamist library usage` no longer lists the sync history, which is not kept any more.

### Patch Changes

- Daily backups and the library check now work with much larger libraries: they no longer hold the whole library in memory.

- Connecting an app no longer fails now and then with "Your session has expired" while you are signed in. It happened in Chrome when the browser renewed its session cookie at the same moment; the replaced cookie now works for one more minute. Images and track details that failed to load for the same reason are fixed too.

- Server logs no longer include tokens from export link URLs or app connection request URLs.

- Browsers now keep previously loaded images and audio cached across session cookie renewals. Chrome previously re-downloaded them whenever a cookie changed, which could happen every ten minutes while signed in.

- The image viewer now loads original images from a stable URL, so previously viewed images open from cache instead of being re-downloaded.

- Artist pages now immediately display the track count regardless of where they were navigated from, and render the exact number of album placeholders. The tags list does the same.

- SQL queries now return results much faster after edits in large libraries and support larger libraries than before.

- Updated dependencies:
  - @streamist/core@0.11.0

## 0.10.0

### Minor Changes

- Library SQL queries return the text that joins each credit to the one before it (`credits.leading_join`) and whether a track's language comes from its album (`tracks.language_from_album`), so agents can edit credits and languages from query results without losing separators or overriding inherited values.

- An artist whose name holds several, such as "A feat. B", can be split: its credits are replaced in place by credits of each artist, after a preview that shows every artist line that would change. Use Split on the artist page, `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The browser fills in the artists it finds in the name, such as those joined by "&", "/" or "×" and singers given as "(CV. Actor)". Split is unavailable for an artist that no album or track credits.

- A guide explains how to query the library with SQL: the tables and columns, the limits, common mistakes and examples. Read it with `streamist guide queries`, or as an agent with `read_guide`. It replaces `streamist library query --schema` and the agent tool `get_library_schema`.

- Settings hold a library policy: how you want your library organized, in your own words. Agents read it before they edit, with `get_library_policy`, and can read guides such as the one on crediting artists with `read_guide`; only you can change it, in your browser. `streamist policy` and `streamist guide` print them.

- Credits have a vocalist role for those who sing without being named in the artist line, such as the voice actor of a character. Their tracks are listed and played on their artist page like those of a featured artist.

### Patch Changes

- Merging artists no longer leaves the artist credited twice on albums and tracks that credited both in the same role. One credit remains, with the credited name if either had one. The same goes for splitting an artist and for restoring items from the trash after a merge.

- A track, album, image or attachment in the trash can be restored after its artist or album was merged into another: it returns to the one that was kept. Before, restoring it failed until it was purged.

- Updated dependencies:
  - @streamist/core@0.10.0

## 0.9.0

### Minor Changes

- The accounts database is rebuilt, and no longer keeps a record of every file ever uploaded: one is forgotten a week after its import. Signing out a connected app deletes its tokens at once. Browsers and apps stay signed in, but someone who is signing in or connecting an app while the instance is updated has to start again.

- The CLI and agents can add, rename, move and delete the attachments of an album: `streamist attachment`, and the MCP tools `prepare_attachment_upload`, `finish_attachment_upload`, `update_attachment`, `move_attachment` and `delete_attachment`. `streamist upload` of a directory with a single import now sends the rip logs, notes and PDF booklets beside the music too.

- Albums keep files such as rip logs, notes and booklets in PDF as attachments. The ones that come with an import are attached to its album, and may be up to 200 MB instead of 1 MB; a library repair attaches those of earlier imports. Attachments are part of an album's export of originals, and deleting one keeps it in the trash for 30 days. `streamist download` and `streamist link` take attachment IDs and `--attachments`, and agents find attachments with `get_collection` and `query_library` and download them with `get_media_links`.

- The import history keeps each status, time and error in one place instead of two copies that could disagree. A library is converted the first time it is opened after the update, and imports that wait or run go on. An earlier release cannot open a converted library, so going back means restoring a backup.

- Searching finds words in any order, such as an artist and then a title.

- A library keeps each kind of thing in a table of its own. It is converted the first time it is opened after the update, which takes a few seconds for thousands of tracks and changes nothing you see. An earlier release cannot open a converted library, so going back means restoring a backup.

- The LRC files of an import are kept as attachments of its album, beside its logs and booklets, and can be downloaded again; until now they were stored where nothing showed them. A library repair attaches those of earlier imports. An album takes up to 500 attachments instead of 100, and an import may bring more. A CUE sheet is deleted with the last audio file it cuts, even when artwork from the same import stays.

### Patch Changes

- Merging or deleting an album, artist, playlist or tag, moving images and attachments, and the previews of merges no longer slow down as the library grows: they read only what belongs to it instead of every track, image or playlist.

- The copy of a library that agents query is deleted a day after its last query, so that it no longer keeps what was erased or a profile that is gone. Pages save the library on the device with less work.

- Agents connected over MCP can merge artists and albums again when their app renews its access token between the preview and the merge, as ChatGPT does. The merge was refused with `preview_required` each time.

- A device that has been paused for 15 minutes is no longer shown as the one that plays on your other devices. From then on, everything you do on another device, including skipping and changing the queue, happens on that device.

- A track can be restored from the trash when the CUE sheet of its file was deleted later, with another disc that used the same sheet. The restore failed unless the other disc was restored first.

- Updated dependencies:
  - @streamist/core@0.9.0

## 0.8.0

### Minor Changes

- When an app cannot be connected, a page says why and has details to copy into a report.

### Patch Changes

- ChatGPT can connect to Streamist over MCP.

- Updated dependencies:
  - @streamist/core@0.8.0

## 0.7.0

### Minor Changes

- Library queries can find albums, artists and playlists without artwork, tracks without lyrics or with timed (LRC) lyrics, tracks by codec, sample rate and bit depth, tracks cut by a CUE sheet, tracks that cannot be streamed, discs by catalog number, and tracks whose file had other tags. `source_files` counts an uploaded file once however many tracks share it, `disc_count` of an album now counts the discs that have tracks, and the schema tells the limits a query runs into.

- An `.lrc` file imported beside an audio file of the same name becomes the lyrics of its track, before those in its tags. Of the lyrics in the tags, timed ones (`SYNCEDLYRICS`) now go before plain ones.

- Forks deploy from the new `stable` branch, which holds the latest release, instead of `main`. A fork made before this version stops deploying when it syncs `main`: create `stable` in it from upstream's, make it the default branch, and sync that one from now on. To keep deploying unreleased changes, set the repository variable `STREAMIST_DEPLOY_BRANCH` to `main`.

- Settings can change what a connected CLI or agent may do, without connecting it again: open its permissions under Connected apps. The change applies at once. Only a browser signed in to Streamist can make it, so no app or agent can give itself more.

### Patch Changes

- The tools and commands that edit a track say that its lyrics may be in the LRC format.

- The Windows and Android apps get permissions that a new version of Streamist added without signing in again, so the Playback history page also opens in apps that were signed in before it existed.

- Updated dependencies:
  - @streamist/core@0.7.0

## 0.6.0

### Minor Changes

- Streamist remembers what you played: every play on every device, with when it was and how long you listened, also while offline. The new Playback history page, linked from Settings and from the player's recent activity, lists it and erases one play, a period or everything. Each profile has a history of its own, and it keeps a track's name after the track is deleted.

  Agents and the CLI can query it as the SQL tables `plays` and `track_plays`, with play counts, skips and when a track was last played, if you allow them to see your playback history when they connect. Those connected already do not see it until they connect again. Erasing takes a browser signed in to Streamist.

- See what an album merge or an edit of many tracks would do before it happens. In the CLI, `streamist track batch-update` and `streamist album merge` take `--dry-run`, and `album merge` shows the same summary before it asks. It names what would be lost too, such as discs whose number is taken and artists that nothing credits any more. If the library changes while you decide, the merge stops instead of going ahead.

  Agents get the same with the tools `preview_batch_update` and `preview_album_merge`. They must preview an album merge before they can make it, as with artists.

  A managed profile can no longer preview artist merges, which showed names that it hides. It never could make them.

- A library can be restored from one of the daily backups. The backup is loaded beside the library in use, checked, and switched to, and the old library stays to go back to. Give a coding agent `deploy/RESTORE.md`, which describes the steps.

- Search is less particular about how you type. Accents, upper and lower case, full-width and half-width letters, spaces and punctuation no longer matter, so "beyonce" finds "Beyoncé" and "acdc" finds "AC/DC". Sort names are searched too. What is written like your search comes first. The fields that choose an artist, album, playlist or tag work the same way.

  Japanese can also be found by its reading: こもれび finds 木漏れ日, hiragana and katakana count as the same, and so do the forms of a kanji, such as 髙橋 and 高橋. What may only be read like your search is listed last. If a name is not found by its reading, enter the reading as its sort name.

  Edits of many tracks chosen by a search, from the CLI or an agent, are as strict as before: they do not follow these new matches, and change only tracks with that text in the title or an artist name. To change what a search found, give its track IDs.

### Patch Changes

- Agents that ask what plays also learn since when it is paused, whether the playing device is reconnecting, and whether anything has changed since they last asked.

- Agents search with at most 512 characters, as the search page does.

- An import batch is refused when something it names is deleted while its files are checked, and two repairs at once no longer restart a file that is being converted.

- Artists show how many tracks credit them in any role, on the track or on its album, so composers and producers no longer appear with 0 tracks. An artist's page also lists the albums that credit them as something other than the album's artist.

- The list of signed-in browsers opens although one of them says a lot about itself.

- When you connect an app or the CLI, the name field starts with the name of its device.

- Uploading many files, importing them and querying the playback history read much less of the database.

- The daily backup and the weekly check now run even when the clean-up before them fails, and one library that does not answer no longer holds up the clean-up of the others.

- Merging albums no longer shows a managed profile tracks that were hidden from it, also when the default or a tag hid them. To show such a track, include it in the profile's rules after the merge.

- Your other devices still see which device plays after it connected again, as when its page was reloaded or its network changed, and playback counts as paused once that device is gone.

- A device whose clock is wrong no longer puts what it played far in the future of the history.

- Requests with a body far larger than anything Streamist sends are refused.

- Library queries (`query_library` and `streamist library query`) work again on instances that ran them before languages were added; they answered `query_timeout` to every query, however small. When a query's tables cannot be brought up to date with the library, the answer is now `query_unavailable`, which says that changing the query does not help.

- A short failure of the database no longer signs out an app, CLI or agent that renews its sign-in just then. The CLI tells such a failure from a sign-in that has ended.

- When you quit the app or close the browser while music plays, it resumes where it stopped rather than 15 seconds later.

- An import of more than 256 files can be finished: it takes as many as may be uploaded for it, 2,000.

- Titles, names and other texts are tidied as they are saved: names become one line, characters that nobody sees go, and accents and voicing marks join their letters. Full-width spaces in the tags of a file stay as they are.

- - An app, CLI or agent that is signed out just as it renews its sign-in now stays signed out.
  - Files left over from a retried or repaired import are deleted again, and a repair no longer converts the same file each time it runs.
  - An import that the server works on again after a retry or a repair gets its full number of automatic restarts.
  - Checking and repairing a large library, opening the playback history, importing many files, and removing saved tracks in the apps are much faster.

- Imports no longer fail over a file name, CUE sheet text, or track or disc number that is too long or too high: long texts are cut, and such numbers are left out.

- Disc and track numbers go up to 999, a tempo up to 9,999 BPM, and an artist has at most 200 other names. What is past that already stays as it is.

- An artist that nothing credits any more is deleted when you edit the last credit away, unless you gave them a description, sort name, alias, or image, or something in the trash credits them. The library check reports the artists left over from before, and a repair deletes them.

- Updated dependencies:
  - @streamist/core@0.6.0

## 0.5.0

### Minor Changes

- `streamist login` works over SSH: approve the sign-in in a browser on any computer and paste the code it shows into the terminal. `--code` does the same where the CLI cannot tell, such as in a container. The server must be updated too.

  On Linux without a Secret Service, such as most servers and containers, the CLI now keeps the sign-in in a file that only your user can read, and says so. It used to be kept where it could disappear when the connection ended. Sign in once more there after updating.

### Patch Changes

- The player bar and Now Playing show what plays, on which device and what comes next as soon as the page appears, instead of joining it a moment later. Controls used before the page has connected to your other devices take effect once it has.

- Settings lists your tags, and Search shows its results, as soon as the page appears, also when the library is large. A playlist, album or artist whose tracks are still loading no longer plays only some of them.

- Updated dependencies:
  - @streamist/core@0.5.0

## 0.4.0

### Minor Changes

- MCP uploads take files up to the 2 GiB upload limit: prepare_import_upload and prepare_image_upload answer with a URL for each 64 MiB part of a large file, finish_import_upload and finish_image_upload take the parts' ETags, and renew_upload_urls signs URLs that expired again. The files of an import may be uploaded in any order, as committing binds audio to the FILE lines of its CUE sheet by name, so the upload tools no longer ask for a CUE binding, a kind or a media type, which the file name gives. Images uploaded without a name take their file name without its extension, as the CLI already did. A SHA-256 given only when finishing an upload is now checked against the file as well, not only one given when preparing it.

### Patch Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

- DPoP also accepts and advertises ML-DSA-44, ML-DSA-87, and ES512, and the Windows and Android apps can generate keys for them with balanced preference order (ML-DSA-65, ML-DSA-87, ML-DSA-44, ES384, ES512, ES256).

- DPoP accepts ML-DSA-65 and ES384 in addition to ES256 and RS256, and Device Bound Session Credentials also offer and accept ES384. On a new sign-in, the Windows and Android apps discover the server's supported DPoP algorithms and create a dedicated per-account key preferring hardware-backed ML-DSA-65, ES384, then ES256 before non-exportable OS software keys. A sign-in saved before the apps had their own DPoP key, or whose key the keystore has lost, is ended on the server and the app asks to sign in again.

- Chrome browsers that support Device Bound Session Credentials bind their sign-in to a key the device cannot export: the session cookie then lasts minutes and is renewed with that key, so a copied cookie soon stops working. Other browsers keep the cookie they had.

- The language can follow each device: new accounts, and accounts set to "Same as this device", show the language the browser or app asks for, and pages before signing in do too. Languages are stored as en or ja; the CLI and agents accept auto as well.

- Each profile plays on its own: pages and devices using different profiles of one account no longer share one queue, player and device list or control each other's playback. The owner, as the CLI and agents act, keeps the playback session it had.

- OAuth metadata and Device Bound Session Credentials offer only the signing algorithms the server can verify, and a refused DPoP proof now says why. Refusals are logged, as errors when the server itself could not check the signature.

- MCP and WebMCP tools describe their arguments where the name and type leave the meaning open, such as baseRevision, artist credits, release dates, playback commands, CUE bindings and the IDs other tools list, so agents fill them in without guessing. The upload tools also tell agents to send the best files at hand as they are, since Streamist keeps the originals and makes its own streaming copies and image sizes.

- Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.

- A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.

- Pressing play on another device while playback is paused now resumes it on the paused device, as long as it paused less than 15 minutes ago; after that, the device you press play on starts playing.

- The token endpoint accepts DPoP proofs (RFC 9449), and the Windows and Android apps sign each token exchange and renewal with a non-exportable device key kept in the platform's keystore: a copied refresh token cannot be renewed without that key. Clients that send no proof, such as the CLI, work as before.

- Albums, tracks and artists can carry the language their names are written in, such as ja or zh-Hant. The edit dialogs, the CLI (--set language=ja) and agents set it; a track left unset follows its album, and anything unset is still guessed from its text. Titles use it to break lines and choose glyphs.

- Updated dependencies:
  - @streamist/core@0.4.0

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
