import { CONNECTED_APP_IDLE_DAYS, GrantNameSchema } from "@streamist/core/account";
import { authorizationFailurePath, type AuthorizationFailure } from "@streamist/core/api";
import { LIMITS } from "@streamist/core/limits";
import {
  TOKEN_SCOPES,
  heldScopes,
  isScope,
  isTokenScope,
  type TokenScope,
} from "@streamist/core/scopes";
import { GRANT_NAME_MAX_LENGTH, optionalLineInput } from "@streamist/core/text";
import { Hono, type Context } from "hono";
import { createFactory } from "hono/factory";
import { defineMiddleware } from "hono/handler";
import { batch } from "reylo";
import { z } from "zod";

import acceptAuthorization from "../accounts-db/auth/accept-authorization.sql";
import deleteAuthorization from "../accounts-db/auth/delete-authorization.sql";
import deleteGrant from "../accounts-db/auth/delete-grant.sql";
import findAuthorizationCode from "../accounts-db/auth/find-authorization-code.sql";
import findAuthorizationRequest from "../accounts-db/auth/find-authorization-request.sql";
import findRefreshToken from "../accounts-db/auth/find-refresh-token.sql";
import insertAccessToken from "../accounts-db/auth/insert-access-token.sql";
import insertAuthorizationRequest from "../accounts-db/auth/insert-authorization-request.sql";
import insertRefreshToken from "../accounts-db/auth/insert-refresh-token.sql";
import insertRenewedRefreshToken from "../accounts-db/auth/insert-renewed-refresh-token.sql";
import recordGrant from "../accounts-db/auth/record-grant.sql";
import redirectRefreshToken from "../accounts-db/auth/redirect-refresh-token.sql";
import refuseAuthorizationRequest from "../accounts-db/auth/refuse-authorization.sql";
import rotateRefreshToken from "../accounts-db/auth/rotate-refresh-token.sql";
import trimUserGrants from "../accounts-db/auth/trim-user-grants.sql";
import updateGrantScope from "../accounts-db/auth/update-grant-scope.sql";
import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog, type OperationContext } from "../ops/observability.ts";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import { announceAccount, closeConnections } from "./announce.ts";
import {
  clientFailure,
  isMetadataClientId,
  loopbackOnly,
  metadataClientHost,
  redirectAllowed,
  resolveClientMetadata,
  type ClientMetadata,
  type MetadataFailure,
} from "./client-metadata.ts";
import { DPOP_ALGORITHMS, dpopProof } from "./dpop.ts";
import { sessionUser } from "./principal.ts";
import { chosenScope, normalizedScope } from "./scopes.ts";
import { grantCredential } from "./signin-order.ts";

const ACCESS_TOKEN_SECONDS = 10 * 60;
const REFRESH_TOKEN_SECONDS = CONNECTED_APP_IDLE_DAYS * 24 * 60 * 60;
const AUTHORIZATION_CODE_MILLIS = 90 * 1_000;
/** Lifetime in milliseconds for a manual copy-paste authorization code (used by CLI over SSH). */
const COPIED_CODE_MILLIS = 5 * 60 * 1_000;
const AUTHORIZATION_REQUEST_MILLIS = 10 * 60 * 1_000;

export interface NativeClient {
  id:
    | "streamist-mcp-http"
    | "streamist-cli"
    | "streamist-windows"
    | "streamist-android"
    | "streamist-android-debug";
  name: string;
  platform: "CLI" | "MCP" | "Windows" | "Android";
  /** Default scopes requested when an authorization request omits the `scope` parameter. */
  defaultScopes: readonly TokenScope[];
  /**
   * Minimum scopes required by the client. Always included in requests and grants; the user
   * selects among any remaining requested scopes, pre-checked from `defaultScopes`.
   */
  requiredScopes: readonly TokenScope[];
}

