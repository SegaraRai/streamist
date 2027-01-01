# Streamist CLI

Import, download, organize and play the music of your [Streamist](https://github.com/SegaraRai/streamist)
instance from the command line. Useful for large imports, for scripts, and for AI agents that run
commands on your computer.

## Install

With Node.js 26 or later:

```sh
npm install -g @streamist/cli
```

Without Node.js, download the `streamist-cli` archive for your platform from
[GitHub Releases](https://github.com/SegaraRai/streamist/releases) and keep its files together in
one directory. Archives exist for Windows x64, Linux x64 and arm64, and macOS arm64.

## Sign in

```sh
streamist login streamist.example.com
```

Press Enter to open the sign-in page in your browser, or open the link it prints in any browser on the
same computer, and choose what the CLI may do.

Over SSH, the link works in a browser on any computer: approve the sign-in there, then paste the code
it shows into the terminal. Where the CLI cannot tell that your browser is on another computer, such
as in a container, ask for the code with `streamist login streamist.example.com --code`.

The sign-in is kept in your operating system's credential store. On Linux that is the Secret Service,
which desktop environments provide. Servers and containers usually have none; there the CLI keeps the
sign-in unencrypted in `~/.config/streamist/credentials`, in a file that only your user can read, and
says so when you sign in. If the Secret Service exists but cannot be unlocked, set
`DBUS_SESSION_BUS_ADDRESS=disabled:` while signing in to use the file.

To use several servers or users, give each a name:

```sh
streamist login streamist.example.com --account work
streamist account list
streamist account use work
streamist album list --account default
```

Commands use the account you selected with `account use`, or the one named with `--account`.
`streamist logout` ends the sign-in but remembers the account; `streamist account remove NAME`
forgets it too.

## Import music

```sh
streamist upload "D:\Music\Album" --dry-run
streamist upload "D:\Music\Album"
```

The path is a CUE sheet, an audio file or a directory. `--dry-run` shows the plan without
uploading:

- Each CUE sheet becomes one import, with the audio it names, even if the file extension differs.
- When multiple CUE sheets in a directory reference the same audio, the one with the most index
  points and gaps is used (breaking ties by metadata count). The others are skipped and reported by
  the CLI. To use a specific CUE sheet, pass its path instead of the directory.
- Loose audio not referenced by any CUE sheet is split into one import per album based on file tags.
  Albums with the same title are kept separate if their album artists differ, and files without an
  album title are grouped into one import. With `--album`, all files are added to the specified
  album.
- Alternate-format duplicates of audio referenced by a CUE sheet (such as `disc.flac` alongside
  `disc.wav`) are skipped and reported by the CLI.
- Images in a directory become artwork, and `.log`, `.txt`, `.nfo`, `.md`, `.pdf` and `.lrc` files
  attachments of the album (up to 200 MiB, or 1 MiB for `.lrc`). Companion files matching a CUE
  sheet or audio filename stem (such as `Disc1.log` for `Disc1.cue`) are attached to that import.
  Unmatched companion files attach to the sole CUE sheet or sole import; in multi-import
  directories, they are skipped and reported by the CLI.
- An `.lrc` file matching a loose audio filename stem (such as `01 Intro.lrc` for `01 Intro.flac`)
  is also used as that track's lyrics, taking precedence over embedded lyrics tags.

| Option                    | Effect                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `--transcode local`       | Convert on this computer instead of on the server                                          |
| `--album ID`, `--disc N`  | Add the tracks to an existing album                                                        |
| `--cue-encoding ENCODING` | The text encoding of the CUE sheets, such as `shift_jis`, when it cannot be told from them |

If the encoding of a CUE sheet is unclear, the one in which it names existing audio files is used. If
that does not settle it, the upload stops and shows how each candidate reads, so you can pick the
right one.

Each import prints its job ID. Follow it with `streamist job get JOB_ID`, list recent ones with
`streamist job list`, and try failed files again with `streamist job retry JOB_ID`.

### Converting on your computer

`--transcode local` suits large libraries and files longer than four hours, which the server does
not take. The converter comes with the CLI on the platforms listed above, and needs nothing else. If
a file fails, it is marked as failed instead of being sent to the server. To convert it there after
all, run `streamist job retry JOB_ID` and then `streamist job cloud JOB_ID`.

On other platforms, build the converter from a checkout with
`cargo build --release -p streamist-transcoder --no-default-features`, and name it with
`--transcoder PATH` or the `STREAMIST_TRANSCODER` environment variable.

### Checking files against the library

```sh
streamist hash "D:\Music\Album"
streamist library query "SELECT id, title, file_name FROM tracks WHERE pcm_sha256 = 'HASH'"
```

`hash` prints the SHA-256 of the decoded audio of each track that importing the path would make, cut
with the CUE sheet if there is one. The library records the same hash as `pcm_sha256`, so you can find
out whether it already has the audio, even with other tags or in another lossless format. It runs on
your computer and needs no sign-in. `--cue-encoding` works as for `upload`, and
`--ignore-embedded-cue` hashes a file as one track although it holds a CUE sheet.

Lossy files, such as MP3, decode slightly differently in every decoder, so their hashes match only
those from Streamist itself, and another version of it may give others. `streamist guide queries`
says how the hash is made.

## Download music

```sh
streamist search "album title"
streamist download ALBUM_ID -o "D:\Downloads"
streamist download TRACK_ID PLAYLIST_ID --quality encoded
```

`download` takes the IDs of tracks, albums, artists, playlists, images and attachments. It saves your
original files, or the converted ones with `--quality encoded`, into `Artist/Album/` folders. Tracks
cut from one file with a CUE sheet share that one original.

Files that are already there with the same size are skipped unless you pass `--force`. `--artwork`
adds the artwork, `--attachments` adds the files kept with each album, such as rip logs and
booklets, and `--flat` leaves out the folders.

`streamist link ID` prints download links instead. They work for about 15 minutes without signing
in, so keep them private.

## Organize the library

```sh
streamist album get ALBUM_ID
streamist track update TRACK_ID --set title=Intro --set trackNumber:=1
streamist album update ALBUM_ID --patch '{"releaseDate":{"value":"2024-01-01","precision":"year"}}'
streamist track batch-update --query "live tag:demo" --add-tag TAG_ID --dry-run
streamist album merge DUPLICATE_ID ALBUM_ID --dry-run
streamist album merge BONUS_DISC_ID ALBUM_ID --disc 1:2
streamist artist merge DUPLICATE_ID ARTIST_ID
streamist artist split ARTIST_ID --parts '[{"artistId":"…"},{"createName":"B","role":"featured","leadingJoin":" feat. "}]' --dry-run
streamist playlist create "Road trip" TRACK_ID TRACK_ID
streamist tag create "Live"
streamist image upload album ALBUM_ID cover.jpg
streamist image role album ALBUM_ID artwork IMAGE_ID
streamist attachment add ALBUM_ID rip.log Booklet.pdf
streamist attachment list ALBUM_ID
streamist profile create Kids --default hidden
streamist profile rules set PROFILE_ID --include album:ALBUM_ID --exclude tag:TAG_ID
```

- `--set key=text` sets a text, and `--set key:=json` a number, `null`, a list or an object.
- `lyrics` takes plain text, or LRC (`[mm:ss.xx]` before each line) for lyrics that follow the music:
  `--set "lyrics=$(cat song.lrc)"`, or `--set "lyrics=$(Get-Content -Raw song.lrc)"` in PowerShell.
- Deleting, merging and `library repair` ask first; pass `--yes` in scripts.
- Merges and edits of many tracks cannot be undone. `--dry-run` shows what they would change, without
  changing it. `--query` chooses tracks with that text in the title or an artist name.
- `profile rules set` replaces all rules of the profile.

Commands act as the owner, who sees the whole library. To read or play as a managed profile, pass
`--profile NAME` (or its ID), set `STREAMIST_PROFILE`, or save one for the account with
`streamist profile use NAME`; `streamist profile use owner` goes back. Each profile has playback of
its own, and a managed profile only views the library. `streamist profile list` marks the profile
in use.

- Edits accept `--base-revision N`, which makes them fail if the library changed after you read it.

`streamist library check` looks for inconsistencies, and `streamist library repair` fixes them.
`streamist library usage` shows how much the library stores.

### Ask the library anything

`library query` runs one read-only SQL `SELECT` over the library, and the `queries` guide lists
the tables and shows examples:

```sh
streamist guide queries
streamist library query "SELECT release_year, count(*) AS albums FROM albums GROUP BY 1 ORDER BY 1"
```

The tables `plays` and `track_plays` hold what you played. They exist only if you let the CLI see
your playback history when you signed in; to allow it later, change the CLI's permissions under
Connected apps in Settings.

```sh
streamist library query "SELECT t.title, p.play_count, p.last_played_at FROM track_plays p JOIN tracks t ON t.id = p.track_id ORDER BY 2 DESC LIMIT 20"
```

### Keep to your conventions

```sh
streamist policy
streamist guide
streamist guide credits
```

`policy` prints how you want your library organized, which you write in Settings in your browser and
agents read before they edit. `guide` lists Streamist's own recommendations, or prints one.

## Control playback

```sh
streamist playback status
streamist playback devices
streamist playback play TRACK_ID
streamist playback transfer DEVICE_ID
```

The music plays on your signed-in devices, not in the terminal. `pause`, `next`, `previous`, `seek`,
`volume`, `queue`, `enqueue`, `shuffle` and `repeat` work the same way.

## Accounts and invitations

`streamist signins list` shows the browsers, apps and passkeys of your account, and ends the ones
you no longer use. The owner of the instance can list its members with `streamist members` and make
an invitation link with `streamist invite`.

## Scripts and agents

Add `--json` to any command for machine-readable output, and `--help` for its options.

To run without a saved account, set `STREAMIST_ORIGIN` to the instance's address and
`STREAMIST_ACCESS_TOKEN` to an access token. With `STREAMIST_ORIGIN` alone, the CLI signs in through
the browser for that run only. `--account` takes precedence over both.

## Development

From a checkout, build with `vp run @streamist/cli#build` and run
`node packages/cli/dist/streamist.mjs`, which also finds a transcoder in `target/release` or
`target/debug`. How the packages are built and published is in
[Operations](https://github.com/SegaraRai/streamist/blob/main/docs/OPERATIONS.md).
