export const SANDBOX_STATE_SCHEMA = [
  "CREATE TABLE sandbox_state (version TEXT NOT NULL, revision INTEGER NOT NULL)",
  "CREATE TABLE sandbox_fingerprints (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) WITHOUT ROWID",
];

/** Tracks the sync cursor (version and sequence number) for a sandbox copy's play history. */
export const SANDBOX_HISTORY_SCHEMA = [
  "CREATE TABLE sandbox_history (version TEXT NOT NULL, seq INTEGER NOT NULL)",
  "INSERT INTO sandbox_history (version, seq) VALUES ('', 0)",
];
