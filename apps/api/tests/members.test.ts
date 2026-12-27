import { expect, it } from "vite-plus/test";

import countOpenInvitations from "../src/accounts-db/auth/count-open-invitations.sql";
import countOtherInvitations from "../src/accounts-db/auth/count-other-invitations.sql";
import createInvitation from "../src/accounts-db/auth/create-invitation.sql";
import createOpenInvitation from "../src/accounts-db/auth/create-open-invitation.sql";
import findInvitationFor from "../src/accounts-db/auth/find-invitation-for.sql";
import findInvitation from "../src/accounts-db/auth/find-invitation.sql";
import insertSetupInvitation from "../src/accounts-db/auth/insert-setup-invitation.sql";
import listInvitations from "../src/accounts-db/auth/list-invitations.sql";
import listMembers from "../src/accounts-db/auth/list-members.sql";
import revokeInvitation from "../src/accounts-db/auth/revoke-invitation.sql";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

const week = 7 * 24 * 60 * 60 * 1000;

it("lists members, owner first, with when they were last active", async () => {
  const db = openAccountsDb();
  const d1 = fakeD1(db);
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('m','member','Member','m',2,2,0), ('o','owner','Owner','o',1,1,1), ('n','new','New','n',3,3,0);
 INSERT INTO sessions(id,user_id,token_hash,created_at,last_seen_at,expires_at)
   VALUES ('s1','o','h1',1,40,100), ('s2','m','h2',1,10,100);
 INSERT INTO oauth_grants(id,user_id,client_id,scope,created_at)
   VALUES ('g','m','streamist-cli','library:read',5);
 INSERT INTO oauth_refresh_tokens(token_hash,grant_id,expires_at,created_at) VALUES ('r','g',100,30);
 `);
    expect(
      (await listMembers.run(d1)).map((row) => [row.id, row.is_owner, row.last_active_at]),
    ).toEqual([
      ["o", 1, 40],
      ["m", 0, 30],
      ["n", 0, 0],
    ]);
  } finally {
    db.close();
  }
});

it("makes, replaces, lists and revokes registration links", async () => {
  const db = openAccountsDb();
  const d1 = fakeD1(db);
  try {
    db.exec(`
 INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
   VALUES ('o','owner','Owner','o',1,1,1);
 `);
    const create = async (tokenHash: string, username: string | null, id: string, now: number) =>
      (
        username === null
          ? await createOpenInvitation.run(d1, {
              tokenHash,
              expiresAt: now + week,
              id,
              createdAt: now,
            })
          : await createInvitation.run(d1, {
              tokenHash,
              username,
              expiresAt: now + week,
              id,
              createdAt: now,
            })
      )
        ? 1
        : 0;
    expect(await create("h1", "Guest", "i1", 10)).toBe(1);
    expect(await create("h2", null, "i2", 20)).toBe(1);
    // A member's username is taken; a link for the same username replaces the earlier one
    // and registers it as written last.
    expect(await create("h3", "OWNER", "i3", 30)).toBe(0);
    expect(await findInvitationFor.run(d1, { now: 40, username: "guest" })).toHaveLength(1);
    expect(await countOpenInvitations.run(d1, { now: 40 })).toEqual({ count: 2 });
    expect(await countOtherInvitations.run(d1, { now: 40, username: "guest" })).toEqual({
      count: 1,
    });
    // Whoever registers through the earlier link has to start again with the new one.
    db.exec(`INSERT INTO auth_challenges(id,challenge,invitation_id,username,display_name,expires_at)
      VALUES ('c','v','i1','guest','Guest',100)`);
    expect(await create("h4", "guest", "i4", 40)).toBe(1);
    expect(db.prepare("SELECT id FROM auth_challenges").all()).toEqual([]);
    expect(await findInvitation.run(d1, { tokenHash: "h1", now: 50 })).toBeNull();
    expect(await findInvitation.run(d1, { tokenHash: "h4", now: 50 })).toEqual({
      id: "i4",
      username: "guest",
      owner: 0,
    });

    // The setup link is never listed or revoked here.
    db.exec("DELETE FROM users");
    await insertSetupInvitation.run(d1, {
      id: "setup",
      tokenHash: "setup",
      createdAt: 1,
      expiresAt: week * 2,
    });

    expect(
      (await listInvitations.run(d1, { now: 50 })).map((row) => [row.id, row.username]),
    ).toEqual([
      ["i4", "guest"],
      ["i2", null],
    ]);
    expect(await listInvitations.run(d1, { now: week + 25 })).toHaveLength(1);
    expect(await revokeInvitation.run(d1, { id: "setup" })).toBeNull();
    expect(await revokeInvitation.run(d1, { id: "i2" })).toEqual({ id: "i2" });
    expect(await listInvitations.run(d1, { now: 50 })).toHaveLength(1);
  } finally {
    db.close();
  }
});
