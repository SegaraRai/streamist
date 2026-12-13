# Streamist

Your own music streaming service, hosted on your Cloudflare account.

Upload your library once and play it from the browser, the Windows and Android apps, or the
command line. Streamist is for you and the few people you invite: there is no public sign-up,
no plan, and no storage quota beyond what your Cloudflare account allows.

## Features

- Lossless and lossy sources: FLAC, WAV, AIFF, ALAC, AAC, MP3, Vorbis, Monkey's Audio, TAK,
  TTA, and WavPack, with CUE sheets for single-file albums. Tracks are transcoded to Opus for
  streaming; the originals stay downloadable.
- Albums with multiple discs and editions, artist credits and aliases, playlists, tags, and
  artwork in most image formats, including HEIC, AVIF, and JPEG XL.
- Profiles that show only part of the library, for example for family members or for work.
- Offline playback in the web app (installable as a PWA) and in the native apps.
- Passkey sign-in; no passwords.
- Built for AI agents: connect an MCP client to `https://<your host>/mcp`, or let an agent drive
  the CLI, to search, organize, and import music. Streamist itself has no AI features.

## Host your own instance

Fork this repository and follow [Deploying an instance](deploy/README.md). GitHub Actions
deploys every push to `main` of your fork to your Cloudflare account. Then open your hostname
and create the owner account with the bootstrap token.

## Clients

The apps and the CLI work with any Streamist instance; enter your instance's address when you
sign in.

- **Web**: your instance's hostname, installable as a PWA.
- **Windows and Android**: download from [GitHub Releases](https://github.com/SegaraRai/streamist/releases).
- **CLI**: `npm install -g @streamist/cli`, or a standalone archive from GitHub Releases. See
  [the CLI guide](packages/cli/README.md).

## Development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The design is described in
[Concept](docs/CONCEPT.md), [Architecture](docs/ARCHITECTURE.md), and
[Decisions](docs/DECISIONS.md).
