import type { DatabaseSync } from "node:sqlite";

import { LIMITS } from "@streamist/core/limits";
import { describe, expect, it, vi } from "vite-plus/test";

import { DPOP_ALGORITHMS } from "../src/auth/dpop.ts";
import { jwkThumbprint, publicKey, type KeyAlgorithm } from "../src/auth/key-proof.ts";
import {
  changeGrantScope,
  endGrant,
  oauth,
  oauthAuthorizationServerMetadata,
  optionalScopes,
} from "../src/auth/oauth.ts";
import { tokenPrincipal } from "../src/auth/principal.ts";
import type { Env } from "../src/env.ts";
import { base64Url, sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

const origin = "https://music.example";
// The OAuth router is tested on its own, so its token endpoint is at /token rather than /oauth/token.
const tokenEndpoint = `${origin}/token`;
const clientId = "streamist-windows";
const redirectUri = "http://127.0.0.1:49152/oauth/callback";
const verifier = "v".repeat(43);

const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** A device key, signing DPoP proofs as the native apps do. */
async function deviceKey(alg: Exclude<KeyAlgorithm, "RS256"> = "ES256") {
  const genParams = {
    "ML-DSA-87": {
      name: "ML-DSA-87" as const,
    },
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
    },
    "ML-DSA-44": {
      name: "ML-DSA-44" as const,
    },
    ES512: {
      name: "ECDSA" as const,
      namedCurve: "P-521" as const,
    },
    ES384: {
      name: "ECDSA" as const,
      namedCurve: "P-384" as const,
    },
    ES256: {
      name: "ECDSA" as const,
      namedCurve: "P-256" as const,
    },
  }[alg];
  const signParams = {
    "ML-DSA-87": {
      name: "ML-DSA-87" as const,
    },
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
    },
    "ML-DSA-44": {
      name: "ML-DSA-44" as const,
    },
    ES512: {
      name: "ECDSA" as const,
      hash: "SHA-512" as const,
    },
    ES384: {
      name: "ECDSA" as const,
      hash: "SHA-384" as const,
    },
    ES256: {
      name: "ECDSA" as const,
      hash: "SHA-256" as const,
    },
  }[alg];
  const pair = (await crypto.subtle.generateKey(genParams, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prove = async (claims: Record<string, unknown> = {}, withPrivateKey = false) => {
    const header = {
      typ: "dpop+jwt",
      alg,
      jwk: withPrivateKey ? privateJwk : jwk,
    };
    const input = `${encode(header)}.${encode({
      jti: crypto.randomUUID(),
      htm: "POST",
      htu: tokenEndpoint,
      iat: Math.floor(Date.now() / 1_000),
      ...claims,
    })}`;
    const signature = await crypto.subtle.sign(
      signParams,
      pair.privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${base64Url(new Uint8Array(signature))}`;
  };
  return {
    prove,
    jkt: await jwkThumbprint(publicKey(alg, jwk, DPOP_ALGORITHMS)!),
  };
}

function accounts() {
  const db = openAccountsDb();
  const env = {
    APP_ORIGIN: origin,
    ACCOUNTS: fakeD1(db),
  } as unknown as Env;
  return {
    db,
    env,
  };
}

async function authorizationCode(db: DatabaseSync, code = "code", client = clientId) {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO users
       (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
     VALUES ('u1', 'alice', 'Alice', 'u1', ?, ?, 1)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO oauth_authorizations
       (code_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope, state,
        expires_at)
     VALUES (?, ?, 'u1', ?, ?, ?, 'library:read offline_access', 'opaque', ?)`,
  ).run(
    await sha256(code),
    `request-${code}`,
    client,
    redirectUri,
    await sha256(verifier),
    now + 60_000,
  );
  return code;
}

function token(env: Env, form: Record<string, string>, proof?: string) {
  return oauth.request(
    tokenEndpoint,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...(proof ? { dpop: proof } : {}),
      },
      body: new URLSearchParams({
        client_id: clientId,
        ...form,
      }),
    },
    env,
  );
}

const exchange = (env: Env, code: string, proof?: string) =>
  token(
    env,
    {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
    proof,
  );

const renew = (env: Env, refreshToken: string, proof?: string) =>
  token(
    env,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    },
    proof,
  );

async function refreshTokenOf(response: Response): Promise<string> {
  expect(response.status).toBe(200);
  const body = await response.json<{ refresh_token: string }>();
  expect(body).toHaveProperty("refresh_token");
  return body.refresh_token;
}

