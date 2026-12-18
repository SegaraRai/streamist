# @streamist/web

## 0.3.0

### Minor Changes

- The CLI and agents can do what the app does with a library. Both can delete albums, artists, tracks, playlists and images, merge albums, rename and move images, retry an import, manage profiles and what each sees, check and repair the library, read its usage, and change the account's name and language. The CLI also manages tags, and agents can import music over MCP. An agent in a page asks before it deletes, merges or repairs.

  Removing an import from the history no longer fails when it imported every file.

- Settings show how to connect an AI agent: the address of the MCP server, and how to install the command line and sign in.

- Closing the page or the app while music is being uploaded, or while files wait for their upload, asks first.

- The instance owner can see how the daily backups went: the Instance page shows the latest run, when the last complete one finished and when the next is due, and warns when a backup failed, missed a library, or has not finished for two days. `streamist backups` and the `get_backup_status` agent tool tell the same, and the command exits with 1 when the latest backup was incomplete.

- The files chosen for an import are all stored before the first is uploaded. After Streamist is closed, the upload goes on the next time it opens, and an import is made only once all its files are there, so that no album is imported with gaps. Uploads also keep going while other pages are shown.

- Streamist can be used from the keyboard. Everything that takes the focus shows the same ring, in a color that stays readable whatever the accent color. Arrow keys walk track lists, album grids, the queue, and menus with their submenus, and a menu or dialog hands the focus back when it closes. Single keys control playback and open search and the queue; `?` lists them, and Settings turns them off.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- Download the originals a deletion in the trash still holds as one ZIP, to rescue files that cannot be restored: from the Trash page, with `streamist trash download`, or with the `get_trash_originals` tool. The Trash page also shows how many days each deletion has left and sorts by when it was deleted, when it goes for good, size or name. The actions in the rows of Settings and the Trash page are now icon buttons, named by their tooltips.

- Deleting a track, album, artist, playlist, image or tag now moves it to the trash, where it stays with its files for 30 days. Restore it from the new Trash page, with `streamist trash restore`, or with the `restore_trash` tool; a track whose album was deleted after it comes back once the album does. Only the website can empty the trash or delete something from it right away: the new `library:purge` permission is never granted to apps, the CLI or agents.

### Patch Changes

- Instances no longer serve `/.well-known/assetlinks.json` or the Android App Link sign-in page: the Android app returns from sign-in through its own scheme, which works with any instance. `STREAMIST_ANDROID_PACKAGE` and `STREAMIST_ANDROID_CERT_SHA256` are no longer read.

- Album, artist and playlist cards have a menu button, which also opens from the keyboard's menu key, and Tab no longer stops at their title, which links where the artwork does. Icon buttons show their name when the pointer or the keyboard rests on them. On a small screen the profile switcher no longer hides behind the navigation bar, settings rows keep their icon beside their first lines, and the AI agent settings say more plainly what each way to connect is for.

- Connected apps take two lines each: the app's site follows its name, and a colored chip says how far it reaches (full access, read only, or the areas it reaches). Tapping the chip lists what it may do in each area.

- Playback starts at full volume on a device where the volume was never saved, instead of at 72%.

- Deleting an album deletes its tracks with it, as the dialog says, instead of failing for every album that has any, and no longer ends on an error page. When a confirmed action fails, its dialog now says why.

- Imports take up to 48 pictures embedded in each audio file, such as the back cover and the disc, instead of only the front cover. Each is kept as an original you can download. The import history says when a file embeds more.

- The error page says what happened in plain words: a page that is not there, one you may not open, no connection, or a failure of the server, each with its own icon and the next steps, including going back. The status stays in small print for reports, without the server's untranslated message.

- Open pages ask the server less often while a library is being imported, and back off when it refuses or fails to answer. An account may now make 500,000 requests a day instead of 50,000, so that a day of importing no longer locks it out.

- Signing out now asks for confirmation first, and the buttons to switch accounts and sign out line up with space between them.

- Lists of albums, artists, playlists and tracks fill the screen from the first moment, also on a large one, where they began with six covers.

- The import screen keeps showing its imports while the app starts, instead of emptying the list for a moment.

