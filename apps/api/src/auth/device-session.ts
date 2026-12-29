import { Hono, type Context } from "hono";

import bindSession from "../accounts-db/auth/bind-session.sql";
import findBoundSession from "../accounts-db/auth/find-bound-session.sql";
import findUnboundSession from "../accounts-db/auth/find-unbound-session.sql";
import openDeviceChallenge from "../accounts-db/auth/open-device-challenge.sql";
import renewBoundSession from "../accounts-db/auth/renew-bound-session.sql";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import {
  checkProof,
  logProofRejection,
  parseProof,
  publicKey,
  storedPublicKey,
  type KeyProof,
  type PublicKey,
} from "./key-proof.ts";
import { readCookie, type AppEnv } from "./principal.ts";

/**
 * Device Bound Session Credentials (https://w3c.github.io/webappsec-dbsc/). A browser with a
 * non-exportable device key binds its session to that key: the session cookie becomes short-lived
 * and is renewed by signing server challenges. A stolen cookie stops working once expired, while
 * the underlying session keeps its full lifetime. Browsers without DBSC keep the long-lived cookie.
 */

export const SESSION_COOKIE = "streamist_session";

/** Browser Max-Age in seconds for a device-bound session cookie. */
export const DEVICE_TOKEN_SECONDS = 10 * 60;

export const DBSC_ALGORITHMS = ["ES384", "ES256", "RS256"] as const;

/** Server-side grace window past cookie expiry to tolerate clock skew. */
const DEVICE_TOKEN_GRACE_MILLIS = 60 * 1_000;

/**
 * Grace period during which a rotated cookie remains valid. Browsers renew cookies before expiry
 * without blocking concurrent requests, so in-flight requests may still send the previous cookie.
 */
const PREVIOUS_TOKEN_MILLIS = 60 * 1_000;

/** Lifetime of a renewal challenge; issued alongside each cookie so renewal takes one request. */
const RENEWAL_CHALLENGE_MILLIS = 60 * 60 * 1_000;

const PROOF_TYPE = "dbsc+jwt";

const REGISTRATION_PATH = "/api/auth/device-session";

const REFRESH_PATH = "/api/auth/device-session/refresh";

type DeviceContext = Context<AppEnv>;

export function sessionCookieAttributes(secure: boolean): string {
  return ["Path=/", "HttpOnly", "SameSite=Strict", secure ? "Secure" : ""]
    .filter(Boolean)
    .join("; ");
}

