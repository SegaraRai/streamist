import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono, type Context } from "hono";
import { ulid } from "ulid";

import type { Env, SessionUser } from "../env.ts";
import { jsonError, randomToken, sha256, uuidV7 } from "../utils.ts";
import { findInvitation, registerAccount } from "./accounts.ts";
import { applicationOrigins } from "./security.ts";

type Variables = {
  user: SessionUser;
};

type AuthContext = Context<{
  Bindings: Env;
  Variables: Variables;
}>;

export const auth = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const CHALLENGE_MILLIS = 5 * 60 * 1_000;
const INVITATION_MILLIS = 7 * 24 * 60 * 60 * 1_000;
const MAX_USERNAME_LENGTH = 64;
const SESSION_TOUCH_MILLIS = 15 * 60 * 1_000;

type PasskeyAuthenticationMode = "default" | "hybrid";

export function authenticationOptionsForMode(
  options: PublicKeyCredentialRequestOptionsJSON,
  mode: PasskeyAuthenticationMode,
): PublicKeyCredentialRequestOptionsJSON {
  if (mode !== "hybrid") {
    return options;
  }
  const allowCredentials = options.allowCredentials?.map((credential) => ({
    ...credential,
    transports: [
      "hybrid" as const,
      ...(credential.transports ?? []).filter((transport) => transport !== "hybrid"),
    ],
  }));
  return {
    ...options,
    hints: ["hybrid"],
    ...(allowCredentials ? { allowCredentials } : {}),
  };
}