- Open pages hear from the server, through the connection that carries playback, when an import moves on, and show it at once instead of asking every few seconds. A page without that connection still asks as before.

- The link to the instance page in the settings is now highlighted when it has keyboard focus, and its text is no longer selected by accident.

- The import history keeps the names of files that were deleted afterwards, says how many more files a job has in your language, and no longer shows jobs you discarded. The CLI lists an album's tracks in disc and track order.

- CUE sheets with comments, nonstandard commands such as COMPOSER, or other FILE types can be imported, as can EAC's sheets for separate files with gaps appended. Audio before the first track, such as a hidden track, is now kept at the start of that track.

- Changes to your library made elsewhere, such as on another device, in another tab, from the command line or by an agent, now show in open pages at once, without reloading. Pages also ask the server whether it converts media far less often: only while it cannot, while offline, while uploaded files wait to be imported, or while the import screen is open.

- Long track lists scroll smoothly. Each row no longer carries its closed edit and confirmation dialogs, which in a large library held a choice of every album.

- A managed profile now only views the library: the server refuses edits, deletions, playlists, profile changes, trash restores, repairs, job actions and uploads made through it, and the web app no longer offers to create playlists or import music there. Each browser page keeps the profile it opened with, so switching profiles in another tab no longer moves its requests, and an upload finishes in the profile it started in.

- The apps show the system's right-click menu only on text fields and selected text, where it offers copy and paste, instead of browser actions everywhere.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- The divider of the playback panel now slides with the panel when it opens or closes, instead of appearing and disappearing at the panel's open edge.

- Signed-in pages open again: rendering them on the server failed with an internal error.

- A finished import can be removed from the import history, from the page, with `streamist job remove`, or by an agent with the `remove_job` tool. What it imported stays in the library; the files that failed to import are deleted, after the page asks.

- When the last track of the queue finishes, playback rewinds to 0:00 of that track instead of stopping at its end.

- Pages render as they will look from the start: the import screen lists its imports and whether the server converts media, the settings and instance screens show sign-ins, storage use, members and the agent addresses, search works before the app finishes loading, the profile switcher shows, and dates read in your language and time zone.

- Settings gain a Library section with the size of your originals and converted files and how many albums, tracks, artists, and playlists you have. Offline and storage now share one section that shows what this device holds and how much space is left.

- A browser that signs in again replaces its earlier session instead of being listed twice. Settings list this browser first, then the others by when they were last used, and show the list as the page opens.

- Artists, albums and playlists keep the same order when a page finishes loading, and four albums no longer show larger than more do. Library lists and search use more of a wide screen. The import history drops its second heading, says when it is empty, lets you select file names, and lists a job's files plainly. Playlists say when there are none, the profile list includes your own profile, and invitations without a username say so.

- Status colors follow a palette that stays apart for red–green color vision: success is a bluish green, danger a vermilion, and information a violet blue. Opening the details of an import that cannot be read shows why under its row.

- Statuses keep the same colors everywhere and in both themes: done, in progress, informational, and failed. Completed imports no longer take the accent color, and the in-progress color is readable in the light theme.

- Albums number their tracks and playlists their places, in a column wide enough for every number. Other track lists show no number: the artwork plays the track, and shows which one plays now, as the number of a numbered list does. The playing track's row is tinted and its title takes the accent color.

- The import screen no longer fails with an update loop that kept asking the server whether it converts media, and the profile manager shows the owner profile with the same picture as the profile switcher.

- The import history shows a job as partly completed when some of its files failed, and a click anywhere on a job's row outside its text opens or closes its files. The buttons of the upload queue are icons that stay in place, so a double click on Pause no longer removes the upload.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

- Settings keep the storage used up to date as the library changes, here or on another device, instead of offering a refresh button that also reloaded every list on the page.

- Uploads and other requests no longer fail while the server is being updated. The web app and the CLI wait for the update, up to ten minutes, and send the request again; the web app says that it is waiting.

- Updated dependencies:
  - @streamist/client@0.3.0
  - @streamist/core@0.3.0

## 0.2.1

### Patch Changes

- Updated dependencies:
  - @streamist/client@0.2.1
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
  - @streamist/client@0.2.0
  - @streamist/core@0.2.0
