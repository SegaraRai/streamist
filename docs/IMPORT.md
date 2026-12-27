# Importing a library

To add music files normally, use the Import page or `streamist upload` instead of this guide.

This guide covers migrating an entire library—including playlists, release dates, credits, and
tags—from an older Streamist instance, another music player, or another service. The import
endpoint only accepts Streamist's data model: you (or an agent) must write a migration script
that reads the source library, transforms it into Streamist's schema, and uploads it. The script
runs externally; no conversion happens on Cloudflare.

The import endpoint is only active when an import token is configured: set
`STREAMIST_MIGRATION_IMPORT_TOKEN` (see [deploy/README.md](../deploy/README.md)) and deploy.
Remove the token and redeploy once the import completes.

## Steps

1. **Look up the account.** Every imported entity must reference its owner's user ID.

   ```http
   GET /internal/import/users/<username>
   Authorization: Bearer <token>
   ```

   Returns `{ "ok": true, "data": { "id": "<userId>", "username": "<username>" } }`.

2. **Upload the media** to the instance's R2 bucket (`<prefix>-media`) using your R2 S3
   credentials, under the `users/<userId>/` prefix. Any key layout under that prefix is accepted
   (for example, `users/<userId>/imported/<sha256>`). The import endpoint verifies that each
   referenced object exists and matches the byte size declared on the entity, and rejects keys
   outside `users/<userId>/`.

3. **Send the library in batches.**

   ```http
   POST /internal/import/users/<userId>/library
   Authorization: Bearer <token>
   Idempotency-Key: <a key unique to this batch, at most 256 characters>
   Content-Type: application/json
   ```

   Returns `{ "ok": true, "data": { "outcome": "applied", "revision": 12, "count": 500 } }`.
   Resending a batch with the same `Idempotency-Key` is a no-op and returns `"duplicate"`, making
   retries safe after failures. A rejected batch writes nothing and returns HTTP 400 with
   validation details in `error.details.errors`, or HTTP 409 if it violates a database-level
   constraint.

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
[packages/core/src/ingest/library-import.ts](../packages/core/src/ingest/library-import.ts) defines
the request schema, and [packages/core/src/library/entities.ts](../packages/core/src/library/entities.ts)
defines each entity type. Each array accepts at most 500 items. Each batch:

- **Is applied atomically** as a single library revision. Clients perform a full library reload
  rather than replaying individual events.
- **Preserves supplied metadata.** Entities retain their client-generated UUIDv7 IDs, `createdAt`,
  and `updatedAt` timestamps. Re-sending an existing entity ID replaces the stored record,
  allowing a script to fix a batch by resubmitting it with a new `Idempotency-Key`.
- **Supports intra-batch and cross-batch references in any order.** Referenced entities must
  appear in the same batch or an earlier batch: an album's artists and tags, a track's album and
  source file, an image's owner and source file, an attachment's album and source file, and a
  variant's track or image.
- **Cannot include accounts** (`user` entities): accounts must be created through registration on
  the instance.
- **Enforces standard library validation:** tag names must be unique, image and attachment counts
  must stay within configured limits, and each album can have at most one artwork image.

### What each entity needs

| Entity         | Notes                                                                                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artist`       | Credits reference artists by ID; deduplicate artists before importing.                                                                                                              |
| `tag`          | Names must be unique (case- and width-insensitive).                                                                                                                                 |
| `album`        | `credits` requires a primary artist. `discs` stores disc titles and catalog numbers. The album stores the release date.                                                             |
| `track`        | Requires an audio analysis in `trackAnalyses` within the same batch unless one already exists in the library. Set `releaseDate` only when it differs from the album's release date. |
| `source`       | One per import or folder; `kind` may be `migration`.                                                                                                                                |
| `sourceFile`   | The original file. A track split from a CUE sheet references its audio file, which references the CUE sheet via `cueSheetFileId`.                                                   |
| `audioVariant` | Encoded audio played by clients: WebM Opus, `stream` at ~96 kb/s and `download` at ~192 kb/s.                                                                                       |
| `image`        | Requires a color palette; `role: "artwork"` marks it as the cover image.                                                                                                            |
| `imageVariant` | AVIF renditions of an image; clients select the appropriate variant by width.                                                                                                       |
| `attachment`   | A supplemental file attached to an album, such as a rip log or booklet. Its `sourceFile` must have kind `supplemental`; `name` must include the file extension.                     |
| `playlist`     | Entries reference tracks by ID; a track may appear more than once.                                                                                                                  |

### Measuring audio and images

You can use Streamist's transcoder to generate audio analyses, color palettes, and Opus/AVIF
variants for your migration script. Running
`streamist-transcoder local INPUT < request.json > result.json` (bundled in the `@streamist/cli`
native packages, or built from `crates/transcoder`) processes a local file using the same
pipeline as normal uploads: it encodes each output, uploads it to the presigned R2 URL specified
in the request, and outputs each artifact's byte size, SHA-256 hash, analysis, or palette. See
[crates/transcoder/README.md](../crates/transcoder/README.md) for the request format. Output
fields use `snake_case`; see
[apps/api/src/jobs/transform-contract.ts](../apps/api/src/jobs/transform-contract.ts) for how the
API maps them into analyses, palettes, and track fields, and maps `raw_tags` into
`sourceFileTags`.

## Afterwards

Run `streamist library check` to verify library consistency. Then remove
`STREAMIST_MIGRATION_IMPORT_TOKEN` and redeploy to disable the import endpoint.
