import {
  CONNECTED_APP_IDLE_DAYS,
  GRANT_NAME_MAX_LENGTH,
  GrantNameSchema,
  LIMITS,
  TOKEN_SCOPES,
  authorizationFailurePath,
  heldScopes,
  isScope,
  isTokenScope,
  optionalLineInput,
  type AuthorizationFailure,
  type TokenScope,
} from "@streamist/core";
import { Hono, type Context } from "hono";
import { createFactory } from "hono/factory";
import { defineMiddleware } from "hono/handler";
import { batch } from "reylo";
import { z } from "zod";

import consumeAuthorizationCode from "../accounts-db/auth/consume-authorization-code.sql";
import consumeAuthorizationRequest from "../accounts-db/auth/consume-authorization-request.sql";
import findAuthorizationCode from "../accounts-db/auth/find-authorization-code.sql";
import findAuthorizationRequest from "../accounts-db/auth/find-authorization-request.sql";
import findRefreshTokenFamily from "../accounts-db/auth/find-refresh-token-family.sql";
import findRefreshToken from "../accounts-db/auth/find-refresh-token.sql";
import insertAccessToken from "../accounts-db/auth/insert-access-token.sql";
import insertAuthorizationCode from "../accounts-db/auth/insert-authorization-code.sql";
import insertAuthorizationRequest from "../accounts-db/auth/insert-authorization-request.sql";
import insertRefreshToken from "../accounts-db/auth/insert-refresh-token.sql";
import insertRenewedRefreshToken from "../accounts-db/auth/insert-renewed-refresh-token.sql";
import listOverflowGrantFamilies from "../accounts-db/auth/list-overflow-grant-families.sql";
import recordGrant from "../accounts-db/auth/record-grant.sql";
import revokeFamilyAccessTokens from "../accounts-db/auth/revoke-family-access-tokens.sql";
import revokeFamilyRefreshTokens from "../accounts-db/auth/revoke-family-refresh-tokens.sql";
import rotateRefreshToken from "../accounts-db/auth/rotate-refresh-token.sql";
import updateAccessTokenScope from "../accounts-db/auth/update-access-token-scope.sql";
import updateRefreshTokenScope from "../accounts-db/auth/update-refresh-token-scope.sql";
import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog, type OperationContext } from "../ops/observability.ts";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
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

const ACCESS_TOKEN_SECONDS = 10 * 60;
const REFRESH_TOKEN_SECONDS = CONNECTED_APP_IDLE_DAYS * 24 * 60 * 60;
const AUTHORIZATION_CODE_MILLIS = 90 * 1_000;
/** How long a code lasts that a person copies from the code page into a terminal. */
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
  /** What an authorization request without a scope parameter asks for. */
  defaultScopes: readonly TokenScope[];
  /**
   * What the client cannot work without. Every request carries these and every grant includes
   * them; the account holder chooses among the other requested scopes, starting from the
   * default ones.
   */
  requiredScopes: readonly TokenScope[];
}

