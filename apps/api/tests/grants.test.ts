import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import {
  findGrant,
  forgetExpiredGrants,
  listGrants,
  recordGrant,
  renameGrant,
} from "../src/auth/grants.ts";

const folder = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .toSorted();

/** A directory migrated up to, but not including, `before`. */
function directory(before = "9999") {
  const db = new DatabaseSync(":memory:");
  for (const name of migrations.filter((file) => file < before)) {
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

it("keeps the grants signed in before grants were recorded, under the client's name", () => {
  const db = directory("0015");
  try {
    refresh(db, "r1", "f1", 0, "a", { created: 10, revoked: 20, replaced: "r2" });
    refresh(db, "r2", "f1", 1, "a", { created: 20 });
    db.exec(readFileSync(new URL("0015_oauth_grants.sql", folder), "utf8"));
    expect(db.prepare("SELECT * FROM oauth_grants").all()).toEqual([
      {
        family_id: "f1",
        user_id: "a",
        client_id: "streamist-mcp-http",
        name: null,
        created_at: 10,
      },
    ]);
  } finally {
    db.close();
  }
});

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
      db.prepare(recordGrant).run(5, family);
    }
    refresh(db, "n0", "named", 0, "a", { created: 30 });
    refresh(db, "o0", "rotated", 0, "a", { created: 10, revoked: 40, replaced: "o1" });
    refresh(db, "o1", "rotated", 1, "a", { created: 40 });
    refresh(db, "v0", "revoked", 0, "a", { created: 50, revoked: 60 });
    refresh(db, "e0", "expired", 0, "a", { created: 10, expires: 90 });
    refresh(db, "b0", "other", 0, "b", { created: 10 });

    expect(db.prepare(listGrants).all("a", 100)).toEqual([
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
    expect(db.prepare(renameGrant).run("Mine", "other", "a").changes).toBe(0);
    expect(db.prepare(findGrant).get("other", "a")).toBeUndefined();
    expect(db.prepare(renameGrant).run("Desktop", "rotated", "a").changes).toBe(1);
    expect(db.prepare("SELECT name FROM oauth_grants WHERE family_id='rotated'").get()).toEqual({
      name: "Desktop",
    });

    // A code starts one grant: using it twice fails.
    expect(() => db.prepare(recordGrant).run(6, "named")).toThrow();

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
