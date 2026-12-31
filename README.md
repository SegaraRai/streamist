# Streamist

![Streamist: your own music streaming service, on your own Cloudflare account](docs/images/header.webp)

Upload your music once, and play it anywhere: in the browser, in the Windows and Android apps, or
from the command line. An instance is for you and the few people you invite. There is no public
sign-up, no plan and no subscription to Streamist; you pay Cloudflare for what your instance uses.

**[Website](https://streamist.app/)** ·
**[Set up your instance](#set-up-your-instance)** ·
**[Get the apps](#get-the-apps)** ·
**[Connect an AI agent](#connect-an-ai-agent)** ·
**[What's new](https://github.com/SegaraRai/streamist/releases)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/albums-dark.webp">
  <img src="docs/images/albums-light.webp" alt="The Albums page: rows of album covers, with the player at the bottom">
</picture>

## Your collection, as you keep it

- **Import what you have.** FLAC, WAV, AIFF, ALAC, AAC, MP3, Vorbis, Opus, Monkey's Audio, TAK,
  TTA and WavPack, and whole albums in one file with a CUE sheet. Streamist reads the tags, the
  embedded artwork and lyrics, and makes compact Opus versions for streaming.
- **Keep the originals.** Your files stay as you uploaded them, and you can download them again at
  any time. What you delete waits in the trash for 30 days, and the library's data is backed up
  daily.
- **Get the details right.** Albums with several discs and editions, artists with credits and
  aliases, playlists, tags, and artwork and booklet scans in most image formats, including HEIC,
  AVIF and JPEG XL. Albums also keep rip logs, notes and PDF booklets. Duplicate artists and albums can be merged, and an artist such as "A feat. B" can be
  split.
- **Show part of the library.** A profile hides albums, tracks or tags, for example for work or for
  the living room. Profiles are a view, not a lock: anyone signed in to your account can switch.

## Listening, wherever you are

![Now Playing on a computer, with lyrics that follow the music, and on a phone](docs/images/player.webp)

- **Play across devices.** See what plays on your other devices, control it from any of them, and
  move playback from one to another without losing the queue or the position.
- **Hear albums as they were made.** Tracks follow each other without a gap, and volume
  normalization, if you turn it on, evens out loud and quiet albums.
- **Sing along.** Timed lyrics, from the tags or from LRC files, follow the music. Click a line to
  play from there.
- **Listen offline.** Save tracks, albums and playlists on a device. In the apps the
  whole library is always there, and edits you make offline are sent when you are back online.
- **Look back.** Streamist remembers what you played, on every device and offline too. It is yours
  alone to see, and to erase; an agent reads it only if you allow it.

## Share it with people and agents you trust

- **Invite others.** Each person gets their own account with their own library.
- **Sign in without a password**, with passkeys.
- **Let an AI agent do the tidying.** Connect an agent of your choice, and it can search, correct
  and organize your library, and answer questions about it, with the permissions you give it.
  Streamist itself contains no AI.

The albums and artists in the pictures are fictional.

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

The Windows and Android apps say when a new version is out, and can install it for you; the portable
archive links to the download.

The Windows app and the command line can also convert imports on your computer instead of on the
server, which suits a large library and files longer than four hours.

## Connect an AI agent

- **Agents that support remote MCP servers:** add `https://<your instance>/mcp` as a server. You
  sign in and choose what the agent may do: only look, also edit, or more.
- **Agents that run commands on your computer:** install the command line and sign in. It can also
  import and download files.

Settings list every connected agent. You can change what it may do there at any time, or disconnect it.

Under Library policy in Settings you can write down how you want your library organized. Agents read it
before they edit. Where it says nothing, they can consult the guides below.

Then ask for what you would rather not do by hand, such as filling in missing artwork:

```text
Find the albums in my Streamist library that have no artwork. Look up the right cover for each on
the web, show me what you found, and add the ones I approve.
```

An agent can upload images and music through the MCP server too, if you allow uploads and it can
send files over the web. Images it adds are kept as originals, like your own. Other things to ask
for:

- "Find artists that are in my library twice under different spellings, and merge them after I have
  checked the list."
- "Add the missing release dates and composers to my classical albums."
- "Make a playlist of the albums I played most last month." This needs your playback history.

## More

- [About Streamist, for users and their agents](guides/STREAMIST.md)
- [Entering metadata: recommended conventions](guides/METADATA.md)
- [Moving a library from another player or service](docs/IMPORT.md)
- [Crediting artists: a recommended convention](guides/CREDITS.md)
- [Querying the library with SQL](guides/QUERIES.md)
- [What Streamist is and is not](docs/CONCEPT.md)
- [Developing Streamist](docs/DEVELOPMENT.md), its [architecture](docs/ARCHITECTURE.md) and
  [decisions](docs/DECISIONS.md)

## License

Streamist is available under the [MIT License](LICENSE). The TAK and TTA decoders in `crates/tak` and
`crates/tta`, ported from FFmpeg, are under the LGPL 2.1 or later. The converter that ships with the
apps, the command line and the server also contains other open-source libraries; their licenses come
with it and are in [LICENSES.txt](crates/transcoder/LICENSES.txt).
