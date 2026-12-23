# @streamist/native

## 0.5.0

### Patch Changes

- The Windows app no longer prints, reloads or searches the page with the browser's keyboard shortcuts. Going back and forward with Alt and the arrow keys still works. Right-clicking selected text there offers just to copy it, and right-clicking an artist or album in a track row opens the track's menu.

  The player bar keeps its line spacing and height while music plays on another device; a long title then takes one line.

- Menus show their shortcut keys smaller and lighter at the right edge, apart from the arrow of a submenu, and hide them on touch screens. The app's connect screen shows the Streamist logo and looks like the sign-in page, whose tilted bars now run off both sides of their panel and stay clear of the text in a low window. Many saved accounts scroll in a list of their own there, so that the server address stays in view.

## 0.4.0

### Patch Changes

- The CLI and MCP tools can act as a managed profile. `--profile NAME`, `STREAMIST_PROFILE` or `streamist profile use NAME` choose one for the CLI, and the MCP tools that read the library or control playback take a `profile` argument and say which profile answered; both act as the owner otherwise. `list_profiles` also returns the profile tools use by default, and `streamist profile list` marks it.

- Fix the Android app closing immediately on launch, and its first page failing to load with a connection error.

- DPoP also accepts and advertises ML-DSA-44, ML-DSA-87, and ES512, and the Windows and Android apps can generate keys for them with balanced preference order (ML-DSA-65, ML-DSA-87, ML-DSA-44, ES384, ES512, ES256).

- DPoP accepts ML-DSA-65 and ES384 in addition to ES256 and RS256, and Device Bound Session Credentials also offer and accept ES384. On a new sign-in, the Windows and Android apps discover the server's supported DPoP algorithms and create a dedicated per-account key preferring hardware-backed ML-DSA-65, ES384, then ES256 before non-exportable OS software keys. A sign-in saved before the apps had their own DPoP key, or whose key the keystore has lost, is ended on the server and the app asks to sign in again.

- Playing a track of a multi-disc album queues the whole album, and Shuffle on the Tracks page starts from a random track. Each performer in an artist line links to its own page, and credits that share a role can have their own separator. Edit dialogs no longer close on an outside click; a new contributor starts empty; artist and album fields keep a newly created name, settle an exact match on Tab, and offer options for their current value when reopened. The image viewer goes to the previous or next image with the arrow keys and shows originals again, artwork that fails to load keeps its colors, the release date field no longer logs a pattern error, search keeps its query when you come back to it, and settings changed in one tab apply in the others.

- The server field of the app accepts a bare domain such as `streamist.example.com` and connects to it over HTTPS.

- Each profile plays on its own: pages and devices using different profiles of one account no longer share one queue, player and device list or control each other's playback. The owner, as the CLI and agents act, keeps the playback session it had.

- Drop compatibility with earlier releases: the server, apps and CLI must be updated together. Apps signed in before per-account device keys sign in again, and browsers signed in before session IDs sign in again. The server no longer serves the library-only bootstrap answer or /media/variant links, and the transcoder accepts only batch and inspect jobs.

- A new or renamed profile needs a name no other profile has, whatever its case, and a managed profile cannot be named "owner", which stands for the owner's profile in the CLI and agent tools. Profiles that already share a name keep it.

- The token endpoint accepts DPoP proofs (RFC 9449), and the Windows and Android apps sign each token exchange and renewal with a non-exportable device key kept in the platform's keystore: a copied refresh token cannot be renewed without that key. Clients that send no proof, such as the CLI, work as before.

## 0.3.0

### Minor Changes

- Settings show how to connect an AI agent: the address of the MCP server, and how to install the command line and sign in.

- An album shows larger artwork, its release date as precisely as it is known, how many tracks it has and how long it plays, and a description that can be selected. A track row's hover and selection let the glow of an album or artist show through. Recently added fills a row at any width, and the headings of search results and imports match the others.

- Closing the page or the app while music is being uploaded, or while files wait for their upload, asks first.

- Exporting an encoded image now uses its largest rendered rendition instead of the 640 px preview. Offline storage now lets each device choose its saved audio quality (96 kbps or 192 kbps) and maximum artwork width (640, 960, or 1600 px), avoiding caching 2560/4096 px images offline.

- Images open in a full-screen viewer from the image manager and from album, artist, and playlist artwork. It shows the original at its full resolution when the browser can display it (the largest encoded image until then, or when it cannot), zooms with the wheel, pinch, double-click, or keys, pans by dragging or with the arrow keys, and steps through an item's images with [ and ]. Focus rings around artwork now follow its shape.

