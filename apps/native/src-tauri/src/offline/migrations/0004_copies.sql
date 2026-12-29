-- Copies of libraries, whose entities are in the tables of `streamist_library`. Libraries that were
-- kept in another form before are read again.
DROP TABLE entity;
DROP TABLE library;
CREATE TABLE copy (
  n INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- What pages need besides, from the last one that the server rendered.
  session TEXT,
  profile_id TEXT,
  -- Whether all of the library was here once, so that pages can be answered from it.
  ready INTEGER NOT NULL DEFAULT 0,
  -- How far it has got; see `LibraryChangesRequestSchema` in `packages/core`.
  name TEXT NOT NULL DEFAULT '',
  cursor INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  seen TEXT NOT NULL DEFAULT '',
  UNIQUE (account, profile)
);
