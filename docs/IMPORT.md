# Importing a library

To add music files, use the Import page or `streamist upload`; they need nothing from this guide.

This guide is for moving a whole library, with its playlists, dates, credits and tags, from an older
Streamist, another player, or another service. An import endpoint takes it in, but knows only
Streamist's own data model: you, or a coding agent working for you, write the tool that reads the
old library, converts it, and sends it. The tool runs wherever you like; nothing is converted on
Cloudflare.

The endpoint exists only while the instance has an import token: set
`STREAMIST_MIGRATION_IMPORT_TOKEN` (see [deploy/README.md](../deploy/README.md)) and deploy.
Remove it and deploy again when the import is done.

## Steps

1. **Find the account.** Every entity names the user who owns it.

   ```http
   GET /internal/import/users/<username>
   Authorization: Bearer <token>
   ```

   answers `{ "ok": true, "data": { "id": "<userId>", "username": "<username>" } }`.

2. **Upload the media** to the instance's R2 bucket (`<prefix>-media`) with your R2 S3
   credentials, under `users/<userId>/`. Any layout below that prefix works, for example
   `users/<userId>/imported/<sha256>`. The import checks that each object it names exists and
   has the size the entity gives, and refuses keys outside the prefix.

3. **Send the library in batches.**

   ```http
   POST /internal/import/users/<userId>/library
   Authorization: Bearer <token>
   Idempotency-Key: <a key unique to this batch, at most 256 characters>
   Content-Type: application/json
   ```

   It answers `{ "ok": true, "data": { "outcome": "applied", "revision": 12, "count": 500 } }`.
   Sending a batch again with the same key changes nothing and answers `"duplicate"`, so a tool
   can retry after any failure. A refused batch answers 400 with the reasons in
   `error.details.errors`, or 409 when it breaks a rule only the database checks, and writes
   nothing.

## Batches

```json
{
  "entities": [],
  "trackAnalyses": [{ "trackId": "…", "analysis": {} }],
  "sourceFileTags": [
    { "sourceFileId": "…", "tags": [{ "format": "vorbis", "key": "MOOD", "value": "Calm" }] }
  ]
}
```

`LibraryImportBatchSchema` in
[packages/core/src/ingest/library-import.ts](../packages/core/src/ingest/library-import.ts) is the exact
contract, and [packages/core/src/library/entities.ts](../packages/core/src/library/entities.ts) defines each
entity. Each list holds at most 500 items. A batch:

- **Is applied whole or not at all,** as one library revision. Clients then load the library
  afresh rather than replay it.
- **Keeps what you give.** Entities keep their IDs (UUIDv7, which you mint), `createdAt` and
  `updatedAt`. An entity whose ID the library already has is replaced, so a tool can correct a
  batch by sending it again under a new key.
- **May refer to anything it holds, in any order, or to anything earlier batches brought.**
  Send referenced entities in the same or an earlier batch: an album's artists and tags, a
  track's album and source file, an image's owner and source file, an attachment's album and source
  file, a variant's track or image.
- **Cannot hold accounts** (`user` entities): accounts are created by registering on the instance.
- **Is checked as edits are:** tag names stay unique, images and attachments stay within their limits,
  and an album has at most one artwork.

### What each entity needs

| Entity         | Notes                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artist`       | Credits name artists by ID; merge duplicates before you import.                                                                                                       |
| `tag`          | Names are unique regardless of width and case.                                                                                                                        |
| `album`        | `credits` needs a primary artist. `discs` hold disc titles and catalog numbers. The album holds the release date.                                                     |
| `track`        | Needs an audio analysis: in `trackAnalyses` of the same batch, unless the library already has one for the track. `releaseDate` only when it differs from the album's. |
| `source`       | One per import or per folder; `kind` may be `migration`.                                                                                                              |
| `sourceFile`   | The original file. A track cut from a CUE sheet names its audio file, which names the sheet in `cueSheetFileId`.                                                      |
| `audioVariant` | The encoded audio clients play: WebM Opus, `stream` at about 96 kb/s and `download` at about 192 kb/s.                                                                |
| `image`        | Needs its palette; `role: "artwork"` makes it the cover.                                                                                                              |
| `imageVariant` | AVIF renditions of an image; clients choose by width.                                                                                                                 |
| `attachment`   | A file kept with an album, such as a rip log or a booklet. Its `sourceFile` has the kind `supplemental`; `name` includes the extension.                               |
| `playlist`     | Entries name tracks; a track may appear more than once.                                                                                                               |

### Measuring audio and images

Audio analyses, palettes and the Opus and AVIF variants are what Streamist's transcoder produces,
and it can produce them for your tool too. `streamist-transcoder local INPUT < request.json >
result.json` (the binary ships with the `@streamist/cli` native packages, or build
`crates/transcoder`) transcodes a local file as uploads do: it encodes each output, uploads it to
the presigned R2 URL the request gives, and prints each output's size, SHA-256, analysis or
palette. [crates/transcoder/README.md](../crates/transcoder/README.md) describes the request. The
result is in the transcoder's snake_case; [apps/api/src/jobs/transform-contract.ts](../apps/api/src/jobs/transform-contract.ts)
shows how the instance turns it into analyses, palettes and track fields, and its `raw_tags` are
what `sourceFileTags` takes.

## Afterwards

Run `streamist library check` to look for inconsistencies in the result. Then remove the import token
and deploy, so that the endpoint disappears.