- Prefetch artwork for the current and neighboring tracks, pass multiple sizes up to 640 px to the browser Media Session, and convert AVIF artwork client-side to JPEG for Windows system media controls so thumbnails display reliably without the Windows AV1 extension.

- Fields that pick an album, an artist, a tag, or a merge target are searchable comboboxes, and the album and artist fields can create what is typed. Menus offer the five most recently changed playlists; the rest are in a dialog that searches them, previews the chosen one, and creates a new playlist with the tracks in it.

- The Windows app ships the transcoder and can convert imports on the computer instead of on the server, as Settings let you choose. It keeps the originals it uploads until they are converted, goes on after a restart, and takes audio longer than four hours.

- Track details show the CUE sheet a track was cut from, with a button to export it, and the image viewer and image manager show the original image's file name and size. The public library now carries the CUE sheet of a track's source file and an image's own source file.

- Every dialog has a header with a larger title and a close button, which stays in place while the dialog scrolls. Labels in dialog detail cards are quieter, and a few small uppercase headings are gone. Scroll containers no longer lose their top padding to the overlay scrollbar.

- Artist pages now separate Albums, Appears on, Tracks, and Credits (with role labels), and playing an artist plays their albums and performing tracks without non-performing credits. Track details open in a read-only panel with linked credits, album, release date, tags, comment, and lyrics, with an Edit button to switch to the form. Album pages show non-performing album credits beneath the hero.

- F opens and closes the full player, and while it is open the keyboard focus stays inside it and returns where it was when it closes. A track, a queue or history row, a recent track and a collection keep their highlight while a dialog opened from their menu is open, instead of only while a control in it has the focus.

- The full player is redesigned. On wide screens it is a stage to leave on: large artwork whose controls fade away when idle, with lyrics, credits, the original file, and the queue a toggle away. On phones it has three pages (now playing, lyrics and details, queue) with a shared mini player that swipes between tracks, and swiping down on its top bar closes it from any page. Scroll areas in it use a thin overlay scrollbar, shown on touch screens only while scrolling, and credits in the side panel link to their artists.

- Ingesting and refreshing media now records original technical metadata on source files: audio codec, lossless flag, sample rate, bit depth, channels, and bitrate; and image original dimensions (uncapped), format, bit depth, color format, color space, and alpha. Image management displays original resolution and specs, and Track Details shows original audio specs.

- Playback controls use new icons from Iconaut, with a proper icon for repeating one track in place of a drawn "1".

- The files chosen for an import are all stored before the first is uploaded. After Streamist is closed, the upload goes on the next time it opens, and an import is made only once all its files are there, so that no album is imported with gaps. Uploads also keep going while other pages are shown.

- Streamist can be used from the keyboard. Everything that takes the focus shows the same ring, in a color that stays readable whatever the accent color. Arrow keys walk track lists, album grids, the queue, and menus with their submenus, and a menu or dialog hands the focus back when it closes. Single keys control playback and open search and the queue; `?` lists them, and Settings turns them off.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Playing from the tracks page or an artist plays the whole list, however large the library: devices share only which list plays, and each builds it from its own library. The CLI and the MCP server report the playing context instead of every queued track, and list the queue a page at a time with `streamist playback queue` and the `get_playback_queue` tool.

- Add library check and repair UI in Settings (with live progress, persisted last-check summary, and local repair on Windows native), weekly scheduled dry-run library checks, a "Reload library" cache reset button in Settings, and automatic recovery when the native `offline.db` SQLite database is corrupt.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- Editing an album uses a wide dialog that fits its credits. The first credit no longer shows a join it cannot have, and the only primary artist cannot be removed. The tag field suggests matching tags as you type, to choose with the arrow keys and Enter, and Enter in an empty field saves. An edit shows at once and is sent in the background, and Save says when it is still saving.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- On Windows, the music saved offline can be kept in another folder, for example on another drive. Changing it in Settings moves what is already saved. While that drive is missing, music is streamed and nothing is forgotten.

- Encode a compact 40-byte Oklab DCT spatial placeholder (`v1:<base64url>`) alongside each uploaded image and decode it into a blurred loading backdrop in the web and native apps, falling back to palette gradients for older images.

- Scrollbars throughout the app are thin thumbs over the content instead of native bars that take a strip of the layout. The page's own thumb runs beside the content, below the header, above the player bar, and left of an open side panel; panels, menus, and dialogs get theirs too, clear of sticky tabs. With a mouse they always show; on touch screens only while scrolling.

