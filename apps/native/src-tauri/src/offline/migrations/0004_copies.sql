-- Local library replicas whose entities live in the `streamist_library` tables. Libraries stored
-- in the previous format are re-synced.
DROP TABLE entity;
DROP TABLE library;
CREATE TABLE copy (
  n INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- Cached session and profile metadata from the last server-rendered page.
  session TEXT,
  profile_id TEXT,
  -- Whether an initial full sync has completed so requests can be served locally.
  ready INTEGER NOT NULL DEFAULT 0,
  -- Sync cursor state; see `LibraryChangesRequestSchema` in `packages/core`.
  name TEXT NOT NULL DEFAULT '',
  cursor INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  seen TEXT NOT NULL DEFAULT '',
  UNIQUE (account, profile)
);
