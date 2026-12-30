import { isoCBOR } from "@simplewebauthn/server/helpers";
import { expect, it } from "vite-plus/test";

import { auth } from "../src/auth/auth.ts";
import type { Env } from "../src/env.ts";
import { base64Url, sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

const ORIGIN = "https://music.example";
const RP_ID = "music.example";

/** The only managed profile of the libraries. */
const OWN_PROFILE = "0197a3a6-6f6c-7000-8000-000000000001";
const FOREIGN_PROFILE = "0197a3a6-6f6c-7000-8000-000000000002";

const encoder = new TextEncoder();

/** What a browser returns for a new ES256 passkey with user verification and no attestation. */
async function createPasskey(challenge: string) {
  const { publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
  const coseKey = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, point.slice(1, 33)],
      [-3, point.slice(33)],
    ]),
  );
  const id = crypto.getRandomValues(new Uint8Array(16));
  const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(RP_ID)));
  const authData = new Uint8Array([
    ...rpIdHash,
    // User present, user verified, and attested credential data included.
    0x45,
    // The signature counter and the authenticator's model, all zeros.
    ...new Uint8Array(4 + 16),
    0,
    id.length,
    ...id,
    ...coseKey,
  ]);
  return {
    id: base64Url(id),
    rawId: base64Url(id),
    type: "public-key",
    clientExtensionResults: {},
    response: {
      clientDataJSON: base64Url(
        encoder.encode(JSON.stringify({ type: "webauthn.create", challenge, origin: ORIGIN })),
      ),
      attestationObject: base64Url(
        isoCBOR.encode(
          new Map<string, string | Uint8Array | Map<string, never>>([
            ["fmt", "none"],
            ["attStmt", new Map<string, never>()],
            ["authData", authData],
          ]),
        ),
      ),
      transports: ["internal"],
    },
  };
}

/** An instance with its owner and two invitations: `open` for any username, `named` for `guest`. */
async function instance() {
  const db = openAccountsDb();
  const now = Date.now();
  db.prepare(
    `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
     VALUES ('o', 'owner', 'Owner', 'o', ?, ?, 1)`,
  ).run(now, now);
  const invite = db.prepare(
    `INSERT INTO account_invitations (id, token_hash, username, owner, created_at, expires_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
  );
  invite.run("i1", await sha256("open"), null, now, now + 60_000);
  invite.run("i2", await sha256("named"), "guest", now, now + 60_000);
  const env = {
    APP_ORIGIN: ORIGIN,
    RP_ID,
    STAGE: "production",
    ACCOUNTS: fakeD1(db),
    LIBRARIES: {
      getByName: () => ({ hasManagedProfile: async (id: string) => id === OWN_PROFILE }),
    },
  } as unknown as Env;
  const post = (path: string, body: unknown, cookie?: string) =>
    auth.request(
      path,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...(cookie && { cookie }) },
        body: JSON.stringify(body),
      },
      env,
    );
  return { db, post };
}

it.each([
  ["open", "newcomer"],
  ["named", "guest"],
])("registers an account through the %s invitation", async (code, username) => {
  const { db, post } = await instance();
  try {
    const started = await post("/register/options", { code, username });
    expect(started.status).toBe(200);
    const { challengeId, options } = await started.json<{
      challengeId: string;
      options: { challenge: string };
    }>();

    const response = await createPasskey(options.challenge);
    const finished = await post("/register/verify", { challengeId, response });
    expect(finished.status).toBe(200);
    expect(finished.headers.get("set-cookie")).toMatch(/^streamist_session=[^;]/u);

    expect(
      db
        .prepare(
          `SELECT users.username, users.is_owner, passkeys.id AS passkey
           FROM users JOIN passkeys ON passkeys.user_id = users.id`,
        )
        .all(),
    ).toMatchObject([{ username, is_owner: 0, passkey: response.id }]);

    // The link works once.
    expect((await post("/register/invitation", { code })).status).toBe(404);
  } finally {
    db.close();
  }
});

it("refuses a username that an account has, in any letter case", async () => {
  const { db, post } = await instance();
  try {
    for (const username of ["owner", "OWNER"]) {
      const response = await post("/register/options", { code: "open", username });
      expect(response.status, username).toBe(409);
    }
  } finally {
    db.close();
  }
});

it.each([
  ["forgets the profile of another account", FOREIGN_PROFILE, true],
  ["keeps a profile of the same account", OWN_PROFILE, false],
])("%s when a browser signs in", async (_name, profileId, forgets) => {
  const { db, post } = await instance();
  try {
    const started = await post("/register/options", { code: "open", username: "newcomer" });
    const { challengeId, options } = await started.json<{
      challengeId: string;
      options: { challenge: string };
    }>();
    const response = await createPasskey(options.challenge);
    const finished = await post(
      "/register/verify",
      { challengeId, response },
      `streamist_profile=${profileId}`,
    );
    expect(finished.status).toBe(200);
    const cookies = finished.headers.getSetCookie();
    expect(cookies[0]).toMatch(/^streamist_session=[^;]/u);
    expect(cookies.some((cookie) => cookie.startsWith("streamist_profile=;"))).toBe(forgets);
  } finally {
    db.close();
  }
});