// Every client may request any token scope; the account holder decides what to grant.
// For CLI and MCP clients, scopes beyond library access start unchecked on the consent screen.
// Native apps act as full account clients and require all scopes.
const clients: readonly NativeClient[] = [
  {
    id: "streamist-mcp-http",
    name: "Streamist MCP",
    platform: "MCP",
    defaultScopes: ["library:read", "playback"],
    // Nearly every MCP tool reads the library; all other scopes are optional.
    requiredScopes: ["library:read"],
  },
  {
    id: "streamist-cli",
    name: "Streamist CLI",
    platform: "CLI",
    defaultScopes: ["library:read", "library:write", "playback", "uploads"],
    // Every command reads the library it works on.
    requiredScopes: ["library:read"],
  },
  {
    id: "streamist-windows",
    name: "Streamist for Windows",
    platform: "Windows",
    defaultScopes: TOKEN_SCOPES,
    requiredScopes: TOKEN_SCOPES,
  },
  {
    id: "streamist-android",
    name: "Streamist for Android",
    platform: "Android",
    defaultScopes: TOKEN_SCOPES,
    requiredScopes: TOKEN_SCOPES,
  },
  {
    id: "streamist-android-debug",
    name: "Streamist for Android Debug",
    platform: "Android",
    defaultScopes: TOKEN_SCOPES,
    requiredScopes: TOKEN_SCOPES,
  },
];

/**
 * An MCP client identified by its Client ID Metadata Document URL. Receives the same scope policy
 * as the built-in MCP client; because its name is self-asserted, UI screens also display its host.
 */
export interface MetadataClient {
  id: string;
  name: string;
  platform: "MCP";
  defaultScopes: readonly TokenScope[];
  requiredScopes: readonly TokenScope[];
  metadata: ClientMetadata;
}

export type OAuthClient = NativeClient | MetadataClient;

type ClientScopes = Pick<OAuthClient, "defaultScopes" | "requiredScopes">;

export function clientById(value: string | null): NativeClient | undefined {
  return clients.find(({ id }) => id === value);
}

export function metadataClient(metadata: ClientMetadata): MetadataClient {
  const mcp = clientById("streamist-mcp-http")!;
  return {
    id: metadata.clientId,
    name: metadata.clientName ?? metadataClientHost(metadata.clientId),
    platform: "MCP",
    defaultScopes: mcp.defaultScopes,
    requiredScopes: mcp.requiredScopes,
    metadata,
  };
}

/** Returns whether a client accesses Streamist via `/mcp` and therefore requires it as the OAuth resource. */
function remoteClient(client: OAuthClient): boolean {
  return client.id === "streamist-mcp-http" || "metadata" in client;
}

type ClientResolution =
  | {
      ok: true;
      client: OAuthClient;
    }
  | MetadataFailure;

/** Looks up a built-in client by ID, or fetches the metadata document for a URL client ID. */
export async function resolveClient(
  env: Env,
  clientId: string | null | undefined,
  fetcher?: typeof fetch,
): Promise<ClientResolution> {
  const native = clientById(clientId ?? null);
  if (native) {
    return { ok: true, client: native };
  }
  if (!clientId || !isMetadataClientId(clientId, env.APP_ORIGIN)) {
    return clientFailure("unknown_client");
  }
  const resolved = await resolveClientMetadata(env, clientId, fetcher);
  return resolved.ok ? { ok: true, client: metadataClient(resolved.metadata) } : resolved;
}

/**
 * Returns display metadata for a grant's client: built-in clients use their static name, while
 * metadata clients use their last-fetched claimed name or fall back to their host.
 */
export function grantClient(
  clientId: string,
  claimedName: string | null,
  appOrigin: string,
): {
  id: string;
  name: string;
  platform: OAuthClient["platform"];
  host: string | null;
} | null {
  const native = clientById(clientId);
  if (native) {
    return {
      id: native.id,
      name: native.name,
      platform: native.platform,
      host: null,
    };
  }
  if (!isMetadataClientId(clientId, appOrigin)) {
    return null;
  }
  const host = metadataClientHost(clientId);
  return {
    id: clientId,
    name: claimedName ?? host,
    platform: "MCP",
    host,
  };
}

/**
 * Instance page displaying a copyable authorization code for CLI sessions that the browser
 * cannot reach over loopback (e.g., over SSH).
 */
const codePage = (appOrigin: string) => new URL("/oauth/code", appOrigin).href;