function sessionCookie(token: string, secure: boolean): string {
  return [
    `streamist_session=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    secure ? "Secure" : "",
    `Max-Age=${SESSION_SECONDS}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function readCookie(request: Request, name: string): string | undefined {
  const cookie = request.headers.get("cookie");
  return cookie
    ?.split(";")
    .map((part) => part.trim().split("=", 2))
    .find(([key]) => key === name)?.[1];
}

export async function sessionUser(request: Request, env: Env): Promise<SessionUser | null> {
  const token = readCookie(request, "streamist_session");
  if (!token) {
    return null;
  }
  const tokenHash = await sha256(token);
  const now = Date.now();
  const row = await env.ACCOUNTS.prepare(
    `SELECT users.id, users.username, users.display_name, users.locale,
            users.created_at, users.updated_at, users.durable_object_name,
            sessions.last_seen_at
       FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
  )
    .bind(tokenHash, now)
    .first<{
      id: string;
      username: string;
      display_name: string;
      locale: string;
      created_at: number;
      updated_at: number;
      durable_object_name: string;
      last_seen_at: number;
    }>();
  if (!row) {
    return null;
  }
  if (row.last_seen_at < now - SESSION_TOUCH_MILLIS) {
    await env.ACCOUNTS.prepare(
      `UPDATE sessions SET last_seen_at = ?
        WHERE token_hash = ? AND last_seen_at < ?`,
    )
      .bind(now, tokenHash, now - SESSION_TOUCH_MILLIS)
      .run();
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    locale: row.locale,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    durableObjectName: row.durable_object_name,
  };
}

function allowsReadToken(request: Request, mcp: boolean) {
  if (mcp) {
    return true;
  }
  if (request.method !== "GET") {
    return false;
  }
  const path = new URL(request.url).pathname;
  return (
    path === "/api/library/snapshot" ||
    /^\/api\/library\/tracks\/[^/]+\/(?:analysis|details)$/u.test(path) ||
    path === "/api/manage/library/artist-merge-preview" ||
    /^\/api\/library\/jobs(?:\/[a-f0-9-]{36})?$/iu.test(path)
  );
}

export async function bearerGrant(
  request: Request,
  env: Env,
  mcp = false,
): Promise<{ user: SessionUser; edit: boolean } | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization) {
    return null;
  }
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(authorization);
  if (!match?.[1]) {
    return null;
  }
  const now = Date.now();
  const row = await env.ACCOUNTS.prepare(
    `SELECT users.id, users.username, users.display_name, users.locale,
            users.created_at, users.updated_at, users.durable_object_name, oauth_access_tokens.scope, oauth_access_tokens.client_id
       FROM oauth_access_tokens
       JOIN users ON users.id = oauth_access_tokens.user_id
      WHERE oauth_access_tokens.token_hash = ?
        AND oauth_access_tokens.expires_at > ?
        AND (? = 0 OR oauth_access_tokens.client_id = 'streamist-mcp-http')
        AND oauth_access_tokens.revoked_at IS NULL`,
  )
    .bind(await sha256(match[1]), now, Number(mcp))
    .first<{
      scope: string;
      client_id: string;
      id: string;
      username: string;
      display_name: string;
      locale: string;
      created_at: number;
      updated_at: number;
      durable_object_name: string;
    }>();
  if (!row) {
    return null;
  }
  const edit = row.scope === "library offline_access";
  if (
    !edit &&
    (row.client_id !== "streamist-mcp-http" ||
      row.scope !== "library.read offline_access" ||
      !allowsReadToken(request, mcp))
  ) {
    return null;
  }
  return {
    edit,
    user: {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      locale: row.locale,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      durableObjectName: row.durable_object_name,
    },
  };
}

export async function authenticatedUser(request: Request, env: Env): Promise<SessionUser | null> {
  if (request.headers.has("authorization")) {
    return (await bearerGrant(request, env))?.user ?? null;
  }
  return sessionUser(request, env);
}

export async function requireSession(request: Request, env: Env): Promise<SessionUser | Response> {
  return (await authenticatedUser(request, env)) ?? jsonError("Authentication required", 401);
}

export async function currentSessionHash(request: Request): Promise<string | null> {
  const token = readCookie(request, "streamist_session");
  return token ? sha256(token) : null;
}

async function instanceOwner(context: AuthContext) {
  if (context.req.header("authorization")) {
    return false;
  }
  const user = await sessionUser(context.req.raw, context.env);
  return Boolean(
    user &&
    (await context.env.ACCOUNTS.prepare("SELECT 1 FROM users WHERE id=? AND is_owner=1")
      .bind(user.id)
      .first()),
  );
}

auth.get("/invitations", async (context) =>
  context.json({ allowed: await instanceOwner(context) }),
);

auth.post("/invitations", async (context) => {
  if (!(await instanceOwner(context))) {
    return jsonError("Owner session required", 403);
  }
  const { username: requested } = await context.req.json<{ username?: unknown }>();
  if (requested !== undefined && requested !== null && typeof requested !== "string") {
    return jsonError("Invalid username", 400);
  }
  // Without a username the invitee chooses one when registering.
  const username = requested?.trim() || null;
  if (username !== null && username.length > MAX_USERNAME_LENGTH) {
    return jsonError("Invalid username", 400);
  }
  const token = randomToken();
  const expiresAt = Date.now() + INVITATION_MILLIS;
  const result = await context.env.ACCOUNTS.prepare(
    `INSERT INTO account_invitations (token_hash, username, owner, expires_at)
     SELECT ?1, ?2, 0, ?3
      WHERE ?2 IS NULL OR NOT EXISTS (SELECT 1 FROM users WHERE username = ?2 COLLATE NOCASE)
     ON CONFLICT(username) DO UPDATE SET
       token_hash = excluded.token_hash, expires_at = excluded.expires_at`,
  )
    .bind(await sha256(token), username, expiresAt)
    .run();
  if (!result.meta.changes) {
    return jsonError("Username unavailable", 409);
  }
  return context.json({ token, username, expiresAt });
});

/** Tells the registration page what a link allows, without consuming it. */
auth.post("/register/invitation", async (context) => {
  const { code } = await context.req.json<{ code?: unknown }>();
  if (typeof code !== "string" || !code.trim()) {
    return jsonError("Invalid registration code", 400);
  }
  const invitation = await context.env.ACCOUNTS.prepare(findInvitation)
    .bind(await sha256(code.trim()), Date.now())
    .first<{ username: string | null; owner: number }>();
  if (!invitation) {
    return jsonError("Registration link is invalid or expired", 404);
  }
  return context.json({ username: invitation.username, owner: invitation.owner === 1 });
});

auth.post("/register/options", async (context) => {
  const body = await context.req.json<{
    username?: string;
    displayName?: string;
    code?: string;
  }>();
  const username = body.username?.trim();
  const displayName = body.displayName?.trim() || username;
  const code = body.code?.trim();
  if (
    !username ||
    !displayName ||
    !code ||
    username.length > MAX_USERNAME_LENGTH ||
    displayName.length > 512
  ) {
    return jsonError("Invalid registration", 400);
  }

  const invitationHash = await sha256(code);
  const invitation = await context.env.ACCOUNTS.prepare(findInvitation)
    .bind(invitationHash, Date.now())
    .first<{ username: string | null; owner: number }>();
  if (
    !invitation ||
    (invitation.username !== null && invitation.username.toLowerCase() !== username.toLowerCase())
  ) {
    return jsonError("Invalid registration code", 403);
  }
  const taken = await context.env.ACCOUNTS.prepare(
    "SELECT 1 FROM users WHERE username = ? COLLATE NOCASE",
  )
    .bind(username)
    .first();
  if (taken) {
    return jsonError("Username unavailable", 409);
  }

  const options = await generateRegistrationOptions({
    rpName: "Streamist",
    rpID: context.env.RP_ID,
    userName: username,
    userDisplayName: displayName,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
  });
  const id = ulid();
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO auth_challenges
      (id, challenge, kind, username, display_name, expires_at, created_at, invitation_hash)
     VALUES (?, ?, 'registration', ?, ?, ?, ?, ?)`,
  )
    .bind(id, options.challenge, username, displayName, now + CHALLENGE_MILLIS, now, invitationHash)
    .run();
  return context.json({ challengeId: id, options });
});

auth.post("/register/verify", async (context) => {
  const body = await context.req.json<{
    challengeId?: string;
    response?: RegistrationResponseJSON;
    name?: string;
  }>();
  if (!body.challengeId || !body.response) {
    return context.json({ error: "invalid request" }, 400);
  }
  const name = body.name?.trim() || "Passkey";
  if (name.length > 512) {
    return context.json({ error: "passkey name is too long" }, 400);
  }
  const challenge = await context.env.ACCOUNTS.prepare(
    `SELECT challenge, username, display_name
       FROM auth_challenges
      WHERE id = ? AND kind = 'registration' AND expires_at > ?`,
  )
    .bind(body.challengeId, Date.now())
    .first<{ challenge: string; username: string; display_name: string }>();
  if (!challenge) {
    return context.json({ error: "challenge expired" }, 400);
  }

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN),
      expectedRPID: context.env.RP_ID,
      requireUserVerification: true,
    });
  } catch {
    return context.json({ error: "invalid registration response" }, 400);
  }
  if (!verification.verified || !verification.registrationInfo) {
    return context.json({ error: "verification failed" }, 400);
  }

  const userId = uuidV7();
  const now = Date.now();
  const credential = verification.registrationInfo.credential;
  try {
    await context.env.ACCOUNTS.batch([
      context.env.ACCOUNTS.prepare(registerAccount).bind(
        userId,
        userId,
        now,
        now,
        body.challengeId,
        now,
        now,
      ),
      context.env.ACCOUNTS.prepare(
        `INSERT INTO passkeys
          (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        credential.id,
        userId,
        credential.publicKey,
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        verification.registrationInfo.credentialDeviceType,
        verification.registrationInfo.credentialBackedUp ? 1 : 0,
        now,
        name,
      ),
      context.env.ACCOUNTS.prepare(
        "DELETE FROM account_invitations WHERE token_hash=(SELECT invitation_hash FROM auth_challenges WHERE id=?)",
      ).bind(body.challengeId),
      context.env.ACCOUNTS.prepare(
        "DELETE FROM auth_challenges WHERE id = ? AND kind = 'registration'",
      ).bind(body.challengeId),
    ]);
  } catch {
    return context.json({ error: "registration is no longer available" }, 409);
  }
  return createSession(context, userId);
});

auth.post("/login/options", async (context) => {
  const body = await context.req.json<{ username?: string; mode?: PasskeyAuthenticationMode }>();
  const username = body.username?.trim();
  if (!username) {
    return context.json({ error: "username is required" }, 400);
  }
  const mode = body.mode ?? "default";
  if (mode !== "default" && mode !== "hybrid") {
    return context.json({ error: "invalid authentication mode" }, 400);
  }
  const user = await context.env.ACCOUNTS.prepare(
    "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
  )
    .bind(username)
    .first<{ id: string }>();
  if (!user) {
    return context.json({ error: "unknown account" }, 404);
  }
  const credentials = await context.env.ACCOUNTS.prepare(
    "SELECT id, transports FROM passkeys WHERE user_id = ?",
  )
    .bind(user.id)
    .all<{ id: string; transports: string }>();
  const options = authenticationOptionsForMode(
    await generateAuthenticationOptions({
      rpID: context.env.RP_ID,
      userVerification: "required",
      allowCredentials: credentials.results.map((credential) => ({
        id: credential.id,
        transports: JSON.parse(credential.transports) as AuthenticatorTransport[],
      })),
    }),
    mode,
  );
  const id = ulid();
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO auth_challenges
      (id, challenge, kind, username, user_id, expires_at, created_at)
     VALUES (?, ?, 'authentication', ?, ?, ?, ?)`,
  )
    .bind(id, options.challenge, username, user.id, now + CHALLENGE_MILLIS, now)
    .run();
  return context.json({ challengeId: id, options });
});

auth.post("/login/verify", async (context) => {
  const body = await context.req.json<{
    challengeId?: string;
    response?: AuthenticationResponseJSON;
  }>();
  if (!body.challengeId || !body.response) {
    return context.json({ error: "invalid request" }, 400);
  }
  const challenge = await context.env.ACCOUNTS.prepare(
    `SELECT challenge, user_id
       FROM auth_challenges
      WHERE id = ? AND kind = 'authentication' AND expires_at > ?`,
  )
    .bind(body.challengeId, Date.now())
    .first<{ challenge: string; user_id: string }>();
  if (!challenge) {
    return context.json({ error: "challenge expired" }, 400);
  }
  const passkey = await context.env.ACCOUNTS.prepare(
    "SELECT public_key, counter, transports FROM passkeys WHERE id = ? AND user_id = ?",
  )
    .bind(body.response.id, challenge.user_id)
    .first<{ public_key: ArrayBuffer; counter: number; transports: string }>();
  if (!passkey) {
    return context.json({ error: "passkey not found" }, 404);
  }

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN),
      expectedRPID: context.env.RP_ID,
      credential: {
        id: body.response.id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: passkey.counter,
        transports: JSON.parse(passkey.transports) as AuthenticatorTransport[],
      },
      requireUserVerification: true,
    });
  } catch {
    return context.json({ error: "invalid authentication response" }, 400);
  }
  if (!verification.verified) {
    return context.json({ error: "verification failed" }, 401);
  }
  const consumed = await context.env.ACCOUNTS.prepare(
    "DELETE FROM auth_challenges WHERE id = ? AND kind = 'authentication'",
  )
    .bind(body.challengeId)
    .run();
  if (consumed.meta.changes !== 1) {
    return context.json({ error: "challenge was already used" }, 409);
  }
  const counterUpdated = await context.env.ACCOUNTS.prepare(
    "UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?",
  )
    .bind(verification.authenticationInfo.newCounter, body.response.id, passkey.counter)
    .run();
  if (counterUpdated.meta.changes !== 1) {
    return context.json({ error: "credential counter changed during authentication" }, 409);
  }
  return createSession(context, challenge.user_id);
});

