/** Raise it when the tables below change; copies made with another version are built anew. */
export const SANDBOX_VERSION = 2;

/**
 * `cursor` is the number of the last change that was copied (see `changes-schema.ts`). `revision` is
 * the library revision that the copy is complete for, or 0 while it is not.
 */
export const SANDBOX_STATE_SCHEMA = [
  `CREATE TABLE sandbox_state (
    version TEXT NOT NULL, revision INTEGER NOT NULL, cursor INTEGER NOT NULL
  )`,
  "CREATE TABLE sandbox_fingerprints (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) WITHOUT ROWID",
];

/** Tracks the sync cursor (version and sequence number) for a sandbox copy's play history. */
export const SANDBOX_HISTORY_SCHEMA = [
  "CREATE TABLE sandbox_history (version TEXT NOT NULL, seq INTEGER NOT NULL)",
  "INSERT INTO sandbox_history (version, seq) VALUES ('', 0)",
];
