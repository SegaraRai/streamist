import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { registerAccount } from "../src/auth/accounts.ts";

function directory() {
  const db = new DatabaseSync(":memory:");
  const folder = new URL("../migrations/", import.meta.url);
  const files = readdirSync(folder)
    .filter((f) => f.endsWith(".sql"))
    .toSorted();
  for (const f of files.filter((name) => name < "0010")) {
    db.exec(readFileSync(new URL(f, folder), "utf8"));
  }
  return {
    db,
    migrate: () =>
      db.exec("BEGIN;" + readFileSync(new URL("0010_accounts.sql", folder), "utf8") + "COMMIT;"),
  };
}
it("retains the owner, credentials and pending uploads through the directory migration", () => {
  const { db, migrate } = directory();
  try {
    db.exec(`
 INSERT INTO users VALUES ('a',1,'alice','Alice','old-library',1,2,'en');
 INSERT INTO sessions VALUES ('s','a',4,1,2,NULL,'sess');
 INSERT INTO passkeys VALUES ('p','a',X'12',1,'[]','device',0,1,'phone');
 INSERT INTO uploads(source_file_id,user_id,source_id,object_key,filename,kind,media_type,byte_size,expected_sha256,status,created_at) VALUES ('f','a','src','obj','file','audio','audio/flac',2,'hash','pending',1);
 INSERT INTO upload_parts VALUES ('f',1,'etag',2,1);
 INSERT INTO auth_challenges VALUES ('c','v','authentication',NULL,NULL,'a',3,1);
 INSERT INTO oauth_access_tokens VALUES ('x','family','a','client','library',10,NULL,1);
 INSERT INTO oauth_refresh_tokens VALUES ('y','family',1,'a','client','library',10,NULL,NULL,1,NULL);
 INSERT INTO oauth_authorization_requests VALUES ('r','a','client','uri','v','scope','state',10,NULL,1);
 INSERT INTO oauth_authorization_codes VALUES ('h','r','a','client','uri','v','scope',10,NULL,1);
 `);
    const rows = () =>
      [
        "sessions",
        "passkeys",
        "uploads",
        "upload_parts",
        "oauth_access_tokens",
        "oauth_refresh_tokens",
        "oauth_authorization_requests",
        "oauth_authorization_codes",
      ].map((t) => db.prepare("SELECT * FROM " + t).all());
    const before = rows();
    migrate();
    expect(rows()).toEqual(before);
    expect(db.prepare("SELECT user_id FROM auth_challenges").get()).toMatchObject({ user_id: "a" });
    expect(db.prepare("SELECT * FROM users").get()).toMatchObject({
      id: "a",
      is_owner: 1,
      locale: "en",
      durable_object_name: "old-library",
    });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
it("allows one bootstrap and only the invited identity with a live code", () => {
  const { db, migrate } = directory();
  try {
    migrate();
    const add = db.prepare(
      "INSERT INTO auth_challenges(id,challenge,kind,username,display_name,expires_at,created_at,invitation_hash) VALUES (?,'v','registration',?,'name',100,1,?)",
    );
    const register = (id: string, challenge: string, now = 2) =>
      db.prepare(registerAccount).run(id, id, now, now, challenge, now, now).changes;
    add.run("1", "owner", null);
    add.run("2", "racer", null);
    expect(register("a", "1")).toBe(1);
    expect(register("b", "2")).toBe(0);
    db.exec("INSERT INTO account_invitations VALUES ('h','guest',50)");
    add.run("3", "other", "h");
    add.run("4", "guest", "h");
    add.run("5", "guest", "old");
    expect(register("b", "3")).toBe(0);
    expect(register("b", "4", 51)).toBe(0);
    expect(register("b", "5")).toBe(0);
    expect(register("b", "4")).toBe(1);
    expect(
      db.prepare("SELECT is_owner,durable_object_name FROM users WHERE id='b'").get(),
    ).toMatchObject({ is_owner: 0, durable_object_name: "b" });
  } finally {
    db.close();
  }
});
