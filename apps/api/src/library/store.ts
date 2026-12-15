import { trackSourceIndex } from "../jobs/job-tracks.ts";
import { ORDERED_RELATIONS_MIGRATION_SQL } from "../sync/ordered-relations.ts";
import type { LibraryDurableObject } from "./durable-object.ts";

export function migrate(lib: LibraryDurableObject): void {
  lib.sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_state (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      revision INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO library_state(singleton, revision, created_at, updated_at)
    VALUES (1, 0, unixepoch('subsec') * 1000, unixepoch('subsec') * 1000);
    CREATE TABLE IF NOT EXISTS entities (
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      revision INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(entity_type, entity_id)
    );
    CREATE INDEX IF NOT EXISTS entities_revision ON entities(revision);
    CREATE TABLE IF NOT EXISTS sync_events (
      revision INTEGER PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      mutation_id TEXT,
      operation TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mutation_receipts (
      mutation_id TEXT PRIMARY KEY,
      receipt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS migration_batches (
      batch_id TEXT PRIMARY KEY,
      start_revision INTEGER NOT NULL,
      end_revision INTEGER NOT NULL,
      entity_count INTEGER NOT NULL,
      applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
      job_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      command TEXT NOT NULL,
      status TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status);
    CREATE TABLE IF NOT EXISTS job_items (
      item_id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      lease_owner TEXT,
      lease_expires_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS job_items_job ON job_items(job_id);
    CREATE INDEX IF NOT EXISTS job_items_lease ON job_items(status, lease_expires_at);
    CREATE TABLE IF NOT EXISTS artifacts (
      artifact_id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES job_items(item_id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      object_key TEXT,
      checksum TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deletion_outbox (
      object_key TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES (1, unixepoch('subsec') * 1000);
  `);
  const version2 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 2"),
  ][0];
  if (!version2) {
    lib.sql.exec(`
      ALTER TABLE deletion_outbox ADD COLUMN lease_owner TEXT;
      ALTER TABLE deletion_outbox ADD COLUMN lease_expires_at INTEGER;
      ALTER TABLE deletion_outbox ADD COLUMN last_error TEXT;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (2, unixepoch('subsec') * 1000);
    `);
  }
  const version3 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 3"),
  ][0];
  if (!version3) {
    lib.sql.exec(ORDERED_RELATIONS_MIGRATION_SQL);
  }
  const version4 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 4"),
  ][0];
  if (!version4) {
    lib.sql.exec(`
      CREATE TABLE job_commands (
        item_id TEXT PRIMARY KEY REFERENCES job_items(item_id) ON DELETE CASCADE,
        job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
        command TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE
      );
      CREATE INDEX job_commands_job ON job_commands(job_id);
      INSERT INTO job_commands(item_id, job_id, command, idempotency_key)
      SELECT json_extract(command, '$.itemId'), job_id, command,
             json_extract(command, '$.idempotencyKey')
        FROM jobs;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (4, unixepoch('subsec') * 1000);
    `);
  }
  const version5 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 5"),
  ][0];
  if (!version5) {
    lib.sql.exec(`
      DROP TABLE IF EXISTS legacy_image_owners_v5;
      CREATE TABLE legacy_image_owners_v5 (
        owner_type TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        image_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        image_owner_rank INTEGER NOT NULL
      );
      INSERT INTO legacy_image_owners_v5(
        owner_type, owner_id, image_id, position, image_owner_rank
      )
      SELECT owner.entity_type,
             owner.entity_id,
             images.value,
             CAST(images.key AS INTEGER),
             ROW_NUMBER() OVER (
               PARTITION BY images.value
               ORDER BY owner.entity_type, owner.entity_id, CAST(images.key AS INTEGER)
             )
        FROM entities AS owner, json_each(owner.payload, '$.imageIds') AS images
       WHERE owner.deleted = 0
         AND owner.entity_type IN ('album', 'artist', 'playlist');

      ALTER TABLE entities RENAME TO entities_v4;
      DROP INDEX entities_revision;
      CREATE TABLE entities (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        payload TEXT,
        revision INTEGER NOT NULL CHECK (revision >= 0),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(entity_type, entity_id),
        CHECK (
          (entity_type = 'image' AND payload IS NULL) OR
          (entity_type <> 'image' AND payload IS NOT NULL AND json_valid(payload))
        )
      );
      INSERT INTO entities(entity_type, entity_id, payload, revision, deleted, updated_at)
      SELECT entity_type,
             entity_id,
             CASE
               WHEN entity_type = 'image' THEN NULL
               WHEN entity_type IN ('album', 'artist', 'playlist')
                 THEN json_remove(payload, '$.imageIds')
               ELSE payload
             END,
             revision,
             CASE
               WHEN entity_type = 'image' AND NOT EXISTS (
                 SELECT 1 FROM legacy_image_owners_v5 AS owner
                  WHERE owner.image_id = entities_v4.entity_id
                    AND owner.image_owner_rank = 1
               ) THEN 1
               ELSE deleted
             END,
             updated_at
        FROM entities_v4;
      CREATE INDEX entities_revision ON entities(revision);

      CREATE TABLE images (
        image_entity_type TEXT NOT NULL DEFAULT 'image' CHECK (image_entity_type = 'image'),
        image_id TEXT PRIMARY KEY,
        owner_type TEXT NOT NULL CHECK (owner_type IN ('album', 'artist', 'playlist')),
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 512),
        role TEXT CHECK (
          role IS NULL OR
          role = 'artwork' OR
          (role = 'heroBackground' AND owner_type = 'artist')
        ),
        source_file_entity_type TEXT NOT NULL DEFAULT 'sourceFile'
          CHECK (source_file_entity_type = 'sourceFile'),
        source_file_id TEXT NOT NULL,
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        palette_algorithm TEXT NOT NULL CHECK (palette_algorithm = 'oklab-kmeans-v1'),
        dominant_color TEXT NOT NULL CHECK (
          length(dominant_color) = 7 AND substr(dominant_color, 1, 1) = '#'
        ),
        accent_color TEXT NOT NULL CHECK (
          length(accent_color) = 7 AND substr(accent_color, 1, 1) = '#'
        ),
        palette_swatches_json TEXT NOT NULL CHECK (
          json_valid(palette_swatches_json) AND
          json_type(palette_swatches_json) = 'array' AND
          json_array_length(palette_swatches_json) BETWEEN 1 AND 12
        ),
        created_at TEXT NOT NULL,
        FOREIGN KEY(image_entity_type, image_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(owner_type, owner_id)
          REFERENCES entities(entity_type, entity_id),
        FOREIGN KEY(source_file_entity_type, source_file_id)
          REFERENCES entities(entity_type, entity_id)
      );
      CREATE UNIQUE INDEX images_owner_role_unique
        ON images(owner_type, owner_id, role) WHERE role IS NOT NULL;
      CREATE INDEX images_owner_created
        ON images(owner_type, owner_id, created_at DESC, image_id);

      INSERT INTO images(
        image_id, owner_type, owner_id, name, role, source_file_id,
        width, height, palette_algorithm, dominant_color, accent_color,
        palette_swatches_json, created_at
      )
      SELECT image.entity_id,
             owner.owner_type,
             owner.owner_id,
             substr(COALESCE(json_extract(source.payload, '$.filename'), image.entity_id), 1, 512),
             CASE WHEN owner.position = 0 THEN 'artwork' ELSE NULL END,
             json_extract(image.payload, '$.sourceFileId'),
             json_extract(image.payload, '$.width'),
             json_extract(image.payload, '$.height'),
             json_extract(image.payload, '$.palette.algorithm'),
             json_extract(image.payload, '$.palette.dominant'),
             json_extract(image.payload, '$.palette.accent'),
             json_extract(image.payload, '$.palette.swatches'),
             json_extract(image.payload, '$.createdAt')
        FROM entities_v4 AS image
        JOIN legacy_image_owners_v5 AS owner
          ON owner.image_id = image.entity_id AND owner.image_owner_rank = 1
        LEFT JOIN entities_v4 AS source
          ON source.entity_type = 'sourceFile'
         AND source.entity_id = json_extract(image.payload, '$.sourceFileId')
       WHERE image.entity_type = 'image' AND image.deleted = 0;

      DROP TABLE entities_v4;
      DROP TABLE legacy_image_owners_v5;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (5, unixepoch('subsec') * 1000);
    `);
  }
  const version6 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 6"),
  ][0];
  if (!version6) {
    lib.sql.exec(`
      CREATE TABLE media_objects (
        resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'variant')),
        entity_id TEXT NOT NULL,
        object_key TEXT NOT NULL,
        media_type TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(resource_type, entity_id)
      );
      CREATE INDEX media_objects_key ON media_objects(object_key);
      INSERT INTO media_objects(resource_type, entity_id, object_key, media_type, updated_at)
      SELECT CASE entity_type WHEN 'sourceFile' THEN 'source' ELSE 'variant' END,
             entity_id,
             json_extract(payload, '$.objectKey'),
             json_extract(payload, '$.mediaType'),
             updated_at
        FROM entities
       WHERE deleted = 0
         AND entity_type IN ('sourceFile', 'mediaVariant')
         AND json_extract(payload, '$.objectKey') IS NOT NULL;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (6, unixepoch('subsec') * 1000);
    `);
  }
  const version7 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 7"),
  ][0];
  if (!version7) {
    lib.sql.exec(`
      CREATE TABLE media_blobs (
        object_key TEXT PRIMARY KEY,
        media_type TEXT NOT NULL CHECK (length(trim(media_type)) BETWEEN 1 AND 255),
        byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
        sha256 TEXT CHECK (
          sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')
        ),
        created_at TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      INSERT OR IGNORE INTO media_blobs(
        object_key, media_type, byte_size, sha256, created_at, updated_at
      )
      SELECT json_extract(payload, '$.objectKey'),
             json_extract(payload, '$.mediaType'),
             json_extract(payload, '$.byteSize'),
             json_extract(payload, '$.sha256'),
             json_extract(payload, '$.createdAt'),
             updated_at
        FROM entities
       WHERE deleted = 0
         AND entity_type IN ('sourceFile', 'mediaVariant')
         AND json_extract(payload, '$.objectKey') IS NOT NULL;

      ALTER TABLE images RENAME TO images_v6;
      ALTER TABLE entities RENAME TO entities_v6;
      DROP INDEX entities_revision;
      DROP INDEX images_owner_role_unique;
      DROP INDEX images_owner_created;

      CREATE TABLE entities (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        payload TEXT,
        revision INTEGER NOT NULL CHECK (revision >= 0),
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(entity_type, entity_id),
        CHECK (
          (entity_type IN ('image', 'sourceFile', 'audioVariant', 'imageVariant')
            AND payload IS NULL) OR
          (entity_type NOT IN ('image', 'sourceFile', 'audioVariant', 'imageVariant')
            AND payload IS NOT NULL AND json_valid(payload))
        )
      );
      CREATE INDEX entities_revision ON entities(revision);

      INSERT INTO entities(entity_type, entity_id, payload, revision, deleted, updated_at)
      SELECT CASE
               WHEN entity_type = 'mediaVariant'
                 AND json_extract(payload, '$.owner.type') = 'track' THEN 'audioVariant'
               WHEN entity_type = 'mediaVariant' THEN 'imageVariant'
               ELSE entity_type
             END,
             entity_id,
             CASE
               WHEN entity_type IN ('image', 'sourceFile', 'mediaVariant') THEN NULL
               WHEN entity_type = 'track' THEN
                 json_remove(
                   json_set(payload, '$.audioVariantIds', json_extract(payload, '$.variantIds')),
                   '$.variantIds'
                 )
               ELSE payload
             END,
             revision, deleted, updated_at
        FROM entities_v6;

      CREATE TABLE images (
        image_entity_type TEXT NOT NULL DEFAULT 'image' CHECK (image_entity_type = 'image'),
        image_id TEXT PRIMARY KEY,
        owner_type TEXT NOT NULL CHECK (owner_type IN ('album', 'artist', 'playlist')),
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 512),
        role TEXT CHECK (
          role IS NULL OR role = 'artwork' OR
          (role = 'heroBackground' AND owner_type = 'artist')
        ),
        source_file_entity_type TEXT NOT NULL DEFAULT 'sourceFile'
          CHECK (source_file_entity_type = 'sourceFile'),
        source_file_id TEXT NOT NULL,
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        palette_algorithm TEXT NOT NULL CHECK (palette_algorithm = 'oklab-kmeans-v1'),
        dominant_color TEXT NOT NULL CHECK (
          length(dominant_color) = 7 AND substr(dominant_color, 1, 1) = '#'
        ),
        accent_color TEXT NOT NULL CHECK (
          length(accent_color) = 7 AND substr(accent_color, 1, 1) = '#'
        ),
        palette_swatches_json TEXT NOT NULL CHECK (
          json_valid(palette_swatches_json) AND json_type(palette_swatches_json) = 'array' AND
          json_array_length(palette_swatches_json) BETWEEN 1 AND 12
        ),
        created_at TEXT NOT NULL,
        FOREIGN KEY(image_entity_type, image_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(owner_type, owner_id) REFERENCES entities(entity_type, entity_id),
        FOREIGN KEY(source_file_entity_type, source_file_id)
          REFERENCES entities(entity_type, entity_id)
      );
      CREATE UNIQUE INDEX images_owner_role_unique
        ON images(owner_type, owner_id, role) WHERE role IS NOT NULL;
      CREATE INDEX images_owner_created
        ON images(owner_type, owner_id, created_at DESC, image_id);
      INSERT INTO images SELECT * FROM images_v6;

      CREATE TABLE source_files (
        source_file_entity_type TEXT NOT NULL DEFAULT 'sourceFile'
          CHECK (source_file_entity_type = 'sourceFile'),
        source_file_id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('audio', 'image', 'cueSheet', 'supplemental')),
        filename TEXT NOT NULL CHECK (length(trim(filename)) BETWEEN 1 AND 1024),
        blob_object_key TEXT,
        parent_source_file_id TEXT,
        cue_sheet_file_id TEXT,
        cue_file_index INTEGER CHECK (cue_file_index IS NULL OR cue_file_index BETWEEN 0 AND 999),
        cue_file_name TEXT CHECK (cue_file_name IS NULL OR length(cue_file_name) BETWEEN 1 AND 1024),
        created_at TEXT NOT NULL,
        FOREIGN KEY(source_file_entity_type, source_file_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key),
        FOREIGN KEY(parent_source_file_id) REFERENCES source_files(source_file_id),
        FOREIGN KEY(cue_sheet_file_id) REFERENCES source_files(source_file_id)
      );
      CREATE INDEX source_files_source ON source_files(source_id, source_file_id);
      CREATE INDEX source_files_blob ON source_files(blob_object_key);

      INSERT INTO source_files(
        source_file_id, source_id, user_id, kind, filename, blob_object_key,
        parent_source_file_id, cue_sheet_file_id, cue_file_index, cue_file_name, created_at
      )
      SELECT entity_id,
             json_extract(payload, '$.sourceId'),
             json_extract(payload, '$.userId'),
             json_extract(payload, '$.kind'),
             json_extract(payload, '$.filename'),
             json_extract(payload, '$.objectKey'),
             json_extract(payload, '$.parentSourceFileId'),
             json_extract(payload, '$.cueSheetFileId'),
             json_extract(payload, '$.cueFileIndex'),
             json_extract(payload, '$.cueFileName'),
             json_extract(payload, '$.createdAt')
        FROM entities_v6 WHERE entity_type = 'sourceFile' AND deleted = 0;

      CREATE TABLE audio_variants (
        variant_entity_type TEXT NOT NULL DEFAULT 'audioVariant'
          CHECK (variant_entity_type = 'audioVariant'),
        variant_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        track_entity_type TEXT NOT NULL DEFAULT 'track' CHECK (track_entity_type = 'track'),
        track_id TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('stream', 'download')),
        format TEXT NOT NULL CHECK (length(trim(format)) BETWEEN 1 AND 64),
        blob_object_key TEXT NOT NULL,
        duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
        created_at TEXT NOT NULL,
        FOREIGN KEY(variant_entity_type, variant_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(track_entity_type, track_id) REFERENCES entities(entity_type, entity_id),
        FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key)
      );
      CREATE INDEX audio_variants_track ON audio_variants(track_id, purpose, variant_id);
      CREATE INDEX audio_variants_blob ON audio_variants(blob_object_key);

      INSERT INTO audio_variants(
        variant_id, user_id, track_id, purpose, format, blob_object_key, duration_ms, created_at
      )
      SELECT entity_id,
             json_extract(payload, '$.userId'),
             json_extract(payload, '$.owner.id'),
             CASE json_extract(payload, '$.purpose')
               WHEN 'stream' THEN 'stream'
               WHEN 'download' THEN 'download'
               ELSE 'download'
             END,
             json_extract(payload, '$.format'),
             json_extract(payload, '$.objectKey'),
             COALESCE(json_extract(payload, '$.durationMs'), 0),
             json_extract(payload, '$.createdAt')
        FROM entities_v6
       WHERE entity_type = 'mediaVariant' AND deleted = 0
         AND json_extract(payload, '$.owner.type') = 'track';

      CREATE TABLE image_variants (
        variant_entity_type TEXT NOT NULL DEFAULT 'imageVariant'
          CHECK (variant_entity_type = 'imageVariant'),
        variant_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        image_entity_type TEXT NOT NULL DEFAULT 'image' CHECK (image_entity_type = 'image'),
        image_id TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('thumbnail', 'artwork')),
        format TEXT NOT NULL CHECK (length(trim(format)) BETWEEN 1 AND 64),
        blob_object_key TEXT NOT NULL,
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        created_at TEXT NOT NULL,
        FOREIGN KEY(variant_entity_type, variant_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(image_entity_type, image_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE,
        FOREIGN KEY(blob_object_key) REFERENCES media_blobs(object_key)
      );
      CREATE INDEX image_variants_image ON image_variants(image_id, purpose, width, variant_id);
      CREATE INDEX image_variants_blob ON image_variants(blob_object_key);

      INSERT INTO image_variants(
        variant_id, user_id, image_id, purpose, format, blob_object_key,
        width, height, created_at
      )
      SELECT entity_id,
             json_extract(payload, '$.userId'),
             json_extract(payload, '$.owner.id'),
             CASE json_extract(payload, '$.purpose')
               WHEN 'thumbnail' THEN 'thumbnail'
               WHEN 'artwork' THEN 'artwork'
               ELSE 'artwork'
             END,
             json_extract(payload, '$.format'),
             json_extract(payload, '$.objectKey'),
             COALESCE(json_extract(payload, '$.width'), 1),
             COALESCE(json_extract(payload, '$.height'), 1),
             json_extract(payload, '$.createdAt')
        FROM entities_v6
       WHERE entity_type = 'mediaVariant' AND deleted = 0
         AND json_extract(payload, '$.owner.type') = 'image';

      UPDATE sync_events
         SET operation = CASE
           WHEN json_extract(operation, '$.entityType') = 'track' AND
                json_type(operation, '$.value.variantIds') = 'array' THEN
             json_remove(
               json_set(operation, '$.value.audioVariantIds',
                 json_extract(operation, '$.value.variantIds')),
               '$.value.variantIds'
             )
           WHEN json_extract(operation, '$.entityType') = 'mediaVariant' THEN
             json_set(
               CASE
                 WHEN json_type(operation, '$.value') = 'object' THEN
                   CASE
                     WHEN json_extract(operation, '$.value.owner.type') = 'track' THEN
                       json_remove(
                         json_set(operation,
                           '$.value.trackId', json_extract(operation, '$.value.owner.id'),
                           '$.value.entityType', 'audioVariant',
                           '$.value.purpose',
                             CASE json_extract(operation, '$.value.purpose')
                               WHEN 'stream' THEN 'stream'
                               WHEN 'download' THEN 'download'
                               ELSE 'download'
                             END,
                           '$.value.durationMs',
                             COALESCE(json_extract(operation, '$.value.durationMs'), 0)),
                         '$.value.owner', '$.value.width', '$.value.height'
                       )
                     ELSE
                       json_remove(
                         json_set(operation,
                           '$.value.imageId', json_extract(operation, '$.value.owner.id'),
                           '$.value.entityType', 'imageVariant',
                           '$.value.purpose',
                             CASE json_extract(operation, '$.value.purpose')
                               WHEN 'thumbnail' THEN 'thumbnail'
                               WHEN 'artwork' THEN 'artwork'
                               ELSE 'artwork'
                             END,
                           '$.value.width',
                             COALESCE(json_extract(operation, '$.value.width'), 1),
                           '$.value.height',
                             COALESCE(json_extract(operation, '$.value.height'), 1)),
                         '$.value.owner', '$.value.durationMs'
                       )
                   END
                 ELSE operation
               END,
               '$.entityType',
               CASE
                 WHEN COALESCE(
                   json_extract(operation, '$.value.owner.type'),
                   json_extract((SELECT payload FROM entities_v6
                     WHERE entity_type = 'mediaVariant'
                       AND entity_id = json_extract(operation, '$.entityId')), '$.owner.type')
                 ) = 'track' THEN 'audioVariant'
                 ELSE 'imageVariant'
               END
             )
           ELSE operation
         END
       WHERE json_extract(operation, '$.entityType') IN ('track', 'mediaVariant');

      DROP TABLE media_objects;
      DROP TABLE images_v6;
      DROP TABLE entities_v6;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (7, unixepoch('subsec') * 1000);
    `);
  }
  const version8 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 8"),
  ][0];
  if (!version8) {
    lib.sql.exec(`
      CREATE TABLE profiles (
        profile_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('owner', 'managed')),
        default_visibility TEXT NOT NULL CHECK (default_visibility IN ('visible', 'hidden')),
        policy_revision INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX profiles_single_owner ON profiles(kind) WHERE kind = 'owner';
      CREATE TABLE profile_visibility_rules (
        profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
        subject_type TEXT NOT NULL CHECK (subject_type IN ('album', 'track', 'playlist')),
        subject_id TEXT NOT NULL,
        effect TEXT NOT NULL CHECK (effect IN ('include', 'exclude')),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(profile_id, subject_type, subject_id)
      );
      CREATE INDEX profile_visibility_subject
        ON profile_visibility_rules(subject_type, subject_id, profile_id);
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (8, unixepoch('subsec') * 1000);
    `);
  }
  const version9 = [
    ...lib.sql.exec<{ version: number }>("SELECT version FROM schema_migrations WHERE version = 9"),
  ][0];
  if (!version9) {
    // Profiles may restrict tags. SQLite cannot widen a CHECK constraint in place.
    lib.sql.exec(`
      DROP INDEX profile_visibility_subject;
      ALTER TABLE profile_visibility_rules RENAME TO profile_visibility_rules_v8;
      CREATE TABLE profile_visibility_rules (
        profile_id TEXT NOT NULL REFERENCES profiles(profile_id) ON DELETE CASCADE,
        subject_type TEXT NOT NULL CHECK (subject_type IN ('album', 'track', 'playlist', 'tag')),
        subject_id TEXT NOT NULL,
        effect TEXT NOT NULL CHECK (effect IN ('include', 'exclude')),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(profile_id, subject_type, subject_id)
      );
      INSERT INTO profile_visibility_rules(profile_id, subject_type, subject_id, effect, updated_at)
      SELECT profile_id, subject_type, subject_id, effect, updated_at
        FROM profile_visibility_rules_v8;
      DROP TABLE profile_visibility_rules_v8;
      CREATE INDEX profile_visibility_subject
        ON profile_visibility_rules(subject_type, subject_id, profile_id);
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (9, unixepoch('subsec') * 1000);
    `);
  }
  const version10 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 10",
    ),
  ][0];
  if (!version10) {
    // Audio analysis is measured, not edited, so it lives beside the track payload. Every
    // track has one: ingest stores it before the track, which the deferred key allows within
    // the transaction. Album values derive from their tracks; triggers mark an album whenever
    // its membership or a member's analysis may have changed, and readers recompute the
    // marked albums.
    lib.sql.exec(`
      CREATE TABLE track_analysis (
        track_entity_type TEXT NOT NULL DEFAULT 'track' CHECK (track_entity_type = 'track'),
        track_id TEXT PRIMARY KEY,
        algorithm TEXT NOT NULL CHECK (length(algorithm) BETWEEN 1 AND 128),
        integrated_lufs REAL,
        true_peak_dbtp REAL,
        loudness_range_lu REAL,
        audible_start_ms INTEGER CHECK (audible_start_ms IS NULL OR audible_start_ms >= 0),
        audible_end_ms INTEGER CHECK (audible_end_ms IS NULL OR audible_end_ms >= 0),
        mono INTEGER NOT NULL CHECK (mono IN (0, 1)),
        loudness_histogram TEXT NOT NULL,
        analysis TEXT NOT NULL,
        measured_at INTEGER NOT NULL,
        FOREIGN KEY(track_entity_type, track_id)
          REFERENCES entities(entity_type, entity_id) ON DELETE CASCADE
          DEFERRABLE INITIALLY DEFERRED
      );
      CREATE TABLE album_analysis (
        album_id TEXT PRIMARY KEY,
        integrated_lufs REAL,
        true_peak_dbtp REAL,
        track_count INTEGER NOT NULL CHECK (track_count >= 0),
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE album_analysis_dirty (album_id TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE analysis_changes (
        revision INTEGER NOT NULL,
        entity_type TEXT NOT NULL CHECK (entity_type IN ('album', 'track')),
        entity_id TEXT NOT NULL,
        PRIMARY KEY(revision, entity_type, entity_id)
      );
      CREATE INDEX IF NOT EXISTS tracks_by_album
        ON entities(json_extract(payload, '$.albumId'))
        WHERE entity_type = 'track' AND deleted = 0;
      CREATE TRIGGER album_analysis_track_inserted AFTER INSERT ON entities
      WHEN NEW.entity_type = 'track'
      BEGIN
        INSERT OR IGNORE INTO album_analysis_dirty(album_id)
        VALUES (json_extract(NEW.payload, '$.albumId'));
      END;
      CREATE TRIGGER album_analysis_track_updated AFTER UPDATE ON entities
      WHEN NEW.entity_type = 'track'
      BEGIN
        INSERT OR IGNORE INTO album_analysis_dirty(album_id)
        VALUES (json_extract(OLD.payload, '$.albumId'));
        INSERT OR IGNORE INTO album_analysis_dirty(album_id)
        VALUES (json_extract(NEW.payload, '$.albumId'));
      END;
      CREATE TRIGGER album_analysis_measured AFTER INSERT ON track_analysis
      BEGIN
        INSERT OR IGNORE INTO album_analysis_dirty(album_id)
        SELECT json_extract(payload, '$.albumId') FROM entities
         WHERE entity_type = 'track' AND entity_id = NEW.track_id;
      END;
      CREATE TRIGGER album_analysis_remeasured AFTER UPDATE ON track_analysis
      BEGIN
        INSERT OR IGNORE INTO album_analysis_dirty(album_id)
        SELECT json_extract(payload, '$.albumId') FROM entities
         WHERE entity_type = 'track' AND entity_id = NEW.track_id;
      END;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (10, unixepoch('subsec') * 1000);
    `);
  }
  const version11 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 11",
    ),
  ][0];
  if (!version11) {
    // Playlists now order entries rather than track IDs. No playlist had tracks yet, so the
    // old order rows are dropped and the next read recreates them from each payload.
    lib.sql.exec(`
      DELETE FROM ordered_relations WHERE field = 'trackIds';
      DELETE FROM ordered_relation_groups WHERE field = 'trackIds';
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (11, unixepoch('subsec') * 1000);
    `);
  }
  const version12 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 12",
    ),
  ][0];
  if (!version12) {
    // An entity upsert fires these triggers under its own conflict policy, which overrides the
    // triggers' OR IGNORE: a second edit to an album's track before the album was remeasured
    // failed on the primary key. The triggers now skip albums that are already marked.
    lib.sql.exec(`
      DROP TRIGGER album_analysis_track_inserted;
      DROP TRIGGER album_analysis_track_updated;
      DROP TRIGGER album_analysis_measured;
      DROP TRIGGER album_analysis_remeasured;
      CREATE TRIGGER album_analysis_track_inserted AFTER INSERT ON entities
      WHEN NEW.entity_type = 'track'
      BEGIN
        INSERT INTO album_analysis_dirty(album_id)
        SELECT json_extract(NEW.payload, '$.albumId') WHERE json_extract(NEW.payload, '$.albumId') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = json_extract(NEW.payload, '$.albumId'));
      END;
      CREATE TRIGGER album_analysis_track_updated AFTER UPDATE ON entities
      WHEN NEW.entity_type = 'track'
      BEGIN
        INSERT INTO album_analysis_dirty(album_id)
        SELECT json_extract(OLD.payload, '$.albumId') WHERE json_extract(OLD.payload, '$.albumId') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = json_extract(OLD.payload, '$.albumId'));
        INSERT INTO album_analysis_dirty(album_id)
        SELECT json_extract(NEW.payload, '$.albumId') WHERE json_extract(NEW.payload, '$.albumId') IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = json_extract(NEW.payload, '$.albumId'));
      END;
      CREATE TRIGGER album_analysis_measured AFTER INSERT ON track_analysis
      BEGIN
        INSERT INTO album_analysis_dirty(album_id)
        SELECT (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id) WHERE (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id) IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id));
      END;
      CREATE TRIGGER album_analysis_remeasured AFTER UPDATE ON track_analysis
      BEGIN
        INSERT INTO album_analysis_dirty(album_id)
        SELECT (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id) WHERE (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id) IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM album_analysis_dirty WHERE album_id = (SELECT json_extract(payload, '$.albumId') FROM entities WHERE entity_type = 'track' AND entity_id = NEW.track_id));
      END;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (12, unixepoch('subsec') * 1000);
    `);
  }
  const version13 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 13",
    ),
  ][0];
  if (!version13) {
    // Playback moved to its own Durable Object; the room-code sessions it kept are gone.
    lib.sql.exec(`
      DROP TABLE IF EXISTS playback_state;
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (13, unixepoch('subsec') * 1000);
    `);
  }
  const version14 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 14",
    ),
  ][0];
  if (!version14) {
    lib.sql.exec(`
      CREATE TABLE source_file_tags (
        source_file_id TEXT PRIMARY KEY NOT NULL,
        tags TEXT NOT NULL CHECK (json_valid(tags))
      );
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (14, unixepoch('subsec') * 1000);
    `);
  }
  const version15 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 15",
    ),
  ][0];
  if (!version15) {
    // Deleting a subject used to leave its profile rules behind.
    lib.sql.exec(`
      DELETE FROM profile_visibility_rules WHERE NOT EXISTS (
        SELECT 1 FROM entities
         WHERE entity_type = subject_type AND entity_id = subject_id AND deleted = 0
      );
      CREATE INDEX mutation_receipts_created ON mutation_receipts(created_at);
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (15, unixepoch('subsec') * 1000);
    `);
  }
  const version16 = [
    ...lib.sql.exec<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 16",
    ),
  ][0];
  if (!version16) {
    // What ZIP archives of a file record. The transcoder measures what it reads and the Worker
    // the rest, so a file is missing it only until its source is processed.
    lib.sql.exec(`
      ALTER TABLE media_blobs ADD COLUMN crc32 INTEGER
        CHECK (crc32 IS NULL OR crc32 BETWEEN 0 AND 4294967295);
      INSERT INTO schema_migrations(version, applied_at)
      VALUES (16, unixepoch('subsec') * 1000);
    `);
  }
  lib.sql.exec(trackSourceIndex);
}

export function currentRevision(lib: LibraryDurableObject): number {
  return (
    [
      ...lib.sql.exec<{ revision: number }>(
        "SELECT revision FROM library_state WHERE singleton = 1",
      ),
    ][0]?.revision ?? 0
  );
}

export function bumpLibraryRevision(lib: LibraryDurableObject, now = Date.now()): void {
  lib.sql.exec(
    "UPDATE library_state SET revision = revision + 1, updated_at = ? WHERE singleton = 1",
    now,
  );
  lib.publicSnapshotCache = null;
  lib.deliveredSnapshotCache = null;
}
