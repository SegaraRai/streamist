-- @type :seen Option<&'a str>
-- @type :more bool
UPDATE copy SET cursor = :cursor, seen = COALESCE(:seen, seen),
  revision = IIF(:more, revision, :revision), ready = IIF(:more, ready, 1)
WHERE account = :account AND profile = :profile;
