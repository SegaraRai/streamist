import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

const accountQuery = (name: string) =>
  readFileSync(new URL("../src/accounts-db/" + name + ".sql", import.meta.url), "utf8");

const findGrant = accountQuery("ops/find-grant");
const forgetExpiredGrants = accountQuery("ops/forget-expired-grants");
const listGrants = accountQuery("ops/list-grants");
const renameGrant = accountQuery("ops/rename-grant");
const recordGrant = accountQuery("auth/record-grant");

const folder = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .toSorted();

function directory() {
  const db = new DatabaseSync(":memory:");
  for (const name of migrations) {
    db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('a','alice','Alice','a',1,1,1), ('b','bob','Bob','b',1,1,0);
 `);
  return db;
}

const refresh = (
  db: DatabaseSync,
  hash: string,
  family: string,
  generation: number,
  user: string,
  values: {
    created: number;
    expires?: number;
    revoked?: number;
    replaced?: string;
  },
) =>
  db
    .prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, family_id, generation, user_id, client_id, scope, expires_at, revoked_at,
         replaced_by_hash, created_at)
       VALUES (?, ?, ?, ?, 'streamist-mcp-http', 'library:read playback offline_access', ?, ?, ?, ?)`,
    )
    .run(
      hash,
      family,
      generation,
      user,
      values.expires ?? 1_000,
      values.revoked ?? null,
      values.replaced ?? null,
      values.created,
    );

it("lists an account's live grants with the name chosen when it was accepted", () => {
  const db = directory();
  try {
    const code = db.prepare(
      `INSERT INTO oauth_authorization_codes
        (token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
         expires_at, created_at, name)
       VALUES (?, ?, ?, 'streamist-mcp-http', 'uri', 'v', 'scope', 100, 1, ?)`,
    );
    for (const [family, user, name] of [
      ["named", "a", "Claude on laptop"],
      ["rotated", "a", null],
      ["revoked", "a", null],
      ["expired", "a", null],
      ["other", "b", null],
    ] as const) {
      code.run(family, `request-${family}`, user, name);
      db.prepare(recordGrant).run({ now: 5, codeHash: family });
    }
    refresh(db, "n0", "named", 0, "a", { created: 30 });
    refresh(db, "o0", "rotated", 0, "a", { created: 10, revoked: 40, replaced: "o1" });
    refresh(db, "o1", "rotated", 1, "a", { created: 40 });
    refresh(db, "v0", "revoked", 0, "a", { created: 50, revoked: 60 });
    refresh(db, "e0", "expired", 0, "a", { created: 10, expires: 90 });
    refresh(db, "b0", "other", 0, "b", { created: 10 });

    expect(db.prepare(listGrants).all({ userId: "a", now: 100 })).toEqual([
      {
        family_id: "rotated",
        client_id: "streamist-mcp-http",
        name: null,
        created_at: 5,
        last_used_at: 40,
        expires_at: 1_000,
        scope: "library:read playback offline_access",
        client_name: null,
      },
      {
        family_id: "named",
        client_id: "streamist-mcp-http",
        name: "Claude on laptop",
        created_at: 5,
        last_used_at: 30,
        expires_at: 1_000,
        scope: "library:read playback offline_access",
        client_name: null,
      },
    ]);

    // An account names and finds only its own grants.
    expect(
      db.prepare(renameGrant).run({ name: "Mine", familyId: "other", userId: "a" }).changes,
    ).toBe(0);
    expect(db.prepare(findGrant).get({ familyId: "other", userId: "a" })).toBeUndefined();
    expect(
      db.prepare(renameGrant).run({ name: "Desktop", familyId: "rotated", userId: "a" }).changes,
    ).toBe(1);
    expect(db.prepare("SELECT name FROM oauth_grants WHERE family_id='rotated'").get()).toEqual({
      name: "Desktop",
    });

    // A code starts one grant: using it twice fails.
    expect(() => db.prepare(recordGrant).run({ now: 6, codeHash: "named" })).toThrow();

    db.prepare("DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?").run(100);
    db.exec(forgetExpiredGrants);
    expect(
      db
        .prepare("SELECT family_id FROM oauth_grants ORDER BY family_id")
        .all()
        .map((row) => row.family_id),
    ).toEqual(["named", "other", "revoked", "rotated"]);
  } finally {
    db.close();
  }
});
