CREATE TABLE entity (
  n INTEGER PRIMARY KEY,
  copy INTEGER NOT NULL,
  id TEXT NOT NULL,
  value TEXT NOT NULL,
  UNIQUE (copy, id)
);
CREATE TABLE item (
  n INTEGER PRIMARY KEY REFERENCES entity (n) ON DELETE CASCADE,
  copy INTEGER NOT NULL,
  type TEXT NOT NULL,
  id TEXT NOT NULL,
  -- The album of a track or attachment, or what an image belongs to.
  owner TEXT,
  disc INTEGER,
  number INTEGER,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  -- Sort key for artists and playlists, which are ordered by name.
  sort_key TEXT
);
CREATE INDEX item_created ON item (copy, type, created, id);
CREATE INDEX item_updated ON item (copy, type, updated, id);
CREATE INDEX item_named ON item (copy, type, sort_key, id) WHERE sort_key IS NOT NULL;
CREATE INDEX item_owned ON item (copy, type, owner, disc, number, id) WHERE owner IS NOT NULL;
CREATE TABLE credit (
  copy INTEGER NOT NULL,
  artist TEXT NOT NULL,
  owner INTEGER NOT NULL REFERENCES item (n) ON DELETE CASCADE,
  -- Whether this credit counts as a performing role on the track.
  performs INTEGER NOT NULL,
  PRIMARY KEY (copy, artist, owner)
) WITHOUT ROWID;
CREATE INDEX credit_owner ON credit (owner);
CREATE TABLE tagged (
  copy INTEGER NOT NULL,
  tag TEXT NOT NULL,
  owner INTEGER NOT NULL REFERENCES item (n) ON DELETE CASCADE,
  PRIMARY KEY (copy, tag, owner)
) WITHOUT ROWID;
CREATE INDEX tagged_owner ON tagged (owner);
CREATE TABLE entry (
  playlist INTEGER NOT NULL REFERENCES item (n) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  track TEXT NOT NULL,
  PRIMARY KEY (playlist, position)
) WITHOUT ROWID;
CREATE INDEX entry_track ON entry (track);
-- Base server entities shadowed by pending local edits (NULL if the entity does not exist on the server).
CREATE TABLE hidden (
  copy INTEGER NOT NULL,
  id TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (copy, id)
) WITHOUT ROWID;
-- Search index table, one row per searchable text field of an item.
CREATE TABLE searched (
  n INTEGER PRIMARY KEY REFERENCES item (n) ON DELETE CASCADE,
  copy INTEGER NOT NULL,
  folded TEXT NOT NULL,
  letters TEXT NOT NULL,
  -- Whether the text contains kanji that may match kana reading queries.
  readable INTEGER NOT NULL
);
