/// `entity` holds what the server sent; the other tables are made from it to select and search by.
/// References are kept by ID, since what they name can arrive later.
pub const SCHEMA: &str = "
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
  -- Of artists and playlists, which are listed by name.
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
  -- Whether a track is one of the artist's own by this credit.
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
-- What edits that wait to be sent hide: the entity as the server has it, or NULL if it has none.
CREATE TABLE hidden (
  copy INTEGER NOT NULL,
  id TEXT NOT NULL,
  value TEXT,
  PRIMARY KEY (copy, id)
) WITHOUT ROWID;
-- What is searched for, one line for each text of an item.
CREATE TABLE searched (
  n INTEGER PRIMARY KEY REFERENCES item (n) ON DELETE CASCADE,
  copy INTEGER NOT NULL,
  folded TEXT NOT NULL,
  letters TEXT NOT NULL,
  -- Whether there are kanji, which may be read as what is searched for.
  readable INTEGER NOT NULL
);
";