/** Invokes `meanwhile` after refresh-token lookup and before writing the rotated token. */
const interrupted = (env: Env, meanwhile: () => Promise<unknown> | void): Env => ({
  ...env,
  ACCOUNTS: {
    prepare: (sql: string) => env.ACCOUNTS.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      await meanwhile();
      return env.ACCOUNTS.batch(statements);
    },
  } as unknown as D1Database,
});

describe("renewing a grant", () => {
  const live = (db: DatabaseSync) =>
    db
      .prepare(
        `SELECT token_hash FROM oauth_refresh_tokens
         UNION ALL SELECT token_hash FROM oauth_access_tokens`,
      )
      .all();

  it("does not resurrect a grant that was revoked concurrently", async () => {
    const { db, env } = accounts();
    try {
      const first = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      const grantId = db.prepare("SELECT id FROM oauth_grants").get()!.id as string;
      const response = await renew(
        interrupted(env, () => endGrant(env, grantId)),
        first,
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      expect(live(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("preserves a refresh token when renewal fails due to a database error", async () => {
    const { db, env } = accounts();
    let failed = false;
    const error = vi.spyOn(console, "error").mockReturnValue();
    try {
      const first = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      const response = await renew(
        interrupted(env, () => {
          if (!failed) {
            failed = true;
            throw new Error("D1_ERROR: overloaded");
          }
        }),
        first,
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: "temporarily_unavailable" });
      await refreshTokenOf(await renew(env, first));
    } finally {
      error.mockRestore();
      db.close();
    }
  });

  it("revokes the grant when a refresh token is used concurrently", async () => {
    const { db, env } = accounts();
    try {
      const first = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      let raced = false;
      const response = await renew(
        interrupted(env, async () => {
          if (!raced) {
            raced = true;
            await refreshTokenOf(await renew(env, first));
          }
        }),
        first,
      );
      expect(response.status).toBe(400);
      expect(live(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("updating grant scopes", () => {
  /** Returns sorted active scopes for an access token response. */
  const scopesOf = async (env: Env, response: Response) => {
    const { access_token: accessToken } = await response.clone().json<{ access_token: string }>();
    const request = new Request(origin, { headers: { authorization: `Bearer ${accessToken}` } });
    return [...((await tokenPrincipal(request, env))?.scopes ?? [])].toSorted();
  };
  const cli = { client_id: "streamist-cli" };

  it("applies scope changes to active access tokens and subsequently renewed tokens", async () => {
    const { db, env } = accounts();
    try {
      const signedIn = await token(env, {
        ...cli,
        grant_type: "authorization_code",
        code: await authorizationCode(db, "code", cli.client_id),
        code_verifier: verifier,
        redirect_uri: redirectUri,
      });
      const first = await refreshTokenOf(signedIn.clone());
      expect(await scopesOf(env, signedIn)).toEqual(["library:read"]);
      const grantId = db.prepare("SELECT id FROM oauth_grants").get()!.id as string;
      const grant = { grantId, clientId: cli.client_id, userId: "u1", owner: false };

      // Can add scopes beyond the original request (with implied scopes), bounded by account eligibility.
      const widened = "history:read library:read library:write offline_access";
      expect(
        await changeGrantScope(env, grant, [
          "library:write",
          "history:read",
          "members:read",
          "passkeys:write",
        ]),
      ).toBe(widened);
      const held = ["history:read", "library:read", "library:write"];
      expect(await scopesOf(env, signedIn)).toEqual(held);
      const renewed = await token(env, {
        ...cli,
        grant_type: "refresh_token",
        refresh_token: first,
      });
      expect(await renewed.clone().json()).toMatchObject({ scope: widened });
      expect(await scopesOf(env, renewed)).toEqual(held);

      // Client-required scopes remain; previously issued access tokens also lose removed optional scopes.
      const least = "library:read offline_access";
      expect(await changeGrantScope(env, grant, [])).toBe(least);
      expect(await scopesOf(env, signedIn)).toEqual(["library:read"]);
      expect(await scopesOf(env, renewed)).toEqual(["library:read"]);

      expect(await changeGrantScope(env, { ...grant, userId: "u2" }, ["playback"])).toBeNull();
      expect(await scopesOf(env, signedIn)).toEqual(["library:read"]);
      expect(await scopesOf(env, renewed)).toEqual(["library:read"]);
      await endGrant(env, grantId);
      expect(await scopesOf(env, renewed)).toEqual([]);
      expect(await changeGrantScope(env, grant, ["playback"])).toBeNull();
    } finally {
      db.close();
    }
  });

  it("lists optional scopes eligible for the account, and none for apps that require all scopes", () => {
    expect(optionalScopes("streamist-windows", true, origin)).toEqual([]);
    expect(optionalScopes("unknown", true, origin)).toEqual([]);
    for (const id of ["streamist-cli", "https://agent.example/client.json"]) {
      const offered = optionalScopes(id, true, origin);
      expect(offered).toContain("members:write");
      expect(offered).not.toContain("library:read");
      expect(optionalScopes(id, false, origin)).not.toContain("members:write");
    }
  });

  it("adds newly required app scopes on token renewal", async () => {
    const { db, env } = accounts();
    try {
      // Signed in when the app required only `library:read`.
      const first = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      db.exec("UPDATE users SET is_owner = 0");
      const response = await renew(env, first);
      const { scope } = await response.clone().json<{ scope: string }>();
      expect(scope.split(" ")).toContain("history:read");
      expect(scope).not.toContain("members:");
      const again = await renew(env, await refreshTokenOf(response));
      expect(await again.json()).toMatchObject({ scope });
    } finally {
      db.close();
    }
  });
});

it("evicts the least recently used grant past the per-account limit without affecting other accounts", async () => {
  const { db, env } = accounts();
  try {
    await refreshTokenOf(await exchange(env, await authorizationCode(db)));
    db.exec(`
 INSERT INTO users(id, username, display_name, durable_object_name, created_at, updated_at)
   VALUES ('u2', 'bob', 'Bob', 'u2', 1, 1);
 INSERT INTO oauth_grants(id, user_id, client_id, scope, created_at) VALUES ('bob', 'u2', 'c', 's', 1);
 INSERT INTO oauth_refresh_tokens(token_hash, grant_id, created_at, expires_at) VALUES ('bob', 'bob', 1, 9);
 `);
    for (let used = 1; used <= LIMITS.signedInDevices; used += 1) {
      const id = `g${String(used)}`;
      db.prepare(
        "INSERT INTO oauth_grants(id, user_id, client_id, scope, created_at) VALUES (?, 'u1', 'c', 's', 1)",
      ).run(id);
      db.prepare(
        "INSERT INTO oauth_refresh_tokens(token_hash, grant_id, created_at, expires_at) VALUES (?, ?, ?, 9)",
      ).run(id, id, used);
    }
    await refreshTokenOf(await exchange(env, await authorizationCode(db, "another")));
    const left = db.prepare("SELECT id, user_id FROM oauth_grants").all();
    expect(left).toHaveLength(LIMITS.signedInDevices + 1);
    expect(left.map(({ id }) => id)).toEqual(expect.arrayContaining(["bob", "g3"]));
    expect(left.map(({ id }) => id)).not.toContain("g2");
  } finally {
    db.close();
  }
});

describe("DPoP-bound grants", () => {
  it("advertises the algorithms it accepts", () => {
    expect(oauthAuthorizationServerMetadata(origin)).toMatchObject({
      dpop_signing_alg_values_supported: [
        "ML-DSA-87",
        "ML-DSA-65",
        "ML-DSA-44",
        "ES512",
        "ES384",
        "ES256",
        "RS256",
      ],
    });
  });

  it.each<Exclude<KeyAlgorithm, "RS256">>([
    "ML-DSA-87",
    "ML-DSA-65",
    "ML-DSA-44",
    "ES512",
    "ES384",
    "ES256",
  ])("renews a %s-bound grant only with a proof from its key", async (alg) => {
    const { db, env } = accounts();
    try {
      const key = await deviceKey(alg);
      const firstProof = await key.prove();
      const first = await refreshTokenOf(
        await exchange(env, await authorizationCode(db), firstProof),
      );
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({
        dpop_jkt: key.jkt,
      });

      // Missing or wrong DPoP key is rejected without revoking the legitimate device's token.
      const missing = await renew(env, first);
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({ error: "invalid_grant" });
      const stranger = await deviceKey(alg);
      expect((await renew(env, first, await stranger.prove())).status).toBe(400);
      // Switching to another algorithm's key is also refused.
      const otherAlg = await deviceKey(alg === "ES256" ? "ES384" : "ES256");
      expect((await renew(env, first, await otherAlg.prove())).status).toBe(400);

      const second = await refreshTokenOf(await renew(env, first, await key.prove()));
      await refreshTokenOf(await renew(env, second, await key.prove()));
    } finally {
      db.close();
    }
  });

  describe("when the answer to a renewal never arrived", () => {
    /** Signs a device in and renews its token once, as if the device never saw the answer. */
    async function lostRenewal() {
      const { db, env } = accounts();
      const key = await deviceKey();
      const first = await refreshTokenOf(
        await exchange(env, await authorizationCode(db), await key.prove()),
      );
      const lost = await refreshTokenOf(await renew(env, first, await key.prove()));
      const grants = () => db.prepare("SELECT id FROM oauth_grants").all();
      return { db, env, key, first, lost, grants };
    }

    it("accepts the previous token again, however often the answer is lost", async () => {
      const { db, env, key, first } = await lostRenewal();
      try {
        await refreshTokenOf(await renew(env, first, await key.prove()));
        const received = await refreshTokenOf(await renew(env, first, await key.prove()));
        const next = await refreshTokenOf(await renew(env, received, await key.prove()));
        await refreshTokenOf(await renew(env, next, await key.prove()));
      } finally {
        db.close();
      }
    });

    it("accepts the replacement when the server handled the two attempts in reverse", async () => {
      const { db, env, key, first, lost } = await lostRenewal();
      try {
        await refreshTokenOf(await renew(env, first, await key.prove()));
        await refreshTokenOf(await renew(env, lost, await key.prove()));
      } finally {
        db.close();
      }
    });

    it("revokes the grant once the replacement was used", async () => {
      const { db, env, key, first, lost, grants } = await lostRenewal();
      try {
        await refreshTokenOf(await renew(env, lost, await key.prove()));
        const reused = await renew(env, first, await key.prove());
        expect(reused.status).toBe(400);
        expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
        expect(grants()).toEqual([]);
      } finally {
        db.close();
      }
    });

    it.each(["no key", "another key"])("revokes the grant when sent with %s", async (sender) => {
      const { db, env, first, grants } = await lostRenewal();
      try {
        const proof = sender === "no key" ? undefined : await (await deviceKey()).prove();
        expect((await renew(env, first, proof)).status).toBe(400);
        expect(grants()).toEqual([]);
      } finally {
        db.close();
      }
    });

    it("revokes an unbound grant", async () => {
      const { db, env } = accounts();
      try {
        const first = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
        await refreshTokenOf(await renew(env, first));
        expect((await renew(env, first)).status).toBe(400);
        expect(db.prepare("SELECT id FROM oauth_grants").all()).toEqual([]);
      } finally {
        db.close();
      }
    });
  });

  it("asks a device to try again while its previous attempt is being handled", async () => {
    const { db, env } = accounts();
    try {
      const key = await deviceKey();
      const first = await refreshTokenOf(
        await exchange(env, await authorizationCode(db), await key.prove()),
      );
      let raced = false;
      const response = await renew(
        interrupted(env, async () => {
          if (!raced) {
            raced = true;
            await refreshTokenOf(await renew(env, first, await key.prove()));
          }
        }),
        first,
        await key.prove(),
      );
      expect(response.status).toBe(503);
      await refreshTokenOf(await renew(env, first, await key.prove()));
    } finally {
      db.close();
    }
  });

  it("rejects DPoP proofs with mismatched request claims, stale iat, or private key material", async () => {
    const { db, env } = accounts();
    try {
      const key = await deviceKey("ES256");
      const mldsa = await deviceKey("ML-DSA-65");
      const code = await authorizationCode(db);
      for (const claims of [
        { htm: "GET" },
        { htu: `${origin}/revoke` },
        { iat: Math.floor(Date.now() / 1_000) - 600 },
        { jti: "" },
      ]) {
        const response = await exchange(env, code, await key.prove(claims));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_dpop_proof" });
      }
      expect((await exchange(env, code, await key.prove({}, true))).status).toBe(400);
      expect((await exchange(env, code, await mldsa.prove({}, true))).status).toBe(400);
      expect((await exchange(env, code, "not-a-proof")).status).toBe(400);
      // The code is still unused: a refused proof consumes nothing.
      await refreshTokenOf(await exchange(env, code, await key.prove()));
    } finally {
      db.close();
    }
  });

  it("keeps grants without proofs as bearer grants", async () => {
    const { db, env } = accounts();
    try {
      const unbound = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      const plain = await refreshTokenOf(await renew(env, unbound));
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({ dpop_jkt: null });

      const key = await deviceKey("ES256");
      const stillUnbound = await refreshTokenOf(await renew(env, plain, await key.prove()));
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({ dpop_jkt: null });
      expect((await renew(env, stillUnbound)).status).toBe(200);
    } finally {
      db.close();
    }
  });
});
