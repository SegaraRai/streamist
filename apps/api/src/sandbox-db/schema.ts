export const SANDBOX_STATE_SCHEMA = [
  "CREATE TABLE sandbox_state (version INTEGER NOT NULL, revision INTEGER NOT NULL)",
  "CREATE TABLE sandbox_fingerprints (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) WITHOUT ROWID",
];
