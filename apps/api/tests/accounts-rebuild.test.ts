import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { oauth } from "../src/auth/oauth.ts";
import { requestPrincipal } from "../src/auth/principal.ts";
import type { Env } from "../src/env.ts";
import { sha256 } from "../src/utils.ts";
import { fakeD1, migrateAccounts } from "./d1-fixtures.ts";

const REBUILD = "0028";
const origin = "https://music.example";

/** A database of the schema before the rebuild, with every kind of row, brought to the current one. */
async function rebuilt() {
  const db = new DatabaseSync(":memory:");
  migrateAccounts(db, { until: REBUILD });
  const now = Date.now();
  const later = now + 1_000_000;
  db.exec(`
INSERT INTO users(id, username, display_name, durable_object_name, created_at, updated_at, locale, is_owner)
  VALUES ('u1', 'Alice', 'Alice A', 'lib1', 1, 2, 'ja', 1), ('u2', 'bob', 'Bob', 'lib2', 3, 4, 'auto', 0);
INSERT INTO account_invitations(token_hash, username, owner, expires_at, id, created_at)
  VALUES ('i1', 'carol', 0, 50, 'inv', 10), ('i2', NULL, 0, 50, NULL, NULL);
INSERT INTO passkeys(id, user_id, public_key, counter, transports, device_type, backed_up, created_at, name)
  VALUES ('pk', 'u1', x'0102', 7, '["usb"]', 'multiDevice', 1, 5, 'Key');
INSERT INTO auth_challenges(id, challenge, kind, expires_at, created_at)
  VALUES ('c', 'v', 'authentication', ${later}, 1);
INSERT INTO uploads(source_file_id, user_id, source_id, object_key, upload_id, filename, kind, media_type,
    byte_size, status, created_at, completed_at, last_activity_at, committed_at, attachment)
  VALUES ('f1', 'u1', 's1', 'k1', NULL, 'a.flac', 'audio', 'audio/flac', 1, 'completed', 1, 2, 2, 9, NULL),
         ('f2', 'u1', 's1', 'k2', NULL, 'a.cue', 'cueSheet', 'text/plain', 1, 'completed', 1, 3, 3, 9, NULL),
         ('f3', 'u1', 's2', 'k3', 'multi', 'b.flac', 'audio', 'audio/flac', 1, 'pending', 1, NULL, 4, NULL, NULL),
         ('f4', 'u2', 's3', 'k4', NULL, 'c.flac', 'audio', 'audio/flac', 1, 'completed', 1, 5, 5, NULL, NULL),
         ('f5', 'u2', 's4', 'k5', NULL, 'd.flac', 'audio', 'audio/flac', 1, 'aborted', 1, NULL, 6, NULL, NULL);
INSERT INTO upload_parts(source_file_id, part_number, etag, byte_size, updated_at)
  VALUES ('f3', 1, 'etag', 1, 1), ('f5', 1, 'gone', 1, 1);
INSERT INTO media_archive_links(token_hash, user_id, request, created_at, expires_at)
  VALUES ('link', 'u1', '{}', 1, 100);
INSERT INTO oauth_client_metadata(client_id, client_name, redirect_uris, fetched_at, expires_at)
  VALUES ('https://agent.example/c', 'Agent', '[]', 1, 2);
INSERT INTO deployment_readiness(capability, state, target_release_id, started_at, updated_at)
  VALUES ('mediaTransform', 'ready', 'r1', 1, 2);
INSERT INTO deployment_releases VALUES ('api', 'r1', 'd1', 1);
INSERT INTO backup_runs(generation, started_at, finished_at, libraries) VALUES ('g1', 1, 2, 2);
INSERT INTO oauth_grants(family_id, user_id, client_id, name, created_at, dpop_jkt)
  VALUES ('live', 'u1', 'streamist-cli', 'Desktop', 6, NULL),
         ('bound', 'u1', 'streamist-windows', NULL, 6, 'thumbprint'),
         ('ended', 'u1', 'streamist-cli', 'Old', 6, NULL);
`);
  const session = db.prepare(
    `INSERT INTO sessions(id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
     VALUES (?, ?, 'u1', ?, 1, ?, 'Browser')`,
  );
  session.run("s", await sha256("cookie"), later, now);
  session.run(null, await sha256("nameless"), later, now);
  const refresh = db.prepare(
    `INSERT INTO oauth_refresh_tokens(token_hash, family_id, generation, user_id, client_id, scope,
       expires_at, revoked_at, replaced_by_hash, created_at)
     VALUES (?, ?, ?, 'u1', ?, 'library:read offline_access', ?, ?, ?, ?)`,
  );
  const [used, live, bound, ended, nameless] = await Promise.all(
    ["used", "live", "bound", "ended", "nameless"].map((token) => sha256(token)),
  );
  refresh.run(used!, "live", 0, "streamist-cli", later, 20, live!, 10);
  refresh.run(live!, "live", 1, "streamist-cli", later, null, null, 20);
  refresh.run(bound!, "bound", 0, "streamist-windows", later, null, null, 20);
  refresh.run(ended!, "ended", 0, "streamist-cli", later, 30, null, 20);
  // From before grants had a row of their own.
  refresh.run(nameless!, "nameless", 0, "streamist-cli", later, null, null, 21);
  const access = db.prepare(
    `INSERT INTO oauth_access_tokens(token_hash, family_id, user_id, client_id, scope, expires_at,
       revoked_at, created_at)
     VALUES (?, ?, 'u1', 'streamist-cli', 'library:read offline_access', ?, ?, 1)`,
  );
  access.run(await sha256("a".repeat(43)), "live", later, null);
  access.run(await sha256("b".repeat(43)), "ended", later, 30);
  migrateAccounts(db, { from: REBUILD });
  const env = { APP_ORIGIN: origin, ACCOUNTS: fakeD1(db) } as unknown as Env;
  return { db, env };
}

