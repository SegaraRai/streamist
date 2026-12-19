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
import { LIMITS } from "@streamist/core";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256, uuidV7 } from "../utils.ts";
import { findInvitation, registerAccount } from "./accounts.ts";
import {
  authenticate,
  defineAppHandler,
  readCookie,
  requireScope,
  type AppEnv,
} from "./principal.ts";
import { applicationOrigins } from "./security.ts";

type AuthContext = Context<AppEnv>;

export const auth = new Hono<AppEnv>();

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const CHALLENGE_MILLIS = 5 * 60 * 1_000;
const MAX_USERNAME_LENGTH = 64;

type PasskeyAuthenticationMode = "default" | "hybrid";

const InvitationLookupRequestSchema = z.object({
  code: z.string().trim().min(1),
});

const RegisterOptionsRequestSchema = z.object({
  username: z.string().trim().min(1).max(MAX_USERNAME_LENGTH),
  displayName: z.string().trim().max(512).optional(),
  code: z.string().trim().min(1),
});

const RegistrationVerifyRequestSchema = z.object({
  challengeId: z.string().min(1),
  response: z.looseObject({
    id: z.string().min(1),
  }),
  name: z.string().trim().max(512).optional(),
});

const LoginOptionsRequestSchema = z
  .object({
    mode: z.enum(["default", "hybrid"]).default("default"),
  })
  .default({ mode: "default" });

const LoginVerifyRequestSchema = z.object({
  challengeId: z.string().min(1),
  response: z.looseObject({
    id: z.string().min(1),
  }),
});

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

/** Tells the registration page what a link allows, without consuming it. */
// Sign-in and registration need no account yet, so they are counted by address.
const limitAuth = limitByAddress("RATE_LIMIT_AUTH", "auth");

auth.post(
  "/register/invitation",
  limitAuth,
  defineAppHandler({ json: InvitationLookupRequestSchema })(async (context, { json }) => {
    const invitation = await context.env.ACCOUNTS.prepare(findInvitation)
      .bind(await sha256(json.code), Date.now())
      .first<{ username: string | null; owner: number }>();
    if (!invitation) {
      return jsonError("Registration link is invalid or expired", 404);
    }
    return context.json({
      username: invitation.username,
      owner: invitation.owner === 1,
    });
  }),
);

