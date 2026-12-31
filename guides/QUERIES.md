---
summary: How to query the library with SQL, with the tables and columns, the limits, and examples. Read it before using query_library or `streamist library query`.
---

# Querying the library with SQL

Agents run SQL queries with the `query_library` tool, and CLI users run `streamist library query`.
Each query must be a single read-only `SELECT` or `WITH` statement. Queries apply the selected
profile's visibility rules and cannot modify data.

Use library search instead when looking up items by name: search normalizes spelling, width, and
reading variations that SQL does not.

## Tables

<!-- library-schema -->

Run `streamist guide queries`, or let an agent read this guide with `read_guide`, to see the tables and
columns.

<!-- /library-schema -->

## Limits

Queries run on SQLite inside a Cloudflare Durable Object, which enforces stricter limits than
standard SQLite defaults.

- **Long patterns:** `LIKE` and `GLOB` patterns are limited to 50 bytes (roughly 16 Japanese
  characters). For longer substrings, use `instr(lower(title), lower('text')) > 0` (`instr()` is
  case-sensitive).
- **Text comparison:** `LIKE` and `lower()` perform ASCII-only case folding. All other characters
  compare exact code points (full-width vs. half-width, diacritics, and kana variants do not match).
- **Compound queries:** `UNION`, `INTERSECT`, and `EXCEPT` support at most 5 `SELECT` clauses. Use
  `VALUES (1), (2)` for larger value lists, or group additional `SELECT`s inside subqueries in
  `FROM`.
- **Functions:** `REGEXP`, `median()`, and `percentile()` are not available. Window functions and
  SQLite JSON functions are supported.
- **Result truncation:** Large result sets are truncated; `truncated: true` indicates more rows
  exist. Aggregate, narrow the filter, or paginate with `ORDER BY`, `LIMIT`, and `OFFSET`.

## Writing accurate queries

**Track tags include inherited album tags.** `track_tags` contains both direct and inherited tags,
so query it instead of `album_tags` to find tracks by tag. The `inherited` column distinguishes them.

```sql
SELECT t.id AS track_id, t.title
FROM track_tags tt
JOIN tags g ON g.id = tt.tag_id
JOIN tracks t ON t.id = tt.track_id
WHERE lower(g.name) = 'live'
```

**`artist_id` stores only the first primary artist.** Query the `credits` table (covering both
albums and tracks) to find all contributors.

```sql
SELECT a.id AS artist_id, a.name, c.role, count(*) AS tracks
FROM credits c
JOIN artists a ON a.id = c.artist_id
WHERE c.subject_type = 'track'
GROUP BY a.id, c.role
ORDER BY tracks DESC
LIMIT 50
```

**Multiple tracks can share one source file.** Tracks split from a CUE sheet repeat the full file
size on each track, so sum sizes from `source_files` instead.

```sql
SELECT media_type, count(*) AS files, sum(byte_size) AS bytes
FROM source_files
GROUP BY media_type
```

**Identical audio can be in different files.** Equal `sha256` in `source_files` means the same file;
equal `pcm_sha256` in `tracks` means the same samples, even if the tags or the lossless format differ.

```sql
SELECT pcm_sha256, count(*) AS copies, json_group_array(id) AS track_ids
FROM tracks
WHERE pcm_sha256 IS NOT NULL
GROUP BY pcm_sha256
HAVING count(*) > 1
```

`pcm_sha256` is the SHA-256 of the track's decoded samples before any downmixing or resampling, as
little-endian 32-bit floats (full scale is 1.0) interleaved in the file's channel order. To see
whether local files are already in the library, run `streamist hash PATH` with the CLI, which
hashes each track that importing the path would make, and look up the results:

```sql
SELECT id AS track_id, title, file_name FROM tracks WHERE pcm_sha256 IN ('…', '…')
```

Without the CLI, FFmpeg gives the same hash for a lossless file that is one track:
`ffmpeg -v error -i song.flac -map 0:a:0 -f f32le -c:a pcm_f32le - | sha256sum`. Two cases need care:

- Lossy files, such as MP3 and AAC, decode slightly differently in every decoder. Only Streamist
  gives the same hash, and another version of it may not, so a different hash does not prove that
  the audio differs. For the same file, compare `sha256` in `source_files` instead.
- Tracks split with a CUE sheet run from their `INDEX 01` to that of the next track. The first one
  starts at the beginning of the file. Silence that `PREGAP` and `POSTGAP` add is left out.

**Missing values are represented as `NULL` or absent rows.** For example, an album without artwork
has `artwork_id IS NULL`.

```sql
SELECT id AS album_id, title FROM albums WHERE artwork_id IS NULL ORDER BY title
```

## Using query results for edits

- **Alias ID columns** as `track_id`, `album_id`, `artist_id`, `playlist_id`, or `tag_id` so
  `idColumns` in the response identifies which columns can be passed to other tools.

- **Send back the complete credit list.** Updating credits replaces the entire list, so query all
  credits for the album or track in order with all columns.

  ```sql
  SELECT subject_id AS track_id, position, artist_id, role, credited_as, leading_join, role_label
  FROM credits
  WHERE subject_type = 'track'
  ORDER BY subject_id, position
  ```

- **Do not copy inherited values onto a track.** A track's `title_language` and `release_date` may be
  inherited from its album. When `title_language_from_album` or `release_date_from_album` is `1`, update
  the album instead; setting the field on the track detaches it from future album updates.

  ```sql
  SELECT id AS track_id, title, title_language, release_date
  FROM tracks
  WHERE title_language_from_album = 0 OR release_date_from_album = 0
  ```

- **The text of lyrics and comments is not stored in these tables.** `lyrics_kind` is `lrc`, `plain`,
  or `NULL`, and `has_comment` is `1` or `0`. Fetch the text with `get_track_details`,
  which can also list every tag of the file (`includeRawTags`).
