import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { findInvitation, replaceSetupInvitation } from "../src/auth/accounts.ts";
import {
  countOtherInvitations,
  createInvitation,
  findInvitationFor,
  listInvitations,
  listMembers,
  revokeInvitation,
} from "../src/auth/members.ts";

const folder = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .toSorted();

function directory() {
  const db = new DatabaseSync(":memory:");
  for (const name of migrations) {
    db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  return db;
}

const week = 7 * 24 * 60 * 60 * 1000;

it("lists members, owner first, with when they were last active", () => {
  const db = directory();
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('m','member','Member','m',2,2,0), ('o','owner','Owner','o',1,1,1), ('n','new','New','n',3,3,0);
 INSERT INTO sessions(id,user_id,token_hash,created_at,last_seen_at,expires_at)
   VALUES ('s1','o','h1',1,40,100), ('s2','m','h2',1,10,100);
 INSERT INTO oauth_refresh_tokens(token_hash,family_id,generation,user_id,client_id,scope,expires_at,created_at)
   VALUES ('r','f',0,'m','streamist-cli','library:read',100,30);
 `);
    expect(
      db
        .prepare(listMembers)
        .all()
        .map((row) => [row.id, row.is_owner, row.last_active_at]),
    ).toEqual([
      ["o", 1, 40],
      ["m", 0, 30],
      ["n", 0, 0],
    ]);
  } finally {
    db.close();
  }
});

it("makes, replaces, lists and revokes registration links", () => {
  const db = directory();
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('o','owner','Owner','o',1,1,1);
 `);
    const create = (hash: string, username: string | null, id: string, now: number) =>
      db.prepare(createInvitation).run(hash, username, now + week, id, now).changes;
    expect(create("h1", "Guest", "i1", 10)).toBe(1);
    expect(create("h2", null, "i2", 20)).toBe(1);
    // A member's username is taken; a link for the same username replaces the earlier one
    // and registers it as written last.
    expect(create("h3", "OWNER", "i3", 30)).toBe(0);
    expect(db.prepare(findInvitationFor).get(40, "guest")).toBeDefined();
    expect(db.prepare(countOtherInvitations).get(40, "guest")).toEqual({ count: 1 });
    expect(create("h4", "guest", "i4", 40)).toBe(1);
    expect(db.prepare(findInvitation).get("h1", 50)).toBeUndefined();
    expect(db.prepare(findInvitation).get("h4", 50)).toEqual({ username: "guest", owner: 0 });

    // The setup link is never listed or revoked here.
    const [, setup] = replaceSetupInvitation;
    db.exec("DELETE FROM users");
    db.prepare(setup).run("setup", week * 2);
    expect(
      db.prepare("SELECT id IS NOT NULL AS has_id FROM account_invitations WHERE owner = 1").get(),
    ).toEqual({ has_id: 1 });

    expect(
      db
        .prepare(listInvitations)
        .all(50)
        .map((row) => [row.id, row.username]),
    ).toEqual([
      ["i4", "guest"],
      ["i2", null],
    ]);
    expect(db.prepare(listInvitations).all(week + 25)).toHaveLength(1);
    const setupId = db.prepare("SELECT id FROM account_invitations WHERE owner = 1").get()?.id;
    expect(db.prepare(revokeInvitation).run(setupId as string).changes).toBe(0);
    expect(db.prepare(revokeInvitation).run("i2").changes).toBe(1);
    expect(db.prepare(listInvitations).all(50)).toHaveLength(1);
  } finally {
    db.close();
  }
});
