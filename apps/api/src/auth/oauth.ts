import {
  GrantNameSchema,
  heldScopes,
  isScope,
  isTokenScope,
  LIMITS,
  TOKEN_SCOPES,
  type TokenScope,
} from "@streamist/core";
import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { z } from "zod";

import type { Env } from "../env.ts";
import { limitByAddress } from "../ops/rate-limit.ts";
import { jsonError, randomToken, sha256 } from "../utils.ts";
import {
  isMetadataClientId,
  loopbackOnly,
  metadataClientHost,
  redirectAllowed,
  resolveClientMetadata,
  type ClientMetadata,
} from "./client-metadata.ts";
import { recordGrant } from "./grants.ts";
import { sessionUser } from "./principal.ts";
import { chosenScope, normalizedScope } from "./scopes.ts";

const ACCESS_TOKEN_SECONDS = 10 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
const AUTHORIZATION_CODE_MILLIS = 90 * 1_000;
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
  | { ok: true; client: OAuthClient }
  | { ok: false; error: string; transient: boolean };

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
    return { ok: false, error: "Unknown client", transient: false };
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

export function validRedirectUri(client: OAuthClient, value: string): boolean {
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
export function consentChoices(client: OAuthClient, requested: string) {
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
  client: OAuthClient,
  requested: string,
  chosen: readonly string[] | undefined,
): string | null {
  const { required, suggested } = consentChoices(client, requested);
  return chosenScope(requested, [...required, ...(chosen ?? suggested)]);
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

interface AuthorizationRequestRow {
  token_hash: string;
  user_id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  state: string;
  expires_at: number;
  consumed_at: number | null;
}

interface AuthorizationCodeRow {
  token_hash: string;
  request_hash: string;
  user_id: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  expires_at: number;
  consumed_at: number | null;
}

interface RefreshTokenRow {
  token_hash: string;
  family_id: string;
  generation: number;
  user_id: string;
  client_id: string;
  scope: string;
  expires_at: number;
  revoked_at: number | null;
  replaced_by_hash: string | null;
}

async function createTokenPair(
  env: Env,
  input: {
    userId: string;
    clientId: string;
    scope: string;
    familyId: string;
    generation: number;
    previousRefreshHash?: string;
    codeHash?: string;
  },
): Promise<{
  access_token: string;
  refresh_token: string;
  token_type: "Bearer";
  scope: string;
  expires_in: number;
}> {
  const accessToken = randomToken(32);
  const refreshToken = randomToken(48);
  const [accessHash, refreshHash] = await Promise.all([sha256(accessToken), sha256(refreshToken)]);
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  if (input.codeHash) {
    statements.push(
      env.ACCOUNTS.prepare(
        "UPDATE oauth_authorization_codes SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL",
      ).bind(now, input.codeHash),
      env.ACCOUNTS.prepare(recordGrant).bind(now, input.codeHash),
    );
  }
  if (input.previousRefreshHash) {
    statements.push(
      env.ACCOUNTS.prepare(
        `UPDATE oauth_refresh_tokens
            SET revoked_at = ?, replaced_by_hash = ?, used_at = ?
          WHERE token_hash = ? AND revoked_at IS NULL AND replaced_by_hash IS NULL`,
      ).bind(now, refreshHash, now, input.previousRefreshHash),
    );
  }
  statements.push(
    env.ACCOUNTS.prepare(
      `INSERT INTO oauth_refresh_tokens
        (token_hash, family_id, generation, user_id, client_id, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      refreshHash,
      input.familyId,
      input.generation,
      input.userId,
      input.clientId,
      input.scope,
      now + REFRESH_TOKEN_SECONDS * 1_000,
      now,
    ),
    env.ACCOUNTS.prepare(
      `INSERT INTO oauth_access_tokens
        (token_hash, family_id, user_id, client_id, scope, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      accessHash,
      input.familyId,
      input.userId,
      input.clientId,
      input.scope,
      now + ACCESS_TOKEN_SECONDS * 1_000,
      now,
    ),
  );
  await env.ACCOUNTS.batch(statements);
  if (!input.previousRefreshHash) {
    await revokeOldestGrants(env, input.userId);
  }
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    scope: input.scope,
    expires_in: ACCESS_TOKEN_SECONDS,
  };
}

/** Keeps an account's live grants within the ceiling by signing out the least recently used. */
async function revokeOldestGrants(env: Env, userId: string): Promise<void> {
  const { results } = await env.ACCOUNTS.prepare(
    `SELECT family_id, MAX(created_at) AS latest
       FROM oauth_refresh_tokens
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
      GROUP BY family_id
      ORDER BY latest DESC
      LIMIT -1 OFFSET ?`,
  )
    .bind(userId, Date.now(), LIMITS.signedInDevices)
    .all<{ family_id: string }>();
  for (const { family_id: familyId } of results) {
    await revokeFamily(env, familyId);
  }
}

/** Signs out a grant: revokes every token of its family. */
export async function revokeFamily(env: Env, familyId: string): Promise<void> {
  const now = Date.now();
  await env.ACCOUNTS.batch([
    env.ACCOUNTS.prepare(
      "UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
    ).bind(now, familyId),
    env.ACCOUNTS.prepare(
      "UPDATE oauth_access_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?",
    ).bind(now, familyId),
  ]);
}

export const oauth = new Hono<{ Bindings: Env }>();

const defineOAuthHandler = createFactory<{ Bindings: Env }>().defineHandler;

const limitOAuth = limitByAddress("RATE_LIMIT_PUBLIC", "oauth");

oauth.get("/authorize", limitOAuth, async (context) => {
  const query = context.req.query();
  const native = clientById(query.client_id ?? null);
  const isMetadata = !native && isMetadataClientId(query.client_id, context.env.APP_ORIGIN);
  if (!native && !isMetadata) {
    return oauthError("invalid_request", "Unknown client or redirect URI");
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
    return oauthError("invalid_client", resolved.error);
  }
  const { client } = resolved;
  const redirectUri = query.redirect_uri ?? "";
  if (!validRedirectUri(client, redirectUri)) {
    return oauthError("invalid_request", "Unknown client or redirect URI");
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
    return oauthError("invalid_target", "Invalid OAuth resource");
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
  const requestToken = randomToken();
  const requestHash = await sha256(requestToken);
  const now = Date.now();
  await context.env.ACCOUNTS.prepare(
    `INSERT INTO oauth_authorization_requests
      (token_hash, user_id, client_id, redirect_uri, code_challenge, scope, state, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      requestHash,
      user.id,
      client.id,
      redirectUri,
      query.code_challenge,
      scopeForAccount(scope, user.owner),
      query.state,
      now + AUTHORIZATION_REQUEST_MILLIS,
      now,
    )
    .run();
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
  const request = await context.env.ACCOUNTS.prepare(
    `SELECT token_hash, user_id, client_id, redirect_uri, code_challenge, scope, state,
            expires_at, consumed_at
       FROM oauth_authorization_requests
      WHERE token_hash = ? AND user_id = ? AND expires_at > ? AND consumed_at IS NULL`,
  )
    .bind(tokenHash, user.id, Date.now())
    .first<AuthorizationRequestRow>();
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
      scope: request.scope,
      ...consentChoices(client, request.scope),
    },
  });
});

const AuthorizationDecisionRequestSchema = z.object({
  accept: z.boolean().optional(),
  scopes: z.array(z.string()).optional(),
  name: z.string().nullable().optional(),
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
    const request = await context.env.ACCOUNTS.prepare(
      `SELECT token_hash, user_id, client_id, redirect_uri, code_challenge, scope, state,
              expires_at, consumed_at
         FROM oauth_authorization_requests
        WHERE token_hash = ? AND user_id = ? AND expires_at > ? AND consumed_at IS NULL`,
    )
      .bind(tokenHash, user.id, Date.now())
      .first<AuthorizationRequestRow>();
    if (!request) {
      return jsonError("Authorization request expired", 404);
    }
    const body = json;
    const now = Date.now();
    if (!body.accept) {
      await context.env.ACCOUNTS.prepare(
        "UPDATE oauth_authorization_requests SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL",
      )
        .bind(now, tokenHash)
        .run();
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
    // An empty name leaves the grant under the client's own name.
    const named =
      body.name === undefined || body.name === null || !body.name.trim()
        ? null
        : GrantNameSchema.safeParse(body.name);
    if (named && !named.success) {
      return jsonError("Invalid name", 400);
    }
    const code = randomToken();
    const codeHash = await sha256(code);
    try {
      await context.env.ACCOUNTS.batch([
        context.env.ACCOUNTS.prepare(
          "UPDATE oauth_authorization_requests SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL",
        ).bind(now, tokenHash),
        context.env.ACCOUNTS.prepare(
          `INSERT INTO oauth_authorization_codes
            (token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
             expires_at, created_at, name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          codeHash,
          tokenHash,
          user.id,
          request.client_id,
          request.redirect_uri,
          request.code_challenge,
          scope,
          now + AUTHORIZATION_CODE_MILLIS,
          now,
          named?.data ?? null,
        ),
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

  if (grantType === "authorization_code") {
    const code = body.get("code");
    const verifier = body.get("code_verifier");
    const redirectUri = body.get("redirect_uri");
    if (
      !code ||
      !verifier ||
      !/^[A-Za-z0-9._~-]{43,128}$/u.test(verifier) ||
      !redirectUri ||
      (native && !validRedirectUri(native, redirectUri))
    ) {
      return oauthError("invalid_request", "Code, verifier, and redirect URI are required");
    }
    const codeHash = await sha256(code);
    const row = await context.env.ACCOUNTS.prepare(
      `SELECT token_hash, request_hash, user_id, client_id, redirect_uri, code_challenge, scope,
              expires_at, consumed_at
         FROM oauth_authorization_codes WHERE token_hash = ?`,
    )
      .bind(codeHash)
      .first<AuthorizationCodeRow>();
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
      const pair = await createTokenPair(context.env, {
        userId: row.user_id,
        clientId: row.client_id,
        scope: row.scope,
        familyId: row.token_hash,
        generation: 0,
        codeHash: row.token_hash,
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
    const row = await context.env.ACCOUNTS.prepare(
      `SELECT token_hash, family_id, generation, user_id, client_id, scope, expires_at,
              revoked_at, replaced_by_hash
         FROM oauth_refresh_tokens WHERE token_hash = ?`,
    )
      .bind(tokenHash)
      .first<RefreshTokenRow>();
    if (!row || row.client_id !== clientId || row.expires_at <= Date.now()) {
      return oauthError("invalid_grant", "Refresh token is invalid or expired");
    }
    if (row.revoked_at || row.replaced_by_hash) {
      await revokeFamily(context.env, row.family_id);
      return oauthError("invalid_grant", "Refresh token reuse was detected");
    }
    try {
      const pair = await createTokenPair(context.env, {
        userId: row.user_id,
        clientId: row.client_id,
        scope: row.scope,
        familyId: row.family_id,
        generation: row.generation + 1,
        previousRefreshHash: row.token_hash,
      });
      return context.json(pair, 200, { "cache-control": "no-store", pragma: "no-cache" });
    } catch {
      await revokeFamily(context.env, row.family_id);
      return oauthError("invalid_grant", "Concurrent refresh token use was detected");
    }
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
  const refresh = await context.env.ACCOUNTS.prepare(
    "SELECT family_id, client_id FROM oauth_refresh_tokens WHERE token_hash = ?",
  )
    .bind(tokenHash)
    .first<{ family_id: string; client_id: string }>();
  if (refresh?.client_id === clientId) {
    await revokeFamily(context.env, refresh.family_id);
  }
  return context.body(null, 200, { "cache-control": "no-store" });
});

export function oauthAuthorizationServerMetadata(appOrigin: string): Record<string, unknown> {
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
    scopes_supported: [...TOKEN_SCOPES, "offline_access"],
  };
}
