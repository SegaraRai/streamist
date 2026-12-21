import { Hono, type Context } from "hono";

import bindSession from "../accounts-db/auth/bind-session.sql";
import findBoundSession from "../accounts-db/auth/find-bound-session.sql";
import findUnboundSession from "../accounts-db/auth/find-unbound-session.sql";
import openDeviceChallenge from "../accounts-db/auth/open-device-challenge.sql";
import renewBoundSession from "../accounts-db/auth/renew-bound-session.sql";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import { readCookie, type AppEnv } from "./principal.ts";

/**
 * Device Bound Session Credentials (https://w3c.github.io/webappsec-dbsc/). A browser that holds
 * a key it cannot export binds its session to it: the session's cookie then lasts minutes, and the
 * browser renews it by signing a challenge. A copied cookie stops working when it expires; the
 * session itself still lasts as long as one that is not bound. Browsers without DBSC never ask,
 * and keep the long-lived cookie.
 */

export const SESSION_COOKIE = "streamist_session";

/** How long a bound session's cookie lasts in the browser. */
export const DEVICE_TOKEN_SECONDS = 10 * 60;

/** The server accepts a bound cookie a little past the browser's expiry, for clock skew. */
const DEVICE_TOKEN_GRACE_MILLIS = 60 * 1_000;

/** Challenges come with each cookie, so the next renewal needs one request. */
const RENEWAL_CHALLENGE_MILLIS = 60 * 60 * 1_000;

const REGISTRATION_PATH = "/api/auth/device-session";
const REFRESH_PATH = "/api/auth/device-session/refresh";

type DeviceAlgorithm = "ES256" | "RS256";

/** A bound session's public key, as stored. */
export interface DeviceKey {
  alg: DeviceAlgorithm;
  jwk: JsonWebKey;
}

export interface DeviceProof {
  header: { typ?: unknown; alg?: unknown; jwk?: unknown };
  payload: { jti?: unknown };
  signingInput: Uint8Array;
  signature: Uint8Array;
}

type DeviceContext = Context<AppEnv>;

export function sessionCookieAttributes(secure: boolean): string {
  return ["Path=/", "HttpOnly", "SameSite=Strict", secure ? "Secure" : ""]
    .filter(Boolean)
    .join("; ");
}