auth.post("/passkeys/options", async (context) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  const options = await generateRegistrationOptions({
    rpName: "Streamist",
    rpID: context.env.RP_ID,
    userName: user.username,
    userDisplayName: user.displayName,
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
    excludeCredentials: (
      await context.env.ACCOUNTS.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?")
        .bind(user.id)
        .all<{ id: string; transports: string }>()
    ).results.map((credential) => ({
      id: credential.id,
      transports: JSON.parse(credential.transports) as AuthenticatorTransport[],
    })),
  });
  const id = ulid();
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO auth_challenges
      (id, challenge, kind, username, display_name, user_id, expires_at, created_at)
     VALUES (?, ?, 'registration', ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      options.challenge,
      user.username,
      user.displayName,
      user.id,
      now + CHALLENGE_MILLIS,
      now,
    )
    .run();
  return context.json({ challengeId: id, options });
});

auth.post("/passkeys/verify", async (context) => {
  const user = await requireSession(context.req.raw, context.env);
  if (user instanceof Response) {
    return user;
  }
  const body = await context.req.json<{
    challengeId?: string;
    response?: RegistrationResponseJSON;
    name?: string;
  }>();
  if (!body.challengeId || !body.response) {
    return context.json({ error: "invalid request" }, 400);
  }
  const name = body.name?.trim() || "Passkey";
  if (name.length > 512) {
    return context.json({ error: "passkey name is too long" }, 400);
  }
  const challenge = await context.env.ACCOUNTS.prepare(
    `SELECT challenge FROM auth_challenges
      WHERE id = ? AND kind = 'registration' AND user_id = ? AND expires_at > ?`,
  )
    .bind(body.challengeId, user.id, Date.now())
    .first<{ challenge: string }>();
  if (!challenge) {
    return context.json({ error: "challenge expired" }, 400);
  }
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN),
      expectedRPID: context.env.RP_ID,
      requireUserVerification: true,
    });
  } catch {
    return context.json({ error: "invalid registration response" }, 400);
  }
  if (!verification.verified || !verification.registrationInfo) {
    return context.json({ error: "verification failed" }, 400);
  }
  const credential = verification.registrationInfo.credential;
  const now = Date.now();
  try {
    await context.env.ACCOUNTS.batch([
      context.env.ACCOUNTS.prepare(
        `INSERT INTO passkeys
          (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        credential.id,
        user.id,
        credential.publicKey,
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        verification.registrationInfo.credentialDeviceType,
        verification.registrationInfo.credentialBackedUp ? 1 : 0,
        now,
        name,
      ),
      context.env.ACCOUNTS.prepare("DELETE FROM auth_challenges WHERE id = ? AND user_id = ?").bind(
        body.challengeId,
        user.id,
      ),
    ]);
  } catch {
    return context.json({ error: "passkey is already registered" }, 409);
  }
  return context.json({ ok: true, id: credential.id }, 201);
});

auth.post("/logout", async (context) => {
  const token = readCookie(context.req.raw, "streamist_session");
  if (token) {
    await context.env.ACCOUNTS.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256(token))
      .run();
  }
  context.header("Set-Cookie", "streamist_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
  return context.body(null, 204);
});

async function createSession(context: AuthContext, userId: string): Promise<Response> {
  const token = randomToken();
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO sessions
      (id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      await sha256(token),
      userId,
      now + SESSION_SECONDS * 1_000,
      now,
      now,
      context.req.header("user-agent") ?? null,
    )
    .run();
  context.header("Set-Cookie", sessionCookie(token, context.env.STAGE !== "local"));
  return context.json({ ok: true });
}