export function validRedirectUri(client: OAuthClient, value: string, appOrigin: string): boolean {
  if ("metadata" in client) {
    return redirectAllowed(client.metadata, value);
  }
  let redirect: URL;
  try {
    redirect = new URL(value);
  } catch {
    return false;
  }
  // A custom scheme, not an App Link: a released app cannot claim the host of every instance.
  if (client.id === "streamist-android") {
    return redirect.href === "app.streamist.player:/oauth/callback";
  }
  if (client.id === "streamist-android-debug") {
    return redirect.href === "app.streamist.player.debug:/oauth/callback";
  }
  if (client.id === "streamist-cli" && value === codePage(appOrigin)) {
    return true;
  }
  return (
    redirect.protocol === "http:" &&
    (redirect.hostname === "127.0.0.1" || redirect.hostname === "[::1]") &&
    redirect.port !== "" &&
    redirect.pathname === "/oauth/callback" &&
    redirect.username === "" &&
    redirect.password === ""
  );
}

/**
 * Normalizes the requested scope string with the client's required scopes added, or returns null
 * if an unknown scope is requested.
 */
export function requestedScope(client: OAuthClient, value: string | undefined): string | null {
  // Drop browser-only scopes that tokens cannot carry; reject only unrecognized scope names.
  const asked = (value ?? client.defaultScopes.join(" "))
    .split(/\s+/u)
    .filter((scope) => !isScope(scope) || isTokenScope(scope));
  return normalizedScope([...asked, ...client.requiredScopes].join(" "));
}

/** Filters a requested scope string to only scopes the account is eligible to hold. */
export function scopeForAccount(scope: string, owner: boolean): string {
  const held = heldScopes({ owner, browser: false });
  return scope
    .split(" ")
    .filter((value) => !isScope(value) || held.has(value))
    .join(" ");
}

/**
 * Computes the consent screen scope groups: required scopes first, then optional scopes and
 * which optional scopes start pre-checked. Unrequested scopes are omitted.
 */
export function consentChoices(client: ClientScopes, requested: string) {
  const requestedSet = new Set(requested.split(" "));
  const scopes = TOKEN_SCOPES.filter((scope) => requestedSet.has(scope));
  const optional = scopes.filter((scope) => !client.requiredScopes.includes(scope));
  return {
    required: scopes.filter((scope) => client.requiredScopes.includes(scope)),
    optional,
    suggested: optional.filter((scope) => client.defaultScopes.includes(scope)),
  };
}

/**
 * Computes the granted scope string from required scopes plus the user's chosen optional scopes
 * (or the suggested defaults if none were specified). Returns null if the result is empty.
 */
export function consentScope(
  client: ClientScopes,
  requested: string,
  chosen: readonly string[] | undefined,
): string | null {
  const { required, suggested } = consentChoices(client, requested);
  return chosenScope(requested, [...required, ...(chosen ?? suggested)]);
}

/** Returns a grant client's scope policy without fetching external metadata documents. */
function grantClientScopes(clientId: string, appOrigin: string): ClientScopes | undefined {
  return clientById(isMetadataClientId(clientId, appOrigin) ? "streamist-mcp-http" : clientId);
}

/** Returns all token scopes available to the account as a space-delimited string. */
const accountScope = (owner: boolean) => scopeForAccount(TOKEN_SCOPES.join(" "), owner);

/** Returns the optional scopes the account holder may toggle for a connected client. */
export function optionalScopes(
  clientId: string,
  owner: boolean,
  appOrigin: string,
): readonly TokenScope[] {
  const client = grantClientScopes(clientId, appOrigin);
  return client ? consentChoices(client, accountScope(owner)).optional : [];
}

/**
 * Updates a grant's scopes immediately (grants are checked on every request). Applies the same
 * rules as the consent screen without restricting to the original request. Returns the updated
 * scope string, or null if the grant was already revoked.
 */
export async function changeGrantScope(
  env: Env,
  grant: { grantId: string; clientId: string; userId: string; owner: boolean },
  chosen: readonly string[],
): Promise<string | null> {
  const client = grantClientScopes(grant.clientId, env.APP_ORIGIN);
  const scope = client && consentScope(client, accountScope(grant.owner), chosen);
  if (!scope) {
    return null;
  }
  const changed = await updateGrantScope.run(env.ACCOUNTS, {
    scope,
    grantId: grant.grantId,
    userId: grant.userId,
  });
  return changed ? scope : null;
}

/**
 * Augments a grant's scope with any required scopes added by newer Streamist versions so native
 * apps do not require re-authentication after an upgrade.
 */
export function completedScope(client: ClientScopes, scope: string, owner: boolean): string {
  const held = heldScopes({ owner, browser: false });
  const granted = scope.split(" ").filter(isTokenScope);
  const missing = client.requiredScopes.filter(
    (required) => held.has(required) && !granted.includes(required),
  );
  return missing.length ? chosenScope(TOKEN_SCOPES.join(" "), [...granted, ...missing])! : scope;
}

