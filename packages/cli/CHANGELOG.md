# @streamist/cli

## 0.2.1

### Patch Changes

- The npm packages are now published through npm's trusted publishing, which ties each version to this repository's release workflow instead of a stored token.

- Updated dependencies:
  - @streamist/cli-darwin-arm64@0.2.1
  - @streamist/cli-linux-arm64@0.2.1
  - @streamist/cli-linux-x64@0.2.1
  - @streamist/cli-win32-x64@0.2.1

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
  - @streamist/cli-darwin-arm64@0.2.0
  - @streamist/cli-linux-arm64@0.2.0
  - @streamist/cli-linux-x64@0.2.0
  - @streamist/cli-win32-x64@0.2.0
