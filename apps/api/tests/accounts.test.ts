import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { findInvitation, registerAccount, replaceSetupInvitation } from "../src/auth/accounts.ts";

function directory() {
  const db = new DatabaseSync(":memory:");
  const folder = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(folder).toSorted()) {
    db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  return db;
}

it("creates the owner only through the setup link while the instance is empty", () => {
  const db = directory();
  try {
    const [clear, insert] = replaceSetupInvitation;
    const issue = (hash: string) => {
      db.exec(clear);
      return db.prepare(insert).run(hash, 100).changes;
    };
    const add = db.prepare(
      "INSERT INTO auth_challenges(id,challenge,kind,username,display_name,expires_at,created_at,invitation_hash) VALUES (?,'v','registration',?,'name',100,1,?)",
    );
    const register = (id: string, challenge: string, now = 2) =>
      db.prepare(registerAccount).run(id, id, now, now, challenge, now, now).changes;
    expect(issue("old")).toBe(1);
    expect(issue("setup")).toBe(1);
    add.run("1", "replaced", "old");
    add.run("2", "owner", "setup");
    add.run("3", "racer", "setup");
    add.run("4", "nobody", null);
    expect(db.prepare(findInvitation).get("setup", 2)).toMatchObject({ username: null, owner: 1 });
    expect(register("x", "1")).toBe(0);
    expect(register("x", "4")).toBe(0);
    expect(register("a", "2")).toBe(1);
    expect(register("b", "3")).toBe(0);
    expect(db.prepare(findInvitation).get("setup", 2)).toBeUndefined();
    expect(issue("again")).toBe(0);
    expect(db.prepare("SELECT is_owner FROM users WHERE id='a'").get()).toMatchObject({
      is_owner: 1,
    });
  } finally {
    db.close();
  }
});

it("registers members only under a live invitation and its username", () => {
  const db = directory();
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('o','owner','Owner','o',1,1,1);
 INSERT INTO account_invitations(token_hash,username,owner,expires_at) VALUES ('named','Guest',0,50);
 INSERT INTO account_invitations(token_hash,username,owner,expires_at) VALUES ('open',NULL,0,50);
 INSERT INTO account_invitations(token_hash,username,owner,expires_at) VALUES ('stale-setup',NULL,1,50);
 `);
    const add = db.prepare(
      "INSERT INTO auth_challenges(id,challenge,kind,username,display_name,expires_at,created_at,invitation_hash) VALUES (?,'v','registration',?,'name',100,1,?)",
    );
    const register = (id: string, challenge: string, now = 2) =>
      db.prepare(registerAccount).run(id, id, now, now, challenge, now, now).changes;
    add.run("1", "other", "named");
    add.run("2", "guest", "named");
    add.run("3", "chosen", "open");
    add.run("4", "late", "open");
    add.run("5", "usurper", "stale-setup");
    expect(db.prepare(findInvitation).get("stale-setup", 2)).toBeUndefined();
    expect(register("b", "1")).toBe(0);
    expect(register("b", "2", 51)).toBe(0);
    expect(register("b", "5")).toBe(0);
    expect(register("b", "2")).toBe(1);
    expect(register("c", "3")).toBe(1);
    expect(db.prepare("SELECT is_owner,username FROM users WHERE id='c'").get()).toMatchObject({
      is_owner: 0,
      username: "chosen",
    });
  } finally {
    db.close();
  }
});