export function sessionCookie(token: string, secure: boolean, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; ${sessionCookieAttributes(secure)}; Max-Age=${maxAgeSeconds}`;
}

/** Builds the `Secure-Session-Registration` header prompting the browser to bind the new session. */
export function registrationHeader(
  challenge: string,
  algorithms: readonly string[] = DBSC_ALGORITHMS,
): string {
  return `(${algorithms.join(" ")});path="${REGISTRATION_PATH}";challenge="${challenge}"`;
}

/** Verifies a DBSC proof signature and logs the rejection reason on failure. */
async function signedBy(proof: KeyProof, key: PublicKey): Promise<boolean> {
  const checked = await checkProof(proof, key);
  if (!checked.ok) {
    logProofRejection("dbsc", checked.reason, {
      alg: proof.header.alg,
      errorMessage: checked.errorMessage,
    });
  }
  return checked.ok;
}

function challengeHeader(challenge: string, sessionId: string): string {
  return `"${challenge}";id="${sessionId}"`;
}

function secureCookies(context: DeviceContext): boolean {
  return context.env.STAGE !== "local";
}

/** Issues the next bound cookie and challenge, and returns the DBSC session configuration. */
function boundResponse(
  context: DeviceContext,
  sessionId: string,
  token: string,
  challenge: string,
): Response {
  const secure = secureCookies(context);
  context.header("Set-Cookie", sessionCookie(token, secure, DEVICE_TOKEN_SECONDS));
  context.header("Secure-Session-Challenge", challengeHeader(challenge, sessionId));
  return context.json({
    session_identifier: sessionId,
    refresh_url: REFRESH_PATH,
    scope: { include_site: false },
    credentials: [
      { type: "cookie", name: SESSION_COOKIE, attributes: sessionCookieAttributes(secure) },
    ],
  });
}

function nextToken(now: number) {
  return {
    token: randomToken(),
    tokenExpiresAt: now + DEVICE_TOKEN_SECONDS * 1_000 + DEVICE_TOKEN_GRACE_MILLIS,
    previousTokenExpiresAt: now + PREVIOUS_TOKEN_MILLIS,
    challenge: randomToken(),
    challengeExpiresAt: now + RENEWAL_CHALLENGE_MILLIS,
  };
}

export const deviceSession = new Hono<AppEnv>();

// The browser binds immediately after sign-in using the long-lived cookie and initial challenge.
deviceSession.post("/", limitByAddress("RATE_LIMIT_AUTH", "auth"), async (context) => {
  const token = readCookie(context.req.raw, SESSION_COOKIE);
  const proof = parseProof(context.req.header("secure-session-response"), PROOF_TYPE);
  const key = proof && publicKey(proof.header.alg, proof.header.jwk, DBSC_ALGORITHMS);
  if (!token || !proof || !key) {
    return jsonError("A signed-in session and a device key are required", 400);
  }
  const now = Date.now();
  const tokenHash = await sha256(token);
  const session = await findUnboundSession.run(context.env.ACCOUNTS, { tokenHash, now });
  if (
    !session?.device_challenge ||
    (session.device_challenge_expires_at ?? 0) <= now ||
    proof.payload.jti !== session.device_challenge ||
    !(await signedBy(proof, key))
  ) {
    return jsonError("The device key proof is invalid or expired", 400);
  }
  const next = nextToken(now);
  const bound = await bindSession.run(context.env.ACCOUNTS, {
    newTokenHash: await sha256(next.token),
    tokenExpiresAt: next.tokenExpiresAt,
    previousTokenExpiresAt: next.previousTokenExpiresAt,
    deviceKey: JSON.stringify(key),
    challenge: next.challenge,
    challengeExpiresAt: next.challengeExpiresAt,
    now,
    tokenHash,
    usedChallenge: session.device_challenge,
  });
  if (!bound) {
    return jsonError("The session changed while binding", 409);
  }
  return boundResponse(context, bound.id, next.token, next.challenge);
});

/** Rejects a renewal and returns the challenge to sign, preserving any open challenge. */
async function challengeResponse(
  context: DeviceContext,
  sessionId: string,
  open: string | null,
  now: number,
): Promise<Response> {
  let challenge = open;
  if (!challenge) {
    challenge = randomToken();
    await openDeviceChallenge.run(context.env.ACCOUNTS, {
      id: sessionId,
      challenge,
      challengeExpiresAt: now + RENEWAL_CHALLENGE_MILLIS,
    });
  }
  const response = jsonError("Sign the challenge with the session's device key", 403);
  response.headers.set("Secure-Session-Challenge", challengeHeader(challenge, sessionId));
  return response;
}

// The browser renews a bound session's cookie when a request finds it expired.
deviceSession.post(
  "/refresh",
  limitByAddress("RATE_LIMIT_PUBLIC", "device-session"),
  async (context) => {
    const sessionId = context.req.header("sec-secure-session-id");
    if (!sessionId || sessionId.length > 64) {
      return jsonError("A device session is required", 400);
    }
    const now = Date.now();
    const session = await findBoundSession.run(context.env.ACCOUNTS, { id: sessionId, now });
    const key = storedPublicKey(session?.device_key ?? null, DBSC_ALGORITHMS);
    if (!session || !key) {
      // Signed out, expired, or revoked elsewhere: instruct the browser to terminate the bound session.
      return context.json({ continue: false });
    }
    const open =
      session.device_challenge && (session.device_challenge_expires_at ?? 0) > now
        ? session.device_challenge
        : null;
    const proof = parseProof(context.req.header("secure-session-response"), PROOF_TYPE);
    if (!open || !proof || proof.payload.jti !== open || !(await signedBy(proof, key))) {
      return challengeResponse(context, sessionId, open, now);
    }
    const next = nextToken(now);
    const renewed = await renewBoundSession.run(context.env.ACCOUNTS, {
      newTokenHash: await sha256(next.token),
      tokenExpiresAt: next.tokenExpiresAt,
      previousTokenExpiresAt: next.previousTokenExpiresAt,
      challenge: next.challenge,
      challengeExpiresAt: next.challengeExpiresAt,
      now,
      id: sessionId,
      usedChallenge: open,
    });
    if (!renewed) {
      // Another concurrent renewal consumed the challenge first; return the new open challenge.
      const current = await findBoundSession.run(context.env.ACCOUNTS, { id: sessionId, now });
      return current
        ? challengeResponse(context, sessionId, current.device_challenge, now)
        : context.json({ continue: false });
    }
    return boundResponse(context, sessionId, next.token, next.challenge);
  },
);