function oauthError(error: string, description: string, status = 400): Response {
  return Response.json(
    {
      error,
      error_description: description,
    },
    {
      status,
      headers: {
        "cache-control": "no-store",
        pragma: "no-cache",
      },
    },
  );
}

function formBody(request: Request): Promise<URLSearchParams> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0];
  if (contentType !== "application/x-www-form-urlencoded") {
    throw new TypeError("OAuth endpoints require form-encoded requests");
  }
  return request.text().then((value) => new URLSearchParams(value));
}

function withState(uri: string, values: Record<string, string>): string {
  const target = new URL(uri);
  for (const [name, value] of Object.entries(values)) {
    target.searchParams.set(name, value);
  }
  return target.href;
}

interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: "Bearer";
  scope: string;
  expires_in: number;
}

/** Generates a new access/refresh token pair along with their hashed database row payloads. */
async function newTokens(scope: string) {
  const accessToken = randomToken(32);
  const refreshToken = randomToken(48);
  const [accessHash, refreshHash] = await Promise.all([sha256(accessToken), sha256(refreshToken)]);
  const now = Date.now();
  return {
    now,
    refresh: {
      tokenHash: refreshHash,
      expiresAt: now + REFRESH_TOKEN_SECONDS * 1_000,
      createdAt: now,
    },
    access: {
      tokenHash: accessHash,
      refreshTokenHash: refreshHash,
      expiresAt: now + ACCESS_TOKEN_SECONDS * 1_000,
    },
    pair: {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
      scope,
      expires_in: ACCESS_TOKEN_SECONDS,
    } satisfies TokenPair,
  };
}

/** Exchanges an authorization code for the first tokens of its grant. Throws if it was used. */
async function startGrant(
  env: Env,
  code: {
    codeHash: string;
    userId: string;
    scope: string;
    /** The DPoP key the grant's refresh tokens are bound to, if the client sent a proof. */
    dpopJkt: string | null;
  },
): Promise<TokenPair> {
  const { now, refresh, access, pair } = await newTokens(code.scope);
  const grantId = crypto.randomUUID();
  // Deleting the authorization record ensures the code is single-use; a replay fails the insert.
  await batch(env.ACCOUNTS, [
    recordGrant.bindParams({
      id: grantId,
      now,
      codeHash: code.codeHash,
      dpopJkt: code.dpopJkt,
    }),
    deleteAuthorization.bindParams({
      codeHash: code.codeHash,
    }),
    insertRefreshToken.bindParams({
      ...refresh,
      grantId,
    }),
    insertAccessToken.bindParams(access),
  ]);
  // Enforce a bounded grant limit per account by revoking the least recently used grant.
  await trimUserGrants.run(env.ACCOUNTS, {
    userId: code.userId,
    limit: LIMITS.signedInDevices,
  });
  return pair;
}

/** Rotates a refresh token into a new token pair, or returns null if already revoked or used. */
async function renewGrant(
  env: Env,
  previous: {
    tokenHash: string;
    scope: string;
    /** The older token the client sent because it never received `tokenHash`. */
    resentHash: string | null;
  },
): Promise<TokenPair | null> {
  const { refresh, access, pair } = await newTokens(previous.scope);
  const [, renewed] = await batch(env.ACCOUNTS, [
    rotateRefreshToken.bindParams({
      replacedByHash: refresh.tokenHash,
      tokenHash: previous.tokenHash,
    }),
    insertRenewedRefreshToken.bindParams({
      ...refresh,
      previousTokenHash: previous.tokenHash,
    }),
    insertAccessToken.bindParams(access),
    ...(previous.resentHash
      ? [
          redirectRefreshToken.bindParams({
            replacedByHash: refresh.tokenHash,
            tokenHash: previous.resentHash,
          }),
        ]
      : []),
  ]);
  return renewed ? pair : null;
}

/** Revokes a grant, immediately invalidating all of its tokens. */
export async function endGrant(env: Env, grantId: string): Promise<void> {
  await deleteGrant.run(env.ACCOUNTS, {
    grantId,
  });
}

