# Streamist CLI

Imports, downloads and edits music in a Streamist library from the command line.

```powershell
streamist login https://streamist.example.com
streamist upload D:\Music\Album --transcode local
streamist login https://streamist.example.com --account second
streamist account list
streamist account use second
streamist upload D:\Music\Album --account default
streamist logout --account second
streamist account remove second
```

Open the sign-in link in a browser on the same computer. The CLI stores refresh tokens in
the operating system credential store. Each name identifies one server and user. Login uses
`default` unless named. Upload and logout use the selected account or fall back to
`default`. Logout keeps the registration. Remove it before reusing a name for another user.

For automation, set both `STREAMIST_ORIGIN` and `STREAMIST_ACCESS_TOKEN`. Setting only the origin
starts a temporary browser session. Explicit `--account` ignores both environment variables.

`PATH` is a CUE sheet, an audio file or a directory. Each CUE sheet becomes one import with the
audio it references, even when the extension differs. Images in a directory that holds a single
import become its artwork. Loose audio without a CUE sheet becomes one import. Use `--dry-run` to
see the plan. `--album` and `--disc` add the tracks to an existing album. Each import prints one
JSON line with its job ID. When a CUE sheet's text encoding cannot be told from its bytes, the
upload stops and lists what each candidate encoding reads; pass `--cue-encoding` with the right one,
such as `--cue-encoding shift_jis`.

## Downloading

```powershell
streamist search "album title"
streamist download ALBUM_ID -o D:\Downloads
streamist download TRACK_ID IMAGE_ID --quality encoded
streamist link ARTIST_ID --json
```

`download` accepts track, album, artist, playlist and image IDs. Collections expand to their
tracks. `--quality original` (the default) saves the uploaded files, so tracks cut from one CUE
image share a single file. `--quality encoded` saves the transcoded download. Files go into
`Artist/Album/` folders unless `--flat`; existing files of the same size are skipped unless
`--force`. `--artwork` adds album and playlist artwork. `link` prints temporary URLs that work
for about 15 minutes without signing in; keep them private.

## Library commands

Run `streamist --help` and `streamist <command> --help` for the full list. Every command accepts
`--json` for scripts and `--account NAME`.

```powershell
streamist album get ALBUM_ID
streamist track update TRACK_ID --set title=Intro --set trackNumber:=1
streamist album update ALBUM_ID --patch '{"releaseDate":{"value":"2024-01-01","precision":"year"}}'
streamist artist merge SOURCE_ID TARGET_ID
streamist playlist create "Road trip" TRACK_ID TRACK_ID
streamist image upload album ALBUM_ID cover.jpg
streamist image role album ALBUM_ID artwork IMAGE_ID
streamist job list
```

```powershell
streamist album delete ALBUM_ID
streamist album merge SOURCE_ID TARGET_ID
streamist image move IMAGE_ID album ALBUM_ID --role artwork
streamist tag create "Live"
streamist job retry JOB_ID
streamist profile create Kids --default hidden
streamist profile rules set PROFILE_ID --include album:ALBUM_ID --exclude tag:TAG_ID
streamist library check
streamist user update --locale ja-JP
```

`library query` runs one read-only SQL `SELECT` over what the library shows, such as the albums of
each year; `library query --schema` lists the tables:

```powershell
streamist library query "SELECT release_year, count(*) AS albums FROM albums GROUP BY 1 ORDER BY 1"
```

`delete`, `merge` and `library repair` ask first; pass `--yes` in scripts. `profile rules set`
replaces every rule of the profile. `--set key=text` sets a string and `--set key:=json` a number, `null`, array or object. Edits apply
to the current library revision; pass `--base-revision N` to fail instead when the library changed
after you read it. `artist merge` shows a preview and asks before deleting the source artist; use
`--yes` in scripts.

## Installing

Install `@streamist/cli` from npm on Node.js 26 or later, or download the standalone archive for
your platform from GitHub Releases. The archive runs without Node.js. Keep `streamist`,
`streamist-transcoder` and `streamist-keyring.node` together in one directory.

## Transcoding

`--transcode cloud` (the default) leaves encoding to Containers. `--transcode local` encodes on
this computer with the transcoder installed alongside the CLI, or shipped in the standalone archive, for Windows x64, Linux x64 and
arm64, and macOS arm64. Every codec is compiled in, so nothing else is needed. Elsewhere, build
one with `cargo build --release -p streamist-transcoder --no-default-features` and pass it with
`--transcoder PATH` or `STREAMIST_TRANSCODER`.

Local transcoding never falls back to Containers. If encoding fails, the job item is marked
failed. Retrying the job makes the item pending again for another local run.

## Development

Build with `vp run @streamist/cli#build` and run `node packages/cli/dist/streamist.mjs`. From a
checkout the CLI also finds `target/release` or `target/debug` builds of the transcoder.
Each platform's binary ships in its own package under `packages/cli-native/`, which `@streamist/cli` lists as an
optional dependency. `.github/workflows/build.yml` builds the binaries, copies them into those
packages and packs them; the Release workflow publishes them. See `docs/OPERATIONS.md`.