const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all();

it("preserves all accounts, passkeys, invitations, and operational records", async () => {
  const { db } = await rebuilt();
  expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
  expect(rows(db, "SELECT name FROM sqlite_schema WHERE name LIKE 'old%'")).toEqual([]);
  expect(rows(db, "SELECT * FROM users ORDER BY id")).toEqual([
    {
      id: "u1",
      username: "Alice",
      display_name: "Alice A",
      locale: "ja",
      durable_object_name: "lib1",
      is_owner: 1,
      created_at: 1,
      updated_at: 2,
    },
    {
      id: "u2",
      username: "bob",
      display_name: "Bob",
      locale: "auto",
      durable_object_name: "lib2",
      is_owner: 0,
      created_at: 3,
      updated_at: 4,
    },
  ]);
  expect(rows(db, "SELECT * FROM passkeys")).toEqual([
    {
      id: "pk",
      user_id: "u1",
      name: "Key",
      public_key: new Uint8Array([1, 2]),
      counter: 7,
      transports: '["usb"]',
      device_type: "multiDevice",
      backed_up: 1,
      created_at: 5,
    },
  ]);
  expect(
    rows(db, "SELECT token_hash, username, created_at FROM account_invitations ORDER BY 1"),
  ).toEqual([
    { token_hash: "i1", username: "carol", created_at: 10 },
    { token_hash: "i2", username: null, created_at: 0 },
  ]);
  expect(rows(db, "SELECT * FROM media_archive_links")).toMatchObject([{ token_hash: "link" }]);
  expect(rows(db, "SELECT * FROM oauth_client_metadata")).toMatchObject([{ client_name: "Agent" }]);
  expect(rows(db, "SELECT * FROM deployment_readiness")).toMatchObject([{ state: "ready" }]);
  expect(rows(db, "SELECT * FROM deployment_releases")).toMatchObject([{ release_id: "r1" }]);
  expect(rows(db, "SELECT * FROM backup_runs")).toMatchObject([{ generation: "g1", libraries: 2 }]);
  db.close();
});

it("preserves in-progress and pending-commit uploads while excluding abandoned ones", async () => {
  const { db } = await rebuilt();
  expect(rows(db, "SELECT * FROM upload_sources ORDER BY id")).toEqual([
    { user_id: "u1", id: "s1", committed_at: 9 },
    { user_id: "u1", id: "s2", committed_at: null },
    { user_id: "u2", id: "s3", committed_at: null },
  ]);
  expect(
    rows(db, "SELECT source_file_id AS id, upload_id, completed_at FROM uploads ORDER BY 1"),
  ).toEqual([
    { id: "f1", upload_id: null, completed_at: 2 },
    { id: "f2", upload_id: null, completed_at: 3 },
    { id: "f3", upload_id: "multi", completed_at: null },
    { id: "f4", upload_id: null, completed_at: 5 },
  ]);
  expect(rows(db, "SELECT * FROM upload_parts")).toEqual([
    { source_file_id: "f3", part_number: 1, etag: "etag", byte_size: 1 },
  ]);
  db.close();
});

it("preserves active browser sessions and OAuth grants while keeping revoked ones invalid", async () => {
  const { db, env } = await rebuilt();
  const principal = (headers: Record<string, string>) =>
    requestPrincipal(new Request(origin, { headers }), env);
  expect(await principal({ cookie: "streamist_session=cookie" })).toMatchObject({
    user: { id: "u1", owner: true },
    credential: "session:s",
  });
  expect(await principal({ cookie: "streamist_session=nameless" })).toBeNull();
  const app = await principal({ authorization: `Bearer ${"a".repeat(43)}` });
  expect(app).toMatchObject({ clientId: "streamist-cli", credential: "grant:live" });
  expect([...app!.scopes]).toEqual(["library:read"]);
  expect(await principal({ authorization: `Bearer ${"b".repeat(43)}` })).toBeNull();

  expect(rows(db, "SELECT id, name, dpop_jkt, created_at FROM oauth_grants ORDER BY id")).toEqual([
    { id: "bound", name: null, dpop_jkt: "thumbprint", created_at: 6 },
    { id: "live", name: "Desktop", dpop_jkt: null, created_at: 6 },
    { id: "nameless", name: null, dpop_jkt: null, created_at: 21 },
  ]);
  const renew = async (token: string, client = "streamist-cli") =>
    (
      await oauth.request(
        "/token",
        {
          method: "POST",
          body: new URLSearchParams({
            client_id: client,
            grant_type: "refresh_token",
            refresh_token: token,
          }),
        },
        env,
      )
    ).status;
  expect(await renew("ended")).toBe(400);
  // Bound to a DPoP key not proven by this request.
  expect(await renew("bound", "streamist-windows")).toBe(400);
  expect(await renew("nameless")).toBe(200);
  expect(await renew("live")).toBe(200);
  // Replaying a refresh token rotated before the rebuild still revokes the grant.
  expect(await renew("used")).toBe(400);
  expect(rows(db, "SELECT id FROM oauth_grants ORDER BY id")).toEqual([
    { id: "bound" },
    { id: "nameless" },
  ]);
  expect(await principal({ authorization: `Bearer ${"a".repeat(43)}` })).toBeNull();
  db.close();
});
