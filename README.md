# Streamist

Your own music streaming service, on your own Cloudflare account.

Upload your music once, and play it anywhere: in the browser, in the Windows and Android apps, or
from the command line. An instance is for you and the few people you invite. There is no public
sign-up, no plan and no subscription to Streamist; you pay Cloudflare for what your instance uses.

## What you can do

- **Import what you have.** FLAC, WAV, AIFF, ALAC, AAC, MP3, Vorbis, Opus, Monkey's Audio, TAK,
  TTA and WavPack, and whole albums in one file with a CUE sheet. Streamist reads the tags and
  the embedded artwork, makes compact Opus versions for streaming, and keeps your original files,
  which you can download again at any time.
- **Keep it organized.** Albums with several discs and editions, artists with credits and aliases,
  playlists, tags, and artwork and booklet scans in most image formats, including HEIC, AVIF and
  JPEG XL. Duplicate artists and albums can be merged.
- **Play across devices.** See what plays on your other devices, control it from any of them, and
  move playback from one to another without losing the queue or the position.
- **Look back.** Streamist remembers what you played, on every device and offline too. It is yours
  alone to see, and to erase; an agent reads it only if you allow it.
- **Listen offline.** Save tracks, albums and playlists on a device. The library itself is always
  there, and edits you make offline are sent when you are back online.
- **Show part of the library.** A profile hides albums, tracks or tags, for example for work or for
  the living room. Profiles are a view, not a lock: anyone signed in to your account can switch.
- **Invite others.** Each person gets their own account with their own library.
- **Sign in without a password**, with passkeys.
- **Let an AI agent do the tidying.** Connect an agent of your choice, and it can search, correct
  and organize your library with the permissions you give it. Streamist itself contains no AI.

## Set up your instance

You need:

- a Cloudflare account on the Workers Paid plan, with R2 enabled
- a domain on that account, for an address such as `streamist.example.com`
- a GitHub account, if you want updates to deploy themselves (recommended)

The easiest way is to ask a coding agent that can run commands on your computer:

```text
Set up Streamist for me, following https://github.com/SegaraRai/streamist/blob/HEAD/deploy/README.md
```

It asks which address to use, gives you links to approve, and ends with a setup link where you
choose a username and register your passkey. To do it yourself, follow
[the same guide](deploy/README.md).

To update later, sync your fork on GitHub; it deploys the new version by itself.

## Get the apps

The apps and the command line work with any instance. Enter your instance's address when you sign
in.

| Where        | How                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Web          | Open your instance's address. The browser can install it as an app.                                                         |
| Windows      | Download the installer or the portable archive from [GitHub Releases](https://github.com/SegaraRai/streamist/releases).     |
| Android      | Download the APK from [GitHub Releases](https://github.com/SegaraRai/streamist/releases).                                   |
| Command line | `npm install -g @streamist/cli`, or a standalone archive from GitHub Releases. See [the CLI guide](packages/cli/README.md). |

The Windows app and the command line can also convert imports on your computer instead of on the
server, which suits a large library and files longer than four hours.

## Connect an AI agent

- **Agents that support remote MCP servers:** add `https://<your instance>/mcp` as a server. You
  sign in and choose what the agent may do: only look, also edit, or more.
- **Agents that run commands on your computer:** install the command line and sign in. It can also
  import and download files.

You can see every connected agent in Settings and disconnect it there.

## More

- [Moving a library from another player or service](docs/IMPORT.md)
- [What Streamist is and is not](docs/CONCEPT.md)
- [Developing Streamist](docs/DEVELOPMENT.md), its [architecture](docs/ARCHITECTURE.md) and
  [decisions](docs/DECISIONS.md)

## License

Streamist is available under the [MIT License](LICENSE). The TAK and TTA decoders in `crates/tak` and
`crates/tta`, ported from FFmpeg, are under the LGPL 2.1 or later. The converter that ships with the
apps, the command line and the server also contains other open-source libraries; their licenses come
with it and are in [LICENSES.txt](crates/transcoder/LICENSES.txt).