/** Revokes a grant and closes the playback connections that were opened with it. */
export async function revokeGrant(
  context: Pick<Context<{ Bindings: Env }>, "env" | "executionCtx">,
  grantId: string,
  userId: string,
): Promise<void> {
  await endGrant(context.env, grantId);
  closeConnections(context, userId, grantCredential(grantId));
}

type OAuthEnv = {
  Bindings: Env;
  /** Set by the app that mounts these routes. */
  Variables: {
    operation?: OperationContext;
  };
};

export const oauth = new Hono<OAuthEnv>();

const defineOAuthHandler = createFactory<{ Bindings: Env }>().defineHandler;

const limitOAuth = limitByAddress<OAuthEnv>("RATE_LIMIT_PUBLIC", "oauth");

/** Extracts the host from a valid URL string, or returns undefined. */
function hostOf(value: string | undefined): string | undefined {
  return value && URL.canParse(value) ? new URL(value).host : undefined;
}

/**
 * Rejects an authorization request by redirecting the user to this instance's OAuth error page
 * instead of an untrusted client or redirect URI.
 */
function refuseAuthorization(
  context: Context<OAuthEnv>,
  reason: Pick<AuthorizationFailure, "problem" | "status">,
): Response {
  const { client_id: clientId, redirect_uri: redirectUri } = context.req.query();
  const failure: AuthorizationFailure = {
    ...reason,
    client: clientById(clientId ?? null)?.id ?? hostOf(clientId),
    redirect: hostOf(redirectUri),
    request: context.get("operation")?.correlationId,
  };
  console.warn(
    structuredLog("warn", "oauth.authorization_refused", {
      correlationId: failure.request,
      errorCode: failure.problem,
      status: failure.status,
      client: failure.client,
      redirect: failure.redirect,
    }),
  );
  return new Response(null, {
    status: 302,
    headers: {
      location: new URL(authorizationFailurePath(failure), context.env.APP_ORIGIN).href,
      "cache-control": "no-store",
    },
  });
}

/**
 * Rejects an invalid request whose client and redirect URI are valid. Built-in clients receive the
 * OAuth error. Anyone can publish a metadata document, so redirecting to its URI without the user's
 * action would make this instance an open redirector (RFC 9700, section 4.11.2).
 */
function refuseRequest(
  context: Context<OAuthEnv>,
  client: OAuthClient,
  error: "invalid_request" | "invalid_target" | "invalid_scope",
  description: string,
): Response {
  if ("metadata" in client) {
    return refuseAuthorization(context, {
      problem: error,
    });
  }
  const { redirect_uri: redirectUri = "", state = "" } = context.req.query();
  return Response.redirect(
    withState(redirectUri, {
      error,
      error_description: description,
      state,
    }),
    302,
  );
}

const limitAuthorization = defineMiddleware<OAuthEnv>(async (context, next) => {
  const refusal = await limitOAuth(context, next);
  if (refusal) {
    return refuseAuthorization(context, {
      problem: "rate_limited",
    });
  }
  return undefined;
});