// Every client may hold every scope a token carries; the account holder decides what it gets. For
// the CLI and agents what reaches beyond the library starts unchecked on the consent screen, and
// the apps, which are the account holder's own screens, require all of it.
const clients: readonly NativeClient[] = [
  {
    id: "streamist-mcp-http",
    name: "Streamist MCP",
    platform: "MCP",
    defaultScopes: ["library:read", "playback"],
    // Nearly every tool reads the library; the rest are what the account holder allows.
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
 * An MCP client that names itself by the URL of its Client ID Metadata Document. It may do what
 * Streamist's own MCP client may; its name is only a claim, so screens show its host beside it.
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

/** Whether a client reaches Streamist through `/mcp` and so names it as the OAuth resource. */
function remoteClient(client: OAuthClient): boolean {
  return client.id === "streamist-mcp-http" || "metadata" in client;
}

type ClientResolution =
  | {
      ok: true;
      client: OAuthClient;
    }
  | MetadataFailure;

/** Finds one of Streamist's own clients, or fetches the document a metadata client ID names. */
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
 * How a grant shows its client: Streamist's own clients by their names, a metadata client by
 * the name its document claimed when last fetched, or by its host.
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
 * The page of this instance that shows a code to copy, for a CLI on a computer that the browser
 * cannot reach, such as one used over SSH.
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
 * The scope an authorization request asks for, with the client's required scopes added, or null
 * when it asks for an unknown scope.
 */
export function requestedScope(client: OAuthClient, value: string | undefined): string | null {
  // A scope no token carries is dropped; only a scope no route knows makes the request invalid.
  const asked = (value ?? client.defaultScopes.join(" "))
    .split(/\s+/u)
    .filter((scope) => !isScope(scope) || isTokenScope(scope));
  return normalizedScope([...asked, ...client.requiredScopes].join(" "));
}

/** A requested scope without what the account itself does not hold. */
export function scopeForAccount(scope: string, owner: boolean): string {
  const held = heldScopes({ owner, browser: false });
  return scope
    .split(" ")
    .filter((value) => !isScope(value) || held.has(value))
    .join(" ");
}

/**
 * What the consent screen shows: the required scopes first, then the ones the account holder
 * may grant and which of those start checked. Scopes the request lacks are not shown.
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
 * The scope an accepted request grants: the required scopes and what the account holder chose
 * among the rest, or the suggested ones when nothing was chosen. Null when that is nothing.
 */
export function consentScope(
  client: ClientScopes,
  requested: string,
  chosen: readonly string[] | undefined,
): string | null {
  const { required, suggested } = consentChoices(client, requested);
  return chosenScope(requested, [...required, ...(chosen ?? suggested)]);
}

/** What a grant's client may hold, without fetching the document of a metadata client. */
function grantClientScopes(clientId: string, appOrigin: string): ClientScopes | undefined {
  return clientById(isMetadataClientId(clientId, appOrigin) ? "streamist-mcp-http" : clientId);
}

/** Every scope a token of the account may carry, as a scope string. */
const accountScope = (owner: boolean) => scopeForAccount(TOKEN_SCOPES.join(" "), owner);

/** The scopes the account holder may give a connected client or take from it. */
export function optionalScopes(
  clientId: string,
  owner: boolean,
  appOrigin: string,
): readonly TokenScope[] {
  const client = grantClientScopes(clientId, appOrigin);
  return client ? consentChoices(client, accountScope(owner)).optional : [];
}

/**
 * Changes what a grant may do, at once: its live tokens are looked up on every request. The choice
 * follows the rules of the consent screen, except that it is not limited to what the client asked
 * for. Returns the new scope, or null when the grant has ended.
 */
export async function changeGrantScope(
  env: Env,
  grant: { familyId: string; clientId: string; userId: string; owner: boolean },
  chosen: readonly string[],
): Promise<string | null> {
  const client = grantClientScopes(grant.clientId, env.APP_ORIGIN);
  const scope = client && consentScope(client, accountScope(grant.owner), chosen);
  if (!scope) {
    return null;
  }
  const change = { scope, familyId: grant.familyId, userId: grant.userId };
  const [changed] = await batch(env.ACCOUNTS, [
    updateRefreshTokenScope.bindParams(change),
    updateAccessTokenScope.bindParams(change),
  ]);
  return changed.length ? scope : null;
}

/**
 * A grant's scope with what its client has come to require since it signed in, such as a scope that
 * a new version of Streamist added, so that an app needs no new sign-in for it.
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

/** A new access and refresh token, with what their rows hold besides the grant. */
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
      createdAt: now,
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
    clientId: string;
    scope: string;
    /** The DPoP key the grant's refresh tokens are bound to, if the client sent a proof. */
    dpopJkt: string | null;
  },
): Promise<TokenPair> {
  const { now, refresh, access, pair } = await newTokens(code.scope);
  await batch(env.ACCOUNTS, [
    consumeAuthorizationCode.bindParams({
      now,
      tokenHash: code.codeHash,
    }),
    recordGrant.bindParams({
      now,
      codeHash: code.codeHash,
      dpopJkt: code.dpopJkt,
    }),
    insertRefreshToken.bindParams({
      ...refresh,
      familyId: code.codeHash,
      generation: 0,
      userId: code.userId,
      clientId: code.clientId,
      scope: code.scope,
    }),
    insertAccessToken.bindParams(access),
  ]);
  await revokeOldestGrants(env, code.userId);
  return pair;
}

/** Trades a refresh token for new tokens, or for null if it was revoked or used since it was read. */
async function renewGrant(
  env: Env,
  previous: {
    tokenHash: string;
    scope: string;
  },
): Promise<TokenPair | null> {
  const { now, refresh, access, pair } = await newTokens(previous.scope);
  const [, renewed] = await batch(env.ACCOUNTS, [
    rotateRefreshToken.bindParams({
      now,
      replacedByHash: refresh.tokenHash,
      tokenHash: previous.tokenHash,
    }),
    insertRenewedRefreshToken.bindParams({
      ...refresh,
      previousTokenHash: previous.tokenHash,
    }),
    insertAccessToken.bindParams(access),
  ]);
  return renewed ? pair : null;
}