export function sessionCookie(token: string, secure: boolean, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; ${sessionCookieAttributes(secure)}; Max-Age=${maxAgeSeconds}`;
}

/** The header that asks a browser to bind the session it was just given. */
export function registrationHeader(challenge: string): string {
  return `(ES256 RS256);path="${REGISTRATION_PATH}";challenge="${challenge}"`;
}

function challengeHeader(challenge: string, sessionId: string): string {
  return `"${challenge}";id="${sessionId}"`;
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) {
    return null;
  }
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function decodeJson(value: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(value);
  if (!bytes) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Splits a `dbsc+jwt` proof; null when it is not a well-formed one. */
export function parseProof(jwt: string | undefined): DeviceProof | null {
  const parts = jwt?.split(".");
  if (parts?.length !== 3) {
    return null;
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJson(headerPart);
  const payload = decodeJson(payloadPart);
  const signature = decodeBase64Url(signaturePart);
  if (!header || !payload || !signature || header.typ !== "dbsc+jwt") {
    return null;
  }
  return {
    header,
    payload,
    signingInput: new TextEncoder().encode(`${headerPart}.${payloadPart}`),
    signature,
  };
}

function byteLength(value: unknown): number {
  return typeof value === "string" ? (decodeBase64Url(value)?.length ?? 0) : 0;
}

/** The public members of a key the browser offers, or null when Streamist does not accept it. */
export function deviceKey(alg: unknown, jwk: unknown): DeviceKey | null {
  if (!jwk || typeof jwk !== "object") {
    return null;
  }
  const key = jwk as Record<string, unknown>;
  if (
    alg === "ES256" &&
    key.kty === "EC" &&
    key.crv === "P-256" &&
    byteLength(key.x) === 32 &&
    byteLength(key.y) === 32
  ) {
    return { alg, jwk: { kty: "EC", crv: "P-256", x: key.x as string, y: key.y as string } };
  }
  if (alg === "RS256" && key.kty === "RSA" && byteLength(key.n) >= 256 && byteLength(key.e) > 0) {
    return { alg, jwk: { kty: "RSA", n: key.n as string, e: key.e as string } };
  }
  return null;
}

function storedDeviceKey(value: string | null): DeviceKey | null {
  if (!value) {
    return null;
  }
  try {
    const stored = JSON.parse(value) as { alg?: unknown; jwk?: unknown };
    return deviceKey(stored.alg, stored.jwk);
  } catch {
    return null;
  }
}

/** Whether the proof is signed by the key with the key's algorithm. */
export async function verifyProof(proof: DeviceProof, key: DeviceKey): Promise<boolean> {
  if (proof.header.alg !== key.alg) {
    return false;
  }
  const algorithm =
    key.alg === "ES256"
      ? {
          import: { name: "ECDSA", namedCurve: "P-256" },
          verify: { name: "ECDSA", hash: "SHA-256" },
        }
      : {
          import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          verify: { name: "RSASSA-PKCS1-v1_5" },
        };
  try {
    const publicKey = await crypto.subtle.importKey("jwk", key.jwk, algorithm.import, false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      algorithm.verify,
      publicKey,
      proof.signature as Uint8Array<ArrayBuffer>,
      proof.signingInput as Uint8Array<ArrayBuffer>,
    );
  } catch {
    return false;
  }
}

function secureCookies(context: DeviceContext): boolean {
  return context.env.STAGE !== "local";
}

/** Gives the browser its next cookie and challenge, and tells it how the session is renewed. */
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
    challenge: randomToken(),
    challengeExpiresAt: now + RENEWAL_CHALLENGE_MILLIS,
  };
}

export const deviceSession = new Hono<AppEnv>();

// The browser binds right after signing in, with the session's long-lived cookie and the
// challenge that came with it.
deviceSession.post("/", limitByAddress("RATE_LIMIT_AUTH", "auth"), async (context) => {
  const token = readCookie(context.req.raw, SESSION_COOKIE);
  const proof = parseProof(context.req.header("secure-session-response"));
  const key = proof && deviceKey(proof.header.alg, proof.header.jwk);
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
    !(await verifyProof(proof, key))
  ) {
    return jsonError("The device key proof is invalid or expired", 400);
  }
  const next = nextToken(now);
  const bound = await bindSession.run(context.env.ACCOUNTS, {
    newTokenHash: await sha256(next.token),
    tokenExpiresAt: next.tokenExpiresAt,
    deviceKey: JSON.stringify(key),
    challenge: next.challenge,
    challengeExpiresAt: next.challengeExpiresAt,
    now,
    tokenHash,
    usedChallenge: session.device_challenge,
  });
  // A session from before sessions had IDs cannot be renewed by one, so it stays unbound.
  if (!bound?.id) {
    return jsonError("The session changed while binding", 409);
  }
  return boundResponse(context, bound.id, next.token, next.challenge);
});

/** Refuses a renewal and names the challenge to sign; an open challenge is kept, not replaced. */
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
    const key = storedDeviceKey(session?.device_key ?? null);
    if (!session || !key) {
      // Signed out, expired or ended elsewhere: the browser forgets the session and its key.
      return context.json({ continue: false });
    }
    const open =
      session.device_challenge && (session.device_challenge_expires_at ?? 0) > now
        ? session.device_challenge
        : null;
    const proof = parseProof(context.req.header("secure-session-response"));
    if (!open || !proof || proof.payload.jti !== open || !(await verifyProof(proof, key))) {
      return challengeResponse(context, sessionId, open, now);
    }
    const next = nextToken(now);
    const renewed = await renewBoundSession.run(context.env.ACCOUNTS, {
      newTokenHash: await sha256(next.token),
      tokenExpiresAt: next.tokenExpiresAt,
      challenge: next.challenge,
      challengeExpiresAt: next.challengeExpiresAt,
      now,
      id: sessionId,
      usedChallenge: open,
    });
    if (!renewed) {
      // Another renewal used the challenge first; name the one it left open.
      const current = await findBoundSession.run(context.env.ACCOUNTS, { id: sessionId, now });
      return current
        ? challengeResponse(context, sessionId, current.device_challenge, now)
        : context.json({ continue: false });
    }
    return boundResponse(context, sessionId, next.token, next.challenge);
  },
);
