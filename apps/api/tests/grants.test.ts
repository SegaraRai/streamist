import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { openAccountsDb } from "./d1-fixtures.ts";

const accountQuery = (name: string) =>
  readFileSync(new URL("../src/accounts-db/" + name + ".sql", import.meta.url), "utf8");

const findGrant = accountQuery("ops/find-grant");
const forgetExpiredGrants = accountQuery("ops/forget-expired-grants");
const listGrants = accountQuery("ops/list-grants");
const renameGrant = accountQuery("ops/rename-grant");
const recordGrant = accountQuery("auth/record-grant");

function directory() {
  const db = openAccountsDb();
  db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('a','alice','Alice','a',1,1,1), ('b','bob','Bob','b',1,1,0);
 `);
  return db;
}

const refresh = (
  db: DatabaseSync,
  hash: string,
  grantId: string,
  values: {
    created: number;
    expires?: number;
    replaced?: string;
  },
) =>
  db
    .prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, grant_id, expires_at, replaced_by_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(hash, grantId, values.expires ?? 1_000, values.replaced ?? null, values.created);

it("lists an account's live grants with the name chosen when it was accepted", () => {
  const db = directory();
  try {
    const code = db.prepare(
      `INSERT INTO oauth_authorizations
        (request_hash, code_hash, user_id, client_id, redirect_uri, code_challenge, scope, state,
         expires_at, name)
       VALUES (?, ?, ?, 'streamist-mcp-http', 'uri', 'v', 'library:read playback offline_access',
         'opaque', 100, ?)`,
    );
    for (const [id, user, name] of [
      ["named", "a", "Claude on laptop"],
      ["rotated", "a", null],
      ["expired", "a", null],
      ["other", "b", null],
    ] as const) {
      code.run(`request-${id}`, id, user, name);
      db.prepare(recordGrant).run({ id, now: 5, codeHash: id, dpopJkt: null });
    }
    refresh(db, "n0", "named", { created: 30 });
    refresh(db, "o0", "rotated", { created: 10, replaced: "o1" });
    refresh(db, "o1", "rotated", { created: 40 });
    refresh(db, "e0", "expired", { created: 10, expires: 90 });
    refresh(db, "b0", "other", { created: 10 });

    expect(db.prepare(listGrants).all({ userId: "a", now: 100 })).toEqual([
      {
        id: "rotated",
        client_id: "streamist-mcp-http",
        name: null,
        created_at: 5,
        last_used_at: 40,
        expires_at: 1_000,
        scope: "library:read playback offline_access",
        client_name: null,
      },
      {
        id: "named",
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
      db.prepare(renameGrant).run({ name: "Mine", grantId: "other", userId: "a" }).changes,
    ).toBe(0);
    expect(db.prepare(findGrant).get({ grantId: "other", userId: "a" })).toBeUndefined();
    expect(
      db.prepare(renameGrant).run({ name: "Desktop", grantId: "rotated", userId: "a" }).changes,
    ).toBe(1);
    expect(db.prepare("SELECT name FROM oauth_grants WHERE id='rotated'").get()).toEqual({
      name: "Desktop",
    });

    // A grant has one token in use.
    expect(() => refresh(db, "n1", "named", { created: 50 })).toThrow();

    db.prepare("DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?").run(100);
    db.exec(forgetExpiredGrants);
    expect(
      db
        .prepare("SELECT id FROM oauth_grants ORDER BY id")
        .all()
        .map((row) => row.id),
    ).toEqual(["named", "other", "rotated"]);
  } finally {
    db.close();
  }
});