oauth.get("/authorize", limitAuthorization, async (context) => {
  const query = context.req.query();
  const native = clientById(query.client_id ?? null);
  const isMetadata = !native && isMetadataClientId(query.client_id, context.env.APP_ORIGIN);
  if (!native && !isMetadata) {
    return refuseAuthorization(context, {
      problem: "unknown_client",
    });
  }
  const user = await sessionUser(context.req.raw, context.env);
  if (!user && isMetadata) {
    // Do not fetch external metadata documents or write them to D1 for unauthenticated callers.
    const returnTo = `${context.req.path}?${new URL(context.req.url).searchParams.toString()}`;
    return Response.redirect(
      new URL(`/login?returnTo=${encodeURIComponent(returnTo)}`, context.env.APP_ORIGIN),
      302,
    );
  }
  // Never redirect the user back to an untrusted client; display the error on this instance.
  const resolved = native
    ? { ok: true as const, client: native }
    : await resolveClient(context.env, query.client_id);
  if (!resolved.ok) {
    return refuseAuthorization(context, resolved);
  }
  const { client } = resolved;
  const redirectUri = query.redirect_uri ?? "";
  if (!validRedirectUri(client, redirectUri, context.env.APP_ORIGIN)) {
    return refuseAuthorization(context, {
      problem: "redirect_uri",
    });
  }
  if (
    query.response_type !== "code" ||
    query.code_challenge_method !== "S256" ||
    !query.code_challenge ||
    !/^[A-Za-z0-9_-]{43}$/u.test(query.code_challenge) ||
    !query.state ||
    query.state.length > 512
  ) {
    return refuseRequest(
      context,
      client,
      "invalid_request",
      "Authorization Code, state, and PKCE S256 are required",
    );
  }
  const remote = remoteClient(client);
  if (
    (remote || query.resource !== undefined) &&
    (!remote ||
      context.req.queries("resource")?.length !== 1 ||
      query.resource !== new URL("/mcp", context.env.APP_ORIGIN).href)
  ) {
    return refuseRequest(context, client, "invalid_target", "Invalid OAuth resource");
  }
  const scope = requestedScope(client, query.scope);
  if (!scope) {
    return refuseRequest(context, client, "invalid_scope", "The requested scope is not supported");
  }
  if (!user) {
    const returnTo = `${context.req.path}?${new URL(context.req.url).searchParams.toString()}`;
    return Response.redirect(
      new URL(`/login?returnTo=${encodeURIComponent(returnTo)}`, context.env.APP_ORIGIN),
      302,
    );
  }
  // Optional device name hint for the consent page; invalid values are ignored. Sent by native
  // apps and the CLI; metadata clients use the name from their metadata document.
  const deviceName = native ? GrantNameSchema.safeParse(query.device_name) : null;
  const requestToken = randomToken();
  const requestHash = await sha256(requestToken);
  await insertAuthorizationRequest.run(context.env.ACCOUNTS, {
    requestHash,
    userId: user.id,
    clientId: client.id,
    redirectUri,
    codeChallenge: query.code_challenge,
    scope: scopeForAccount(scope, user.owner),
    state: query.state,
    expiresAt: Date.now() + AUTHORIZATION_REQUEST_MILLIS,
    deviceName: deviceName?.data ?? null,
  });
  return Response.redirect(
    new URL(`/oauth/consent?request=${encodeURIComponent(requestToken)}`, context.env.APP_ORIGIN),
    302,
  );
});

oauth.get("/request/:token", limitOAuth, async (context) => {
  const user = await sessionUser(context.req.raw, context.env);
  if (!user) {
    return jsonError("Authentication required", 401);
  }
  const request = await findAuthorizationRequest.run(context.env.ACCOUNTS, {
    requestHash: await sha256(context.req.param("token")),
    userId: user.id,
    now: Date.now(),
  });
  if (!request) {
    return jsonError("Authorization request expired", 404);
  }
  const resolved = await resolveClient(context.env, request.client_id);
  if (!resolved.ok) {
    return jsonError("OAuth client is unavailable", resolved.transient ? 503 : 400);
  }
  const { client } = resolved;
  const metadata = "metadata" in client ? client.metadata : null;
  return context.json({
    ok: true,
    data: {
      client: {
        id: client.id,
        name: client.name,
        platform: client.platform,
        // Set for metadata URL clients: the host is the only verified identifier.
        host: metadata ? metadataClientHost(client.id) : null,
      },
      redirect: {
        host: new URL(request.redirect_uri).host,
        // A loopback redirect proves nothing about which program receives the code.
        local: metadata ? loopbackOnly(metadata) : false,
      },
      deviceName: request.device_name,
      scope: request.scope,
      ...consentChoices(client, request.scope),
    },
  });
});

const AuthorizationDecisionRequestSchema = z.object({
  accept: z.boolean().optional(),
  scopes: z.array(z.string()).optional(),
  // Empty name falls back to the client's default display name.
  name: optionalLineInput(GRANT_NAME_MAX_LENGTH).nullish(),
});

