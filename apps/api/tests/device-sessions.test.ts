import type { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { auth } from "../src/auth/auth.ts";
import { DEVICE_TOKEN_SECONDS, registrationHeader } from "../src/auth/device-session.ts";
import { requestPrincipal } from "../src/auth/principal.ts";
import type { Env } from "../src/env.ts";
import { base64Url, sha256 } from "../src/utils.ts";
import { fakeD1, openAccountsDb } from "./d1-fixtures.ts";

const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** A browser's device key, signing proofs as DBSC does. */
async function browserKey(alg: "ES256" | "ES384" | "ML-DSA-65" = "ES256") {
  const genParams = {
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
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
    "ML-DSA-65": {
      name: "ML-DSA-65" as const,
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
  return async (challenge: string, withKey: boolean) => {
    const header = withKey ? { typ: "dbsc+jwt", alg, jwk } : { typ: "dbsc+jwt", alg };
    const input = `${encode(header)}.${encode({ jti: challenge })}`;
    const signature = await crypto.subtle.sign(
      signParams,
      pair.privateKey,
      new TextEncoder().encode(input),
    );
    return `${input}.${base64Url(new Uint8Array(signature))}`;
  };
}

function accounts() {
  const db = openAccountsDb();
  const env = {
    APP_ORIGIN: "https://music.example",
    STAGE: "production",
    ACCOUNTS: fakeD1(db),
  } as unknown as Env;
  return { db, env };
}

const longToken = "long-lived-session-token";

async function signIn(db: DatabaseSync, challenge = "registration-challenge") {
  const now = Date.now();
  db.prepare(
    `INSERT INTO users (id, username, display_name, durable_object_name, created_at, updated_at, is_owner)
     VALUES ('u1', 'alice', 'Alice', 'u1', ?, ?, 1)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at,
       device_challenge, device_challenge_expires_at)
     VALUES ('s1', ?, 'u1', ?, ?, ?, ?, ?)`,
  ).run(await sha256(longToken), now + 30 * 86_400_000, now, now, challenge, now + 300_000);
}

const cookieToken = (response: Response) =>
  /streamist_session=([^;]*)/u.exec(response.headers.get("set-cookie") ?? "")?.[1];

const challengeOf = (response: Response) =>
  /^"([^"]+)";id="s1"$/u.exec(response.headers.get("secure-session-challenge") ?? "")?.[1];

const principalFor = (env: Env, token: string) =>
  requestPrincipal(
    new Request("https://music.example/api/me", {
      headers: { cookie: `streamist_session=${token}` },
    }),
    env,
  );

function register(env: Env, proof: string, token = longToken) {
  return auth.request(
    "/device-session",
    {
      method: "POST",
      headers: { cookie: `streamist_session=${token}`, "secure-session-response": proof },
    },
    env,
  );
}

function refresh(env: Env, proof?: string) {
  return auth.request(
    "/device-session/refresh",
    {
      method: "POST",
      headers: {
        "sec-secure-session-id": "s1",
        ...(proof ? { "secure-session-response": proof } : {}),
      },
    },
    env,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("device-bound sessions", () => {
  it("exchanges the long-lived session cookie for a short-lived key-bound cookie", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      const response = await register(env, await prove("registration-challenge", true));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        session_identifier: "s1",
        refresh_url: "/api/auth/device-session/refresh",
        scope: { include_site: false },
        credentials: [
          {
            type: "cookie",
            name: "streamist_session",
            attributes: "Path=/; HttpOnly; SameSite=Strict; Secure",
          },
        ],
      });
      expect(response.headers.get("set-cookie")).toContain(`Max-Age=${DEVICE_TOKEN_SECONDS}`);
      expect(challengeOf(response)).toBeTruthy();

      const bound = cookieToken(response)!;
      expect(await principalFor(env, bound)).toMatchObject({
        user: { id: "u1" },
        credential: "session:s1",
      });
    } finally {
      db.close();
    }
  });

  it("rejects binding with a wrong challenge or missing long-lived cookie", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      expect((await register(env, await prove("other", true))).status).toBe(400);
      expect(
        (await register(env, await prove("registration-challenge", true), "unknown")).status,
      ).toBe(400);
      expect(await principalFor(env, longToken)).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("renews the bound cookie once per valid proof of the open challenge", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      const registered = await register(env, await prove("registration-challenge", true));
      const challenge = challengeOf(registered)!;

      // Without a proof, return the existing open challenge rather than rotating it.
      const asked = await refresh(env);
      expect(asked.status).toBe(403);
      expect(challengeOf(asked)).toBe(challenge);

      // Another key cannot renew it.
      const stranger = await browserKey();
      expect((await refresh(env, await stranger(challenge, false))).status).toBe(403);

      const proof = await prove(challenge, false);
      const renewed = await refresh(env, proof);
      expect(renewed.status).toBe(200);
      const second = cookieToken(renewed)!;
      expect(await principalFor(env, second)).not.toBeNull();

      // The same proof does not renew it twice.
      const replayed = await refresh(env, proof);
      expect(replayed.status).toBe(403);
      expect(challengeOf(replayed)).toBe(challengeOf(renewed));
    } finally {
      db.close();
    }
  });

  it("accepts a replaced cookie for a minute", async () => {
    const { db, env } = accounts();
    try {
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      await signIn(db);
      const prove = await browserKey();
      const registered = await register(env, await prove("registration-challenge", true));
      const first = cookieToken(registered)!;
      vi.advanceTimersByTime(59_000);
      expect(await principalFor(env, longToken)).toMatchObject({ credential: "session:s1" });
      vi.advanceTimersByTime(1_000);
      expect(await principalFor(env, longToken)).toBeNull();

      const renewed = await refresh(env, await prove(challengeOf(registered)!, false));
      vi.advanceTimersByTime(59_000);
      expect(await principalFor(env, first)).toMatchObject({ credential: "session:s1" });
      vi.advanceTimersByTime(1_000);
      expect(await principalFor(env, first)).toBeNull();
      expect(await principalFor(env, cookieToken(renewed)!)).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("does not extend a replaced cookie past its own expiry", async () => {
    const { db, env } = accounts();
    try {
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      await signIn(db);
      const prove = await browserKey();
      const registered = await register(env, await prove("registration-challenge", true));
      const first = cookieToken(registered)!;
      // The server accepts a bound cookie for a minute past its Max-Age.
      vi.advanceTimersByTime((DEVICE_TOKEN_SECONDS + 50) * 1_000);
      await refresh(env, await prove(challengeOf(registered)!, false));
      expect(await principalFor(env, first)).not.toBeNull();
      vi.advanceTimersByTime(10_000);
      expect(await principalFor(env, first)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("signs out both cookies, whichever one the request carries", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      const bound = cookieToken(await register(env, await prove("registration-challenge", true)))!;
      const response = await auth.request(
        "/logout",
        { method: "POST", headers: { cookie: `streamist_session=${longToken}` } },
        env,
      );
      expect(response.status).toBe(204);
      expect(await principalFor(env, longToken)).toBeNull();
      expect(await principalFor(env, bound)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("rejects an expired bound session cookie", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      const bound = cookieToken(await register(env, await prove("registration-challenge", true)))!;
      vi.useFakeTimers({ now: Date.now() + (DEVICE_TOKEN_SECONDS + 120) * 1_000 });
      expect(await principalFor(env, bound)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("advertises ES384, ES256, and RS256 and rejects ML-DSA-65 for DBSC", async () => {
    expect(registrationHeader("c1")).toBe(
      '(ES384 ES256 RS256);path="/api/auth/device-session";challenge="c1"',
    );
    const { db, env } = accounts();
    try {
      await signIn(db);
      const mldsa = await browserKey("ML-DSA-65");
      expect((await register(env, await mldsa("registration-challenge", true))).status).toBe(400);
      expect(await principalFor(env, longToken)).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("binds and renews a session with ES384", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey("ES384");
      const registered = await register(env, await prove("registration-challenge", true));
      expect(registered.status).toBe(200);
      const renewed = await refresh(env, await prove(challengeOf(registered)!, false));
      expect(renewed.status).toBe(200);
      expect(await principalFor(env, cookieToken(renewed)!)).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("ends the browser's session once the session is gone", async () => {
    const { db, env } = accounts();
    try {
      await signIn(db);
      const prove = await browserKey();
      const registered = await register(env, await prove("registration-challenge", true));
      db.exec("DELETE FROM sessions");
      const response = await refresh(env, await prove(challengeOf(registered)!, false));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ continue: false });
    } finally {
      db.close();
    }
  });
});
