export const PLAYBACK_SCHEMA = `
  CREATE TABLE IF NOT EXISTS playback_session (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playback_tickets (
    ticket TEXT PRIMARY KEY NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playback_devices (
    device_id TEXT PRIMARY KEY NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

/** Initializes playback tables, rebuilding legacy tables whose primary keys lacked `NOT NULL`. */
export function preparePlayback(sql: SqlStorage): void {
  const key = sql
    .exec<{ name: string; notnull: number }>("PRAGMA table_info(playback_devices)")
    .toArray()
    .find(({ name }) => name === "device_id");
  if (key?.notnull !== 0) {
    sql.exec(PLAYBACK_SCHEMA);
    return;
  }
  // Tickets are short-lived; clients whose ticket is dropped simply request a new one.
  sql.exec(`
    DROP TABLE playback_tickets;
    ALTER TABLE playback_devices RENAME TO old_playback_devices;
    ${PLAYBACK_SCHEMA}
    INSERT INTO playback_devices SELECT device_id, payload, updated_at FROM old_playback_devices;
    DROP TABLE old_playback_devices;
  `);
}