auth.post(
  "/register/options",
  limitAuth,
  defineAppHandler({ json: RegisterOptionsRequestSchema })(async (context, { json }) => {
    const { username, code } = json;
    const displayName = json.displayName || username;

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
    const id = crypto.randomUUID();
    const now = Date.now();
    await context.env.ACCOUNTS.prepare(
      `INSERT INTO auth_challenges
        (id, challenge, kind, username, display_name, expires_at, created_at, invitation_hash)
       VALUES (?, ?, 'registration', ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        options.challenge,
        username,
        displayName,
        now + CHALLENGE_MILLIS,
        now,
        invitationHash,
      )
      .run();
    return context.json({
      challengeId: id,
      options,
    });
  }),
);

auth.post(
  "/register/verify",
  limitAuth,
  defineAppHandler({ json: RegistrationVerifyRequestSchema })(async (context, { json }) => {
    const { challengeId } = json;
    const response = json.response as unknown as RegistrationResponseJSON;
    const name = json.name || "Passkey";
    const challenge = await context.env.ACCOUNTS.prepare(
      `SELECT challenge, username, display_name
         FROM auth_challenges
        WHERE id = ? AND kind = 'registration' AND expires_at > ?`,
    )
      .bind(challengeId, Date.now())
      .first<{ challenge: string; username: string; display_name: string }>();
    if (!challenge) {
      return context.json({ error: "challenge expired" }, 400);
    }

    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response,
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
          challengeId,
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
        ).bind(challengeId),
        context.env.ACCOUNTS.prepare(
          "DELETE FROM auth_challenges WHERE id = ? AND kind = 'registration'",
        ).bind(challengeId),
      ]);
    } catch {
      return context.json({ error: "registration is no longer available" }, 409);
    }
    return createSession(context, userId);
  }),
);

auth.post(
  "/login/options",
  limitAuth,
  defineAppHandler({ json: LoginOptionsRequestSchema })(async (context, { json }) => {
    // Discoverable credentials identify the account on verification, so no username is requested
    // and no account or credential list is disclosed before authentication.
    const options = authenticationOptionsForMode(
      await generateAuthenticationOptions({
        rpID: context.env.RP_ID,
        userVerification: "required",
      }),
      json.mode,
    );
    const id = crypto.randomUUID();
    const now = Date.now();
    await context.env.ACCOUNTS.prepare(
      `INSERT INTO auth_challenges
        (id, challenge, kind, expires_at, created_at)
       VALUES (?, ?, 'authentication', ?, ?)`,
    )
      .bind(id, options.challenge, now + CHALLENGE_MILLIS, now)
      .run();
    return context.json({
      challengeId: id,
      options,
    });
  }),
);

auth.post(
  "/login/verify",
  limitAuth,
  defineAppHandler({ json: LoginVerifyRequestSchema })(async (context, { json }) => {
    const { challengeId } = json;
    const response = json.response as unknown as AuthenticationResponseJSON;
    const challenge = await context.env.ACCOUNTS.prepare(
      `SELECT challenge
         FROM auth_challenges
        WHERE id = ? AND kind = 'authentication' AND expires_at > ?`,
    )
      .bind(challengeId, Date.now())
      .first<{ challenge: string }>();
    if (!challenge) {
      return context.json({ error: "challenge expired" }, 400);
    }
    const passkey = await context.env.ACCOUNTS.prepare(
      "SELECT user_id, public_key, counter, transports FROM passkeys WHERE id = ?",
    )
      .bind(response.id)
      .first<{ user_id: string; public_key: ArrayBuffer; counter: number; transports: string }>();
    if (!passkey) {
      return context.json({ error: "verification failed" }, 401);
    }

    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: applicationOrigins(context.env.APP_ORIGIN, context.env.DEVELOPMENT_ORIGIN),
        expectedRPID: context.env.RP_ID,
        credential: {
          id: response.id,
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
      .bind(challengeId)
      .run();
    if (consumed.meta.changes !== 1) {
      return context.json({ error: "challenge was already used" }, 409);
    }
    const counterUpdated = await context.env.ACCOUNTS.prepare(
      "UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?",
    )
      .bind(verification.authenticationInfo.newCounter, response.id, passkey.counter)
      .run();
    if (counterUpdated.meta.changes !== 1) {
      return context.json({ error: "credential counter changed during authentication" }, 409);
    }
    return createSession(context, passkey.user_id);
  }),
);

auth.post("/passkeys/options", authenticate, requireScope("passkeys:write"), async (context) => {
  const { user } = context.var.principal;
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
  const id = crypto.randomUUID();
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

auth.post(
  "/passkeys/verify",
  authenticate,
  requireScope("passkeys:write"),
  defineAppHandler({ json: RegistrationVerifyRequestSchema })(async (context, { json }) => {
    const { user } = context.var.principal;
    const { challengeId } = json;
    const response = json.response as unknown as RegistrationResponseJSON;
    const name = json.name || "Passkey";
    const challenge = await context.env.ACCOUNTS.prepare(
      `SELECT challenge FROM auth_challenges
        WHERE id = ? AND kind = 'registration' AND user_id = ? AND expires_at > ?`,
    )
      .bind(challengeId, user.id, Date.now())
      .first<{ challenge: string }>();
    if (!challenge) {
      return context.json({ error: "challenge expired" }, 400);
    }
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response,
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
        context.env.ACCOUNTS.prepare(
          "DELETE FROM auth_challenges WHERE id = ? AND user_id = ?",
        ).bind(challengeId, user.id),
      ]);
    } catch {
      return context.json({ error: "passkey is already registered" }, 409);
    }
    return context.json({ ok: true, id: credential.id }, 201);
  }),
);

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
  // A browser that signs in again replaces its session rather than adding one.
  const previous = readCookie(context.req.raw, "streamist_session");
  if (previous) {
    await context.env.ACCOUNTS.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256(previous))
      .run();
  }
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
  // An account keeps a bounded number of sessions: the oldest is signed out.
  await context.env.ACCOUNTS.prepare(
    `DELETE FROM sessions WHERE user_id = ?1 AND id NOT IN (
       SELECT id FROM sessions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2)`,
  )
    .bind(userId, LIMITS.signedInDevices)
    .run();
  context.header("Set-Cookie", sessionCookie(token, context.env.STAGE !== "local"));
  return context.json({ ok: true });
}