oauth.post(
  "/request/:token/decision",
  limitOAuth,
  defineOAuthHandler({
    param: z.object({
      token: z.string().min(1),
    }),
    json: AuthorizationDecisionRequestSchema,
  })(async (context, { param, json }) => {
    const user = await sessionUser(context.req.raw, context.env);
    if (!user) {
      return jsonError("Authentication required", 401);
    }
    const requestHash = await sha256(param.token);
    const request = await findAuthorizationRequest.run(context.env.ACCOUNTS, {
      requestHash,
      userId: user.id,
      now: Date.now(),
    });
    if (!request) {
      return jsonError("Authorization request expired", 404);
    }
    const body = json;
    if (!body.accept) {
      await refuseAuthorizationRequest.run(context.env.ACCOUNTS, {
        requestHash,
        userId: user.id,
      });
      return context.json({
        ok: true,
        data: {
          redirectTo: withState(request.redirect_uri, {
            error: "access_denied",
            state: request.state,
          }),
        },
      });
    }
    const resolved = await resolveClient(context.env, request.client_id);
    if (!resolved.ok) {
      return jsonError("OAuth client is unavailable", resolved.transient ? 503 : 400);
    }
    const { client } = resolved;
    const scope = consentScope(client, request.scope, body.scopes);
    if (!scope) {
      return jsonError("Choose at least one permission", 400);
    }
    const code = randomToken();
    const accepted = await acceptAuthorization.run(context.env.ACCOUNTS, {
      requestHash,
      userId: user.id,
      codeHash: await sha256(code),
      scope,
      name: body.name || null,
      expiresAt:
        Date.now() +
        (request.redirect_uri === codePage(context.env.APP_ORIGIN)
          ? COPIED_CODE_MILLIS
          : AUTHORIZATION_CODE_MILLIS),
    });
    if (!accepted) {
      return jsonError("Authorization request was already completed", 409);
    }
    return context.json({
      ok: true,
      data: {
        redirectTo: withState(request.redirect_uri, {
          code,
          state: request.state,
        }),
      },
    });
  }),
);

oauth.post("/token", limitOAuth, async (context) => {
  let body: URLSearchParams;
  try {
    body = await formBody(context.req.raw);
  } catch {
    return oauthError("invalid_request", "Use application/x-www-form-urlencoded");
  }
  const grantType = body.get("grant_type");
  // Exchanging a code or refresh token matches it against the client ID and redirect URI recorded
  // when the account holder granted it, so no external metadata document is fetched here.
  const clientId = body.get("client_id");
  const native = clientById(clientId);
  const isMetadata = !native && isMetadataClientId(clientId, context.env.APP_ORIGIN);
  if (!clientId || (!native && !isMetadata)) {
    return oauthError("invalid_client", "Unknown public client", 401);
  }
  const remote = clientId === "streamist-mcp-http" || isMetadata;
  if (
    body.has("resource") &&
    (!remote ||
      body.getAll("resource").length !== 1 ||
      body.get("resource") !== new URL("/mcp", context.env.APP_ORIGIN).href)
  ) {
    return oauthError("invalid_target", "Invalid OAuth resource");
  }
  if (body.get("client_secret")) {
    return oauthError("invalid_client", "Public clients have no secret", 401);
  }

  const dpop = await dpopProof(context.req.raw);
  if (dpop.kind === "invalid") {
    // Return the rejection reason so the client can distinguish its own proof error from a runtime failure.
    return oauthError(
      "invalid_dpop_proof",
      `The DPoP proof is invalid: ${dpop.reason}${dpop.alg ? ` (${dpop.alg})` : ""}`,
    );
  }
  const dpopJkt = dpop.kind === "valid" ? dpop.jkt : null;

  if (grantType === "authorization_code") {
    const code = body.get("code");
    const verifier = body.get("code_verifier");
    const redirectUri = body.get("redirect_uri");
    if (
      !code ||
      !verifier ||
      !/^[A-Za-z0-9._~-]{43,128}$/u.test(verifier) ||
      !redirectUri ||
      (native && !validRedirectUri(native, redirectUri, context.env.APP_ORIGIN))
    ) {
      return oauthError("invalid_request", "Code, verifier, and redirect URI are required");
    }
    const codeHash = await sha256(code);
    const row = await findAuthorizationCode.run(context.env.ACCOUNTS, {
      codeHash,
      now: Date.now(),
    });
    if (
      !row ||
      row.client_id !== clientId ||
      row.redirect_uri !== redirectUri ||
      (await sha256(verifier)) !== row.code_challenge
    ) {
      return oauthError("invalid_grant", "Authorization code is invalid or expired");
    }
    try {
      const pair = await startGrant(context.env, {
        codeHash,
        userId: row.user_id,
        scope: row.scope,
        dpopJkt,
      });
      announceAccount(context, row.user_id);
      return context.json(pair, 200, {
        "cache-control": "no-store",
        pragma: "no-cache",
      });
    } catch {
      return oauthError("invalid_grant", "Authorization code was already used");
    }
  }

  if (grantType === "refresh_token") {
    const token = body.get("refresh_token");
    if (!token) {
      return oauthError("invalid_request", "Refresh token is required");
    }
    const tokenHash = await sha256(token);
    const row = await findRefreshToken.run(context.env.ACCOUNTS, {
      tokenHash,
    });
    if (!row || row.client_id !== clientId || row.expires_at <= Date.now()) {
      return oauthError("invalid_grant", "Refresh token is invalid or expired");
    }
    // A client that never received the answer to its renewal (it lost the connection, or was
    // suspended or stopped) still holds the token from before. The bound key proves that it is the
    // same device, so it may send that token again until it uses the replacement. Without a key, it
    // cannot be told apart from someone who copied the token.
    const bound = row.dpop_jkt !== null && row.dpop_jkt === dpopJkt;
    const lostHash = bound ? row.unused_replacement_hash : null;
    if (row.replaced_by_hash && !lostHash) {
      await revokeGrant(context, row.grant_id, row.user_id);
      return oauthError("invalid_grant", "Refresh token reuse was detected");
    }
    // Bound refresh tokens require a matching DPoP key. Leave the token intact on mismatch so an
    // attacker with a copied token cannot force-revoke the legitimate device's grant.
    if (row.dpop_jkt && row.dpop_jkt !== dpopJkt) {
      return oauthError("invalid_grant", "Refresh token is bound to another DPoP key");
    }
    let pair: TokenPair | null;
    try {
      const scope = native ? completedScope(native, row.scope, row.is_owner === 1) : row.scope;
      if (scope !== row.scope) {
        await updateGrantScope.run(context.env.ACCOUNTS, {
          scope,
          grantId: row.grant_id,
          userId: row.user_id,
        });
      }
      pair = await renewGrant(context.env, {
        tokenHash: lostHash ?? tokenHash,
        scope,
        resentHash: lostHash ? tokenHash : null,
      });
    } catch (error) {
      // Return 503 on database errors so the client retains the refresh token and retries,
      // whereas invalid_grant would sign the client out.
      console.error(structuredLog("error", "oauth.renewal_failed", diagnosticError(error)));
      return oauthError("temporarily_unavailable", "The token could not be renewed now", 503);
    }
    if (!pair && bound) {
      // The device gave up on a renewal that was still running here; its next attempt sees the result.
      return oauthError("temporarily_unavailable", "The token is being renewed", 503);
    }
    if (!pair) {
      await revokeGrant(context, row.grant_id, row.user_id);
      return oauthError("invalid_grant", "Concurrent refresh token use was detected");
    }
    return context.json(pair, 200, {
      "cache-control": "no-store",
      pragma: "no-cache",
    });
  }
  return oauthError(
    "unsupported_grant_type",
    "Only authorization_code and refresh_token are supported",
  );
});

