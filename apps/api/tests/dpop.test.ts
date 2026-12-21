import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { jwkThumbprint, publicKey } from "../src/auth/key-proof.ts";
import { oauth, oauthAuthorizationServerMetadata } from "../src/auth/oauth.ts";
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
async function deviceKey() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prove = async (claims: Record<string, unknown> = {}, withPrivateKey = false) => {
    const header = {
      typ: "dpop+jwt",
      alg: "ES256",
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
      {
        name: "ECDSA",
        hash: "SHA-256",
      },
      pair.privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${base64Url(new Uint8Array(signature))}`;
  };
  return {
    prove,
    jkt: await jwkThumbprint(publicKey("ES256", jwk)!),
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

async function authorizationCode(db: DatabaseSync, code = "code") {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO users
       (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
     VALUES ('u1', 'alice', 'Alice', 'u1', ?, ?, 1)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO oauth_authorization_codes
       (token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
        expires_at, created_at)
     VALUES (?, ?, 'u1', ?, ?, ?, 'library:read offline_access', ?, ?)`,
  ).run(
    await sha256(code),
    `request-${code}`,
    clientId,
    redirectUri,
    await sha256(verifier),
    now + 60_000,
    now,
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
  const body = await response.json<{ refresh_token: string }>();
  expect(body).toHaveProperty("refresh_token");
  return body.refresh_token;
}

describe("DPoP-bound grants", () => {
  it("advertises the algorithms it accepts", () => {
    expect(oauthAuthorizationServerMetadata(origin)).toMatchObject({
      dpop_signing_alg_values_supported: ["ES256", "RS256"],
    });
  });

  it("renews a bound grant only with a proof from its key", async () => {
    const { db, env } = accounts();
    try {
      const key = await deviceKey();
      const first = await refreshTokenOf(
        await exchange(env, await authorizationCode(db), await key.prove()),
      );
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({
        dpop_jkt: key.jkt,
      });

      // Without the key the token is refused, and left usable for the device that holds it.
      const missing = await renew(env, first);
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({ error: "invalid_grant" });
      const stranger = await deviceKey();
      expect((await renew(env, first, await stranger.prove())).status).toBe(400);

      const second = await refreshTokenOf(await renew(env, first, await key.prove()));
      await refreshTokenOf(await renew(env, second, await key.prove()));
    } finally {
      db.close();
    }
  });

  it("refuses a proof for another request, an old one, or one carrying the private key", async () => {
    const { db, env } = accounts();
    try {
      const key = await deviceKey();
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
      expect((await exchange(env, code, "not-a-proof")).status).toBe(400);
      // The code is still unused: a refused proof consumes nothing.
      await refreshTokenOf(await exchange(env, code, await key.prove()));
    } finally {
      db.close();
    }
  });

  it("keeps grants without proofs as bearer grants, and binds one on its first proof", async () => {
    const { db, env } = accounts();
    try {
      const unbound = await refreshTokenOf(await exchange(env, await authorizationCode(db)));
      const plain = await refreshTokenOf(await renew(env, unbound));
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({ dpop_jkt: null });

      const key = await deviceKey();
      const bound = await refreshTokenOf(await renew(env, plain, await key.prove()));
      expect(db.prepare("SELECT dpop_jkt FROM oauth_grants").get()).toEqual({
        dpop_jkt: key.jkt,
      });
      expect((await renew(env, bound)).status).toBe(400);
    } finally {
      db.close();
    }
  });
});