/** Keeps an account's live grants within the ceiling by signing out the least recently used. */
async function revokeOldestGrants(env: Env, userId: string): Promise<void> {
  const results = await listOverflowGrantFamilies.run(env.ACCOUNTS, {
    userId,
    now: Date.now(),
    offset: LIMITS.signedInDevices,
  });
  for (const { family_id: familyId } of results) {
    await revokeFamily(env, familyId);
  }
}

/** Signs out a grant: revokes every token of its family. */
export async function revokeFamily(env: Env, familyId: string): Promise<void> {
  const now = Date.now();
  await batch(env.ACCOUNTS, [
    revokeFamilyRefreshTokens.bindParams({
      now,
      familyId,
    }),
    revokeFamilyAccessTokens.bindParams({
      now,
      familyId,
    }),
  ]);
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

/** The host of a URL that a request brought, if it is one. */
function hostOf(value: string | undefined): string | undefined {
  return value && URL.canParse(value) ? new URL(value).host : undefined;
}

/**
 * Refuses an authorization request whose client cannot be trusted with the person: they stay here.
 * A browser goes to a page that says why, and a program, such as the CLI trying what the server
 * can do, gets the error itself.
 */
function refuseAuthorization(
  context: Context<OAuthEnv>,
  reason: Pick<AuthorizationFailure, "problem" | "status">,
  refusal: Response,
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
  if (!context.req.header("accept")?.includes("text/html")) {
    return refusal;
  }
  return new Response(null, {
    status: 302,
    headers: {
      location: new URL(authorizationFailurePath(failure), context.env.APP_ORIGIN).href,
      "cache-control": "no-store",
    },
  });
}

const limitAuthorization = defineMiddleware<OAuthEnv>(async (context, next) => {
  const refusal = await limitOAuth(context, next);
  return refusal ? refuseAuthorization(context, { problem: "rate_limited" }, refusal) : undefined;
});

oauth.get("/authorize", limitAuthorization, async (context) => {
  const query = context.req.query();
  const native = clientById(query.client_id ?? null);
  const isMetadata = !native && isMetadataClientId(query.client_id, context.env.APP_ORIGIN);
  if (!native && !isMetadata) {
    return refuseAuthorization(
      context,
      { problem: "unknown_client" },
      oauthError("invalid_request", "Unknown client or redirect URI"),
    );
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
  // A client that cannot be trusted is never sent the person back: the error is shown here.
  const resolved = native
    ? { ok: true as const, client: native }
    : await resolveClient(context.env, query.client_id);
  if (!resolved.ok) {
    return refuseAuthorization(context, resolved, oauthError("invalid_client", resolved.error));
  }
  const { client } = resolved;
  const redirectUri = query.redirect_uri ?? "";
  if (!validRedirectUri(client, redirectUri, context.env.APP_ORIGIN)) {
    return refuseAuthorization(
      context,
      {
        problem: "redirect_uri",
      },
      oauthError("invalid_request", "Unknown client or redirect URI"),
    );
  }
  if (
    query.response_type !== "code" ||
    query.code_challenge_method !== "S256" ||
    !query.code_challenge ||
    !/^[A-Za-z0-9_-]{43}$/u.test(query.code_challenge) ||
    !query.state ||
    query.state.length > 512
  ) {
    return Response.redirect(
      withState(redirectUri, {
        error: "invalid_request",
        error_description: "Authorization Code, state, and PKCE S256 are required",
        state: query.state ?? "",
      }),
      302,
    );
  }
  const remote = remoteClient(client);
  if (
    (remote || query.resource !== undefined) &&
    (!remote ||
      context.req.queries("resource")?.length !== 1 ||
      query.resource !== new URL("/mcp", context.env.APP_ORIGIN).href)
  ) {
    return Response.redirect(
      withState(redirectUri, {
        error: "invalid_target",
        error_description: "Invalid OAuth resource",
        state: query.state,
      }),
      302,
    );
  }
  const scope = requestedScope(client, query.scope);
  if (!scope) {
    return Response.redirect(
      withState(redirectUri, {
        error: "invalid_scope",
        error_description: "The requested scope is not supported",
        state: query.state,
      }),
      302,
    );
  }
  if (!user) {
    const returnTo = `${context.req.path}?${new URL(context.req.url).searchParams.toString()}`;
    return Response.redirect(
      new URL(`/login?returnTo=${encodeURIComponent(returnTo)}`, context.env.APP_ORIGIN),
      302,
    );
  }
  // Only a suggestion for the consent page, so one that cannot name a grant is left out. The apps
  // and the CLI send it; other clients are known by the name in their metadata.
  const deviceName = native ? GrantNameSchema.safeParse(query.device_name) : null;
  const requestToken = randomToken();
  const requestHash = await sha256(requestToken);
  const now = Date.now();
  await insertAuthorizationRequest.run(context.env.ACCOUNTS, {
    tokenHash: requestHash,
    userId: user.id,
    clientId: client.id,
    redirectUri,
    codeChallenge: query.code_challenge,
    scope: scopeForAccount(scope, user.owner),
    state: query.state,
    expiresAt: now + AUTHORIZATION_REQUEST_MILLIS,
    createdAt: now,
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
  const tokenHash = await sha256(context.req.param("token"));
  const request = await findAuthorizationRequest.run(context.env.ACCOUNTS, {
    tokenHash,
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
        // Set for a client that named itself by a URL: the only part of it Streamist verified.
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
  // An empty name leaves the grant under the client's own name.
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
    const tokenHash = await sha256(param.token);
    const request = await findAuthorizationRequest.run(context.env.ACCOUNTS, {
      tokenHash,
      userId: user.id,
      now: Date.now(),
    });
    if (!request) {
      return jsonError("Authorization request expired", 404);
    }
    const body = json;
    const now = Date.now();
    if (!body.accept) {
      await consumeAuthorizationRequest.run(context.env.ACCOUNTS, {
        now,
        tokenHash,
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
    const codeHash = await sha256(code);
    try {
      await batch(context.env.ACCOUNTS, [
        consumeAuthorizationRequest.bindParams({
          now,
          tokenHash,
        }),
        insertAuthorizationCode.bindParams({
          tokenHash: codeHash,
          requestHash: tokenHash,
          userId: user.id,
          clientId: request.client_id,
          redirectUri: request.redirect_uri,
          codeChallenge: request.code_challenge,
          scope,
          expiresAt:
            now +
            (request.redirect_uri === codePage(context.env.APP_ORIGIN)
              ? COPIED_CODE_MILLIS
              : AUTHORIZATION_CODE_MILLIS),
          createdAt: now,
          name: body.name || null,
        }),
      ]);
    } catch {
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
    // The reason lets the app tell its own fault from a server that can no longer check its key.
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
      tokenHash: codeHash,
    });
    if (
      !row ||
      row.consumed_at ||
      row.expires_at <= Date.now() ||
      row.client_id !== clientId ||
      row.redirect_uri !== redirectUri ||
      (await sha256(verifier)) !== row.code_challenge
    ) {
      return oauthError("invalid_grant", "Authorization code is invalid or expired");
    }
    try {
      const pair = await startGrant(context.env, {
        codeHash: row.token_hash,
        userId: row.user_id,
        clientId: row.client_id,
        scope: row.scope,
        dpopJkt,
      });
      return context.json(pair, 200, { "cache-control": "no-store", pragma: "no-cache" });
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
    if (row.revoked_at || row.replaced_by_hash) {
      await revokeFamily(context.env, row.family_id);
      return oauthError("invalid_grant", "Refresh token reuse was detected");
    }
    // A bound token renews only with its key. Without it the token is left as it is, so whoever
    // copied it cannot sign the device out either.
    if (row.dpop_jkt && row.dpop_jkt !== dpopJkt) {
      return oauthError("invalid_grant", "Refresh token is bound to another DPoP key");
    }
    let pair: TokenPair | null;
    try {
      const scope = native ? completedScope(native, row.scope, row.is_owner === 1) : row.scope;
      if (scope !== row.scope) {
        await updateRefreshTokenScope.run(context.env.ACCOUNTS, {
          scope,
          familyId: row.family_id,
          userId: row.user_id,
        });
      }
      pair = await renewGrant(context.env, {
        tokenHash: row.token_hash,
        scope,
      });
    } catch (error) {
      // The database failed, which says nothing about the token: the client keeps it and tries
      // again, while invalid_grant would sign it out.
      console.error(structuredLog("error", "oauth.renewal_failed", diagnosticError(error)));
      return oauthError("temporarily_unavailable", "The token could not be renewed now", 503);
    }
    if (!pair) {
      await revokeFamily(context.env, row.family_id);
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
  const tokenHash = await sha256(token);
  const refresh = await findRefreshTokenFamily.run(context.env.ACCOUNTS, {
    tokenHash,
  });
  if (refresh?.client_id === clientId) {
    await revokeFamily(context.env, refresh.family_id);
  }
  return context.body(null, 200, { "cache-control": "no-store" });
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