oauth.post("/revoke", limitOAuth, async (context) => {
  let body: URLSearchParams;
  try {
    body = await formBody(context.req.raw);
  } catch {
    return oauthError("invalid_request", "Use application/x-www-form-urlencoded");
  }
  // Revoking needs only the client ID the token was issued to, so no document is fetched.
  const clientId = body.get("client_id");
  const token = body.get("token");
  if (
    !clientId ||
    !(clientById(clientId) || isMetadataClientId(clientId, context.env.APP_ORIGIN)) ||
    !token
  ) {
    return oauthError("invalid_request", "Client and token are required");
  }
  const refresh = await findRefreshToken.run(context.env.ACCOUNTS, {
    tokenHash: await sha256(token),
  });
  if (refresh?.client_id === clientId) {
    await revokeGrant(context, refresh.grant_id, refresh.user_id);
    announceAccount(context, refresh.user_id);
  }
  return context.body(null, 200, {
    "cache-control": "no-store",
  });
});

export function oauthAuthorizationServerMetadata(
  appOrigin: string,
  dpopAlgorithms: readonly string[] = DPOP_ALGORITHMS,
): Record<string, unknown> {
  return {
    issuer: appOrigin,
    authorization_endpoint: new URL("/oauth/authorize", appOrigin).href,
    token_endpoint: new URL("/oauth/token", appOrigin).href,
    revocation_endpoint: new URL("/oauth/revoke", appOrigin).href,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    dpop_signing_alg_values_supported: [...dpopAlgorithms],
    scopes_supported: [...TOKEN_SCOPES, "offline_access"],
  };
}
