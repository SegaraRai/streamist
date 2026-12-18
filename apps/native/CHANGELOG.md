# @streamist/native

## 0.3.0

### Minor Changes

- Settings show how to connect an AI agent: the address of the MCP server, and how to install the command line and sign in.

- Closing the page or the app while music is being uploaded, or while files wait for their upload, asks first.

- The Windows app ships the transcoder and can convert imports on the computer instead of on the server, as Settings let you choose. It keeps the originals it uploads until they are converted, goes on after a restart, and takes audio longer than four hours.

- The files chosen for an import are all stored before the first is uploaded. After Streamist is closed, the upload goes on the next time it opens, and an import is made only once all its files are there, so that no album is imported with gaps. Uploads also keep going while other pages are shown.

- Streamist can be used from the keyboard. Everything that takes the focus shows the same ring, in a color that stays readable whatever the accent color. Arrow keys walk track lists, album grids, the queue, and menus with their submenus, and a menu or dialog hands the focus back when it closes. Single keys control playback and open search and the queue; `?` lists them, and Settings turns them off.

- Pages of a library of thousands of tracks open quickly and no longer run the server out of memory. The server sends only what a page shows, and the app opens the rest from this device and fetches only what changed since.

- Streamist is available under the MIT License. Settings show its version, and the server's when an installed app differs from it, and list the licenses of the open-source libraries it is built with. The CLI and the Windows app come with the licenses of the program that converts music on your computer.

- An import that waits for a computer to convert it can be handed to the server or removed: in the import history, with `streamist job cloud` and `streamist job remove`, or by an agent.

- On Windows, the music saved offline can be kept in another folder, for example on another drive. Changing it in Settings moves what is already saved. While that drive is missing, music is streamed and nothing is forgotten.

### Patch Changes

- Album, artist and playlist cards have a menu button, which also opens from the keyboard's menu key, and Tab no longer stops at their title, which links where the artwork does. Icon buttons show their name when the pointer or the keyboard rests on them. On a small screen the profile switcher no longer hides behind the navigation bar, settings rows keep their icon beside their first lines, and the AI agent settings say more plainly what each way to connect is for.

- The native apps now connect to your other devices, so playback can be seen, controlled and moved between them.

- Playback starts at full volume on a device where the volume was never saved, instead of at 72%.

- Lists of albums, artists, playlists and tracks fill the screen from the first moment, also on a large one, where they began with six covers.

- Long track lists scroll smoothly. Each row no longer carries its closed edit and confirmation dialogs, which in a large library held a choice of every album.

- The apps show the system's right-click menu only on text fields and selected text, where it offers copy and paste, instead of browser actions everywhere.

- Play music in the Windows app again: it opened no streamed track. A device that cannot start playing after a switch now shows as paused to your other devices, and the device menu highlights this device while another tab plays.

- Albums number their tracks and playlists their places, in a column wide enough for every number. Other track lists show no number: the artwork plays the track, and shows which one plays now, as the number of a numbered list does. The playing track's row is tinted and its title takes the accent color.

- Files can be uploaded from the web app and the native apps again. The pages' security policy blocked both the checksum of a file and its upload, and the bucket refused uploads from the native apps.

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
