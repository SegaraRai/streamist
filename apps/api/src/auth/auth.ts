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
import { LIMITS } from "@streamist/core/limits";
import {
  USERNAME_MAX_LENGTH,
  USER_AGENT_MAX_LENGTH,
  lineInput,
  optionalLineInput,
} from "@streamist/core/text";
import { Hono, type Context } from "hono";
import { batch } from "reylo";
import { z } from "zod";

import consumeAuthenticationChallenge from "../accounts-db/auth/consume-authentication-challenge.sql";
import deleteChallengeInvitation from "../accounts-db/auth/delete-challenge-invitation.sql";
import deleteRegistrationChallenge from "../accounts-db/auth/delete-registration-challenge.sql";
import deleteSessionByHash from "../accounts-db/auth/delete-session-by-hash.sql";
import deleteUserChallenge from "../accounts-db/auth/delete-user-challenge.sql";
import findAuthenticationChallenge from "../accounts-db/auth/find-authentication-challenge.sql";
import findInvitation from "../accounts-db/auth/find-invitation.sql";
import findPasskey from "../accounts-db/auth/find-passkey.sql";
import findRegistrationChallenge from "../accounts-db/auth/find-registration-challenge.sql";
import findUserRegistrationChallenge from "../accounts-db/auth/find-user-registration-challenge.sql";
import insertAuthenticationChallenge from "../accounts-db/auth/insert-authentication-challenge.sql";
import insertPasskey from "../accounts-db/auth/insert-passkey.sql";
import insertRegistrationChallenge from "../accounts-db/auth/insert-registration-challenge.sql";
import insertSession from "../accounts-db/auth/insert-session.sql";
import insertUserPasskeyChallenge from "../accounts-db/auth/insert-user-passkey-challenge.sql";
import listUserPasskeyCredentials from "../accounts-db/auth/list-user-passkey-credentials.sql";
import registerAccount from "../accounts-db/auth/register-account.sql";
import trimUserSessions from "../accounts-db/auth/trim-user-sessions.sql";
import updatePasskeyCounter from "../accounts-db/auth/update-passkey-counter.sql";
import usernameTaken from "../accounts-db/auth/username-taken.sql";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256, uuidV7 } from "../utils.ts";
import {
  DBSC_ALGORITHMS,
  SESSION_COOKIE,
  deviceSession,
  registrationHeader,
  sessionCookie,
} from "./device-session.ts";
import { availableAlgorithms } from "./key-proof.ts";
import {
  authenticate,
  defineAppHandler,
  readCookie,
  requireScope,
  type AppEnv,
} from "./principal.ts";
import { applicationOrigins } from "./security.ts";

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const CHALLENGE_MILLIS = 5 * 60 * 1_000;

type PasskeyAuthenticationMode = "default" | "hybrid";

type AuthContext = Context<AppEnv>;

export const auth = new Hono<AppEnv>();

auth.route("/device-session", deviceSession);

const InvitationLookupRequestSchema = z.object({
  code: z.string().trim().min(1),
});

const RegisterOptionsRequestSchema = z.object({
  username: lineInput(USERNAME_MAX_LENGTH),
  displayName: optionalLineInput().optional(),
  code: z.string().trim().min(1),
});