- The play queue is rebuilt around entries. Playing a track from the middle of a list now continues with the tracks after it, the same track can be queued twice, turning shuffle off restores the original order, "Play next" and "Add to queue" play before the rest of the list, a track that cannot play is skipped, and when the queue finishes it returns to its first track, ready to play again. Remote queue edits name the entry they mean, so they no longer hit a neighbour. Dragging the volume slider of another device no longer snaps back.

- The player bar leads to the playing track's album, and its artist to the artist; a swipe up still opens the full player. Moving to the next or previous track slides the player bar and the full player as a swipe does. The switcher of profiles and a connected app's permissions stay marked while their menu is open. "." opens the menu of what has the focus, and a menu's items take the key shown beside them, such as N for Play next.

- Audio variants now expose their variant id and bitrateKbps, Track.audioUrl is replaced by shared variant selection helpers, and Track.sourceFile shares the core PublicSourceFile type. Track Details displays each variant's bitrate when recorded.

- Albums now offer 'Move tags to tracks' (and CLI/MCP equivalents) to copy chosen album tags onto every track on the album and remove them from the album in one atomic step. MCP (batch_update_tracks) and CLI (streamist track batch-update) now support editing multiple tracks at once by ID or search query, including adding or removing tags, setting genre or release date, and replacing credits.

- In track lists, the playing track shows bouncing bars, play buttons show their tooltip, and Tab skips the title, which only repeats the play button. Playlist tracks move up or down with Alt and an arrow key, from their handle or anywhere in their row.

- Artwork objects now carry their image id and structured renditions (src, width, height) instead of a fixed default src or srcset string, so artist hero backgrounds, exports, offline storage, and media sessions each pick the right size directly.

### Patch Changes

- Open the current track’s actions with the period key in Now Playing unless the device picker or a specific item has focus.

- Album, artist and playlist cards have a menu button, which also opens from the keyboard's menu key, and Tab no longer stops at their title, which links where the artwork does. Icon buttons show their name when the pointer or the keyboard rests on them. On a small screen the profile switcher no longer hides behind the navigation bar, settings rows keep their icon beside their first lines, and the AI agent settings say more plainly what each way to connect is for.

- Fixed comboboxes staying open after selecting an option with the mouse inside a label, and wrapped interpolated user text in `<Trans>` elements.

- The native apps now connect to your other devices, so playback can be seen, controlled and moved between them.

- Playback starts at full volume on a device where the volume was never saved, instead of at 72%.

- Keep the page background and scrollbar aligned as the playback sidebar opens and closes.

- When the playing track's artwork, title, artist or album changes, the system media controls and the Windows and Android players show the change without restarting the track.

- Lists of albums, artists, playlists and tracks fill the screen from the first moment, also on a large one, where they began with six covers.

- Stop automatically redownloading offline copies on sync, startup, or settings changes. Offline downloads now run only on explicit save actions, and Settings provides an explicit redownload action when saved tracks differ from the chosen audio quality or artwork size.

- Load session, profiles, playback and library together on startup while retaining offline access and compatibility with existing clients.

- Audio files with an embedded CUE sheet tag (Vorbis Comment, APEv2, ID3v2, or MP4) are now split into tracks automatically during import. When an embedded CUE sheet's text encoding is unclear or it cannot be read, the import pauses so you can choose its encoding or retry ignoring the CUE sheet.

- Long track lists scroll smoothly. Each row no longer carries its closed edit and confirmation dialogs, which in a large library held a choice of every album.

- Show Play again next for the current track and anchor the Now Playing shortcut menu to its actions button.

- An image added to an album, artist or playlist is converted where this device converts imports, instead of always on the server.

- The apps show the system's right-click menu only on text fields and selected text, where it offers copy and paste, instead of browser actions everywhere.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- Menu shortcuts sit centred in their own column, apart from submenu chevrons, and items that open a submenu have shortcuts too (L to add to a playlist, X to export, M to merge). Dialog headers and actions stay in place while a long dialog scrolls. Arrow keys, Page Up/Down, and Home/End move across an album's discs as one list and stop at its ends instead of scrolling the page. The player's artist link and settings links show a full focus ring. Keyboard shortcuts keep working while a tooltip shows, and . opens the menu of a focused card in album, artist, and playlist grids. Hidden file pickers no longer take a stop in the Tab order.

- Improve artwork loading placeholders with directional oklab gradients and expanded swatch washes.

- Use the account language on first render so Japanese pages start with the correct font.

- Albums number their tracks and playlists their places, in a column wide enough for every number. Other track lists show no number: the artwork plays the track, and shows which one plays now, as the number of a numbered list does. The playing track's row is tinted and its title takes the accent color.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

- The Windows app shows the playing track's artwork in the system media controls.

## 0.2.1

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
