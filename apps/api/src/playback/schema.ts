export const PLAYBACK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS playback_session (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playback_tickets (
    ticket TEXT PRIMARY KEY NOT NULL,
    -- The sign-in that asked for it.
    credential TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playback_devices (
    device_id TEXT PRIMARY KEY NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

/**
 * Initializes playback tables, rebuilding legacy tables: those whose primary keys lacked
 * `NOT NULL`, and tickets without a credential.
 */
export function preparePlayback(sql: SqlStorage): void {
  const columns = (table: string) =>
    sql.exec<{ name: string; notnull: number }>(`PRAGMA table_info(${table})`).toArray();
  // Tickets are short-lived; clients whose ticket is dropped simply request a new one.
  if (!columns("playback_tickets").some(({ name }) => name === "credential")) {
    sql.exec("DROP TABLE IF EXISTS playback_tickets");
  }
  const key = columns("playback_devices").find(({ name }) => name === "device_id");
  if (key?.notnull !== 0) {
    sql.exec(PLAYBACK_SCHEMA);
    return;
  }
  sql.exec(`
    ALTER TABLE playback_devices RENAME TO old_playback_devices;
    ${PLAYBACK_SCHEMA}
    INSERT INTO playback_devices SELECT device_id, payload, updated_at FROM old_playback_devices;
    DROP TABLE old_playback_devices;
  `);
}