const RegistrationVerifyRequestSchema = z.object({
  challengeId: z.string().min(1),
  response: z.looseObject({
    id: z.string().min(1),
  }),
  name: optionalLineInput().optional(),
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

/** Tells the registration page what a link allows, without consuming it. */
// Sign-in and registration need no account yet, so they are counted by address.
const limitAuth = limitByAddress("RATE_LIMIT_AUTH", "auth");

auth.post(
  "/register/invitation",
  limitAuth,
  defineAppHandler({ json: InvitationLookupRequestSchema })(async (context, { json }) => {
    const invitation = await findInvitation.run(context.env.ACCOUNTS, {
      tokenHash: await sha256(json.code),
      now: Date.now(),
    });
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
    const invitation = await findInvitation.run(context.env.ACCOUNTS, {
      tokenHash: invitationHash,
      now: Date.now(),
    });
    if (
      !invitation ||
      (invitation.username !== null && invitation.username.toLowerCase() !== username.toLowerCase())
    ) {
      return jsonError("Invalid registration code", 403);
    }
    const taken = await usernameTaken.run(context.env.ACCOUNTS, { username });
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
    await insertRegistrationChallenge.run(context.env.ACCOUNTS, {
      id,
      challenge: options.challenge,
      username,
      displayName,
      expiresAt: now + CHALLENGE_MILLIS,
      createdAt: now,
      invitationHash,
    });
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
    const challenge = await findRegistrationChallenge.run(context.env.ACCOUNTS, {
      id: challengeId,
      now: Date.now(),
    });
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
      // Every account comes from a live single-use link: the setup link creates the owner while the
      // instance has no accounts, and an invitation creates a member, under its username if it
      // names one. The passkey insert fails its foreign key if the conditional account insert
      // loses a race or the link was replaced.
      await batch(context.env.ACCOUNTS, [
        registerAccount.bindParams({
          id: userId,
          durableObjectName: userId,
          createdAt: now,
          updatedAt: now,
          challengeId,
          now,
        }),
        insertPasskey.bindParams({
          id: credential.id,
          userId,
          publicKey: credential.publicKey,
          counter: credential.counter,
          transports: JSON.stringify(credential.transports ?? []),
          deviceType: verification.registrationInfo.credentialDeviceType,
          backedUp: verification.registrationInfo.credentialBackedUp ? 1 : 0,
          createdAt: now,
          name,
        }),
        deleteChallengeInvitation.bindParams({ challengeId }),
        deleteRegistrationChallenge.bindParams({ id: challengeId }),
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
    await insertAuthenticationChallenge.run(context.env.ACCOUNTS, {
      id,
      challenge: options.challenge,
      expiresAt: now + CHALLENGE_MILLIS,
      createdAt: now,
    });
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
    const challenge = await findAuthenticationChallenge.run(context.env.ACCOUNTS, {
      id: challengeId,
      now: Date.now(),
    });
    if (!challenge) {
      return context.json({ error: "challenge expired" }, 400);
    }
    const passkey = await findPasskey.run(context.env.ACCOUNTS, { id: response.id });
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
    const consumed = await consumeAuthenticationChallenge.run(context.env.ACCOUNTS, {
      id: challengeId,
    });
    if (!consumed) {
      return context.json({ error: "challenge was already used" }, 409);
    }
    const counterUpdated = await updatePasskeyCounter.run(context.env.ACCOUNTS, {
      newCounter: verification.authenticationInfo.newCounter,
      id: response.id,
      expectedCounter: passkey.counter,
    });
    if (!counterUpdated) {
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
      await listUserPasskeyCredentials.run(context.env.ACCOUNTS, { userId: user.id })
    ).map((credential) => ({
      id: credential.id,
      transports: JSON.parse(credential.transports) as AuthenticatorTransport[],
    })),
  });
  const id = crypto.randomUUID();
  const now = Date.now();
  await insertUserPasskeyChallenge.run(context.env.ACCOUNTS, {
    id,
    challenge: options.challenge,
    username: user.username,
    displayName: user.displayName,
    userId: user.id,
    expiresAt: now + CHALLENGE_MILLIS,
    createdAt: now,
  });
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
    const challenge = await findUserRegistrationChallenge.run(context.env.ACCOUNTS, {
      id: challengeId,
      userId: user.id,
      now: Date.now(),
    });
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
      await batch(context.env.ACCOUNTS, [
        insertPasskey.bindParams({
          id: credential.id,
          userId: user.id,
          publicKey: credential.publicKey,
          counter: credential.counter,
          transports: JSON.stringify(credential.transports ?? []),
          deviceType: verification.registrationInfo.credentialDeviceType,
          backedUp: verification.registrationInfo.credentialBackedUp ? 1 : 0,
          createdAt: now,
          name,
        }),
        deleteUserChallenge.bindParams({ id: challengeId, userId: user.id }),
      ]);
    } catch {
      return context.json({ error: "passkey is already registered" }, 409);
    }
    return context.json({ ok: true, id: credential.id }, 201);
  }),
);

auth.post("/logout", async (context) => {
  const token = readCookie(context.req.raw, SESSION_COOKIE);
  if (token) {
    await deleteSessionByHash.run(context.env.ACCOUNTS, { tokenHash: await sha256(token) });
  }
  context.header("Set-Cookie", sessionCookie("", context.env.STAGE !== "local", 0));
  return context.body(null, 204);
});

async function createSession(context: AuthContext, userId: string): Promise<Response> {
  const token = randomToken();
  const deviceChallenge = randomToken();
  const now = Date.now();
  // A browser that signs in again replaces its session rather than adding one.
  const previous = readCookie(context.req.raw, SESSION_COOKIE);
  if (previous) {
    await deleteSessionByHash.run(context.env.ACCOUNTS, { tokenHash: await sha256(previous) });
  }
  await insertSession.run(context.env.ACCOUNTS, {
    id: crypto.randomUUID(),
    tokenHash: await sha256(token),
    userId,
    expiresAt: now + SESSION_SECONDS * 1_000,
    createdAt: now,
    lastSeenAt: now,
    userAgent: context.req.header("user-agent")?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
    deviceChallenge,
    deviceChallengeExpiresAt: now + CHALLENGE_MILLIS,
  });
  // An account keeps a bounded number of sessions: the oldest is signed out.
  await trimUserSessions.run(context.env.ACCOUNTS, {
    userId,
    limit: LIMITS.signedInDevices,
  });
  context.header(
    "Set-Cookie",
    sessionCookie(token, context.env.STAGE !== "local", SESSION_SECONDS),
  );
  // A browser with Device Bound Session Credentials then trades this cookie for a short-lived one.
  context.header(
    "Secure-Session-Registration",
    registrationHeader(deviceChallenge, await availableAlgorithms(DBSC_ALGORITHMS)),
  );
  return context.json({ ok: true });
}
