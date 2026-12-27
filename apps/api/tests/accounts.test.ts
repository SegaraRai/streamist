import { batch } from "reylo";
import { expect, it } from "vite-plus/test";

import clearSetupInvitations from "../src/accounts-db/auth/clear-setup-invitations.sql";
import findInvitation from "../src/accounts-db/auth/find-invitation.sql";
import insertSetupInvitation from "../src/accounts-db/auth/insert-setup-invitation.sql";
import registerAccount from "../src/accounts-db/auth/register-account.sql";
import { libraryName } from "../src/auth/accounts.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

it("creates the owner only through the setup link while the instance is empty", async () => {
  const db = openAccountsDb();
  const d1 = fakeD1(db);
  try {
    const issue = async (tokenHash: string) => {
      const [, inserted] = await batch(d1, [
        clearSetupInvitations.bindParams(),
        insertSetupInvitation.bindParams({
          id: tokenHash,
          tokenHash,
          createdAt: 1,
          expiresAt: 100,
        }),
      ]);
      return inserted ? 1 : 0;
    };
    const add = db.prepare(
      `INSERT INTO auth_challenges(id,challenge,username,display_name,expires_at,invitation_id)
       SELECT ?,'v',?,'name',100,id FROM account_invitations WHERE token_hash = ?`,
    );
    const register = async (id: string, challengeId: string, now = 2) =>
      (await registerAccount.run(d1, {
        id,
        durableObjectName: id,
        createdAt: now,
        updatedAt: now,
        challengeId,
        now,
      }))
        ? 1
        : 0;
    expect(await issue("old")).toBe(1);
    add.run("1", "replaced", "old");
    expect(await issue("setup")).toBe(1);
    add.run("2", "owner", "setup");
    add.run("3", "racer", "setup");
    // A login challenge (without an invitation) cannot register an account.
    db.exec("INSERT INTO auth_challenges(id,challenge,expires_at) VALUES ('4','v',100)");
    expect(await findInvitation.run(d1, { tokenHash: "setup", now: 2 })).toMatchObject({
      username: null,
      owner: 1,
    });
    expect(await register("x", "1")).toBe(0);
    expect(await register("x", "4")).toBe(0);
    expect(await register("a", "2")).toBe(1);
    expect(await register("b", "3")).toBe(0);
    expect(await findInvitation.run(d1, { tokenHash: "setup", now: 2 })).toBeNull();
    expect(await issue("again")).toBe(0);
    expect(db.prepare("SELECT is_owner FROM users WHERE id='a'").get()).toMatchObject({
      is_owner: 1,
    });
  } finally {
    db.close();
  }
});

it("registers members only under a live invitation and its username", async () => {
  const db = openAccountsDb();
  const d1 = fakeD1(db);
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('o','owner','Owner','o',1,1,1);
 INSERT INTO account_invitations(id,token_hash,username,owner,created_at,expires_at) VALUES ('i1','named','Guest',0,1,50);
 INSERT INTO account_invitations(id,token_hash,username,owner,created_at,expires_at) VALUES ('i2','open',NULL,0,1,50);
 INSERT INTO account_invitations(id,token_hash,username,owner,created_at,expires_at) VALUES ('i3','stale-setup',NULL,1,1,50);
 `);
    const add = db.prepare(
      `INSERT INTO auth_challenges(id,challenge,username,display_name,expires_at,invitation_id)
       SELECT ?,'v',?,'name',100,id FROM account_invitations WHERE token_hash = ?`,
    );
    const register = async (id: string, challengeId: string, now = 2) =>
      (await registerAccount.run(d1, {
        id,
        durableObjectName: id,
        createdAt: now,
        updatedAt: now,
        challengeId,
        now,
      }))
        ? 1
        : 0;
    add.run("1", "other", "named");
    add.run("2", "guest", "named");
    add.run("3", "chosen", "open");
    add.run("4", "late", "open");
    add.run("5", "usurper", "stale-setup");
    expect(await findInvitation.run(d1, { tokenHash: "stale-setup", now: 2 })).toBeNull();
    expect(await register("b", "1")).toBe(0);
    expect(await register("b", "2", 51)).toBe(0);
    expect(await register("b", "5")).toBe(0);
    expect(await register("b", "2")).toBe(1);
    expect(await register("c", "3")).toBe(1);
    expect(db.prepare("SELECT is_owner,username FROM users WHERE id='c'").get()).toMatchObject({
      is_owner: 0,
      username: "chosen",
    });
  } finally {
    db.close();
  }
});

it("resolves a user's library Durable Object name via D1", async () => {
  const db = openAccountsDb();
  const d1 = fakeD1(db);
  try {
    db.exec(
      "INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner) VALUES ('u1','alice','Alice','lib-u1',1,1,1)",
    );

    expect(await libraryName(d1, "u1")).toBe("lib-u1");
    expect(await libraryName(d1, "missing")).toBeNull();
  } finally {
    db.close();
  }
});
