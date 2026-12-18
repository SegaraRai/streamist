import { heldScopes, SCOPE_POLICIES, type Scope } from "@streamist/core";
import { createFactory } from "hono/factory";
import { defineMiddleware } from "hono/handler";

import type { Env, SessionUser } from "../env.ts";
import type { OperationContext } from "../ops/observability.ts";
import {
  limitDaily,
  limitPrincipal,
  recordUnauthenticatedFailure,
  unauthenticatedBlocked,
} from "../ops/rate-limit.ts";
import { jsonError, sha256 } from "../utils.ts";
import { grantedScopes } from "./scopes.ts";

const SESSION_TOUCH_MILLIS = 15 * 60 * 1_000;

/** Who is calling: an account, and what this request may do with it. */
export interface Principal {
  user: SessionUser;
  scopes: ReadonlySet<Scope>;
  /** The OAuth client of a bearer token; null for a browser session. */
  clientId: string | null;
  /** Names the credential, for rate limiting: a browser session, or an app's grant. */
  credential: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    operation: OperationContext;
    principal: Principal;
  };
};

export const defineAppHandler = createFactory<AppEnv>().defineHandler;

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  locale: string;
  created_at: number;
  updated_at: number;
  durable_object_name: string;
  is_owner: number;
}

const userColumns = `users.id, users.username, users.display_name, users.locale,
  users.created_at, users.updated_at, users.durable_object_name, users.is_owner`;

function userFromRow(row: UserRow): SessionUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    locale: row.locale,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    durableObjectName: row.durable_object_name,
    owner: row.is_owner === 1,
  };
}

export function readCookie(request: Request, name: string): string | undefined {
  const cookie = request.headers.get("cookie");
  return cookie
    ?.split(";")
    .map((part) => part.trim().split("=", 2))
    .find(([key]) => key === name)?.[1];
}

export async function currentSessionHash(request: Request): Promise<string | null> {
  const token = readCookie(request, "streamist_session");
  return token ? sha256(token) : null;
}

export async function sessionUser(request: Request, env: Env): Promise<SessionUser | null> {
  const token = readCookie(request, "streamist_session");
  if (!token) {
    return null;
  }
  const tokenHash = await sha256(token);
  const now = Date.now();
  const row = await env.ACCOUNTS.prepare(
    `SELECT ${userColumns}, sessions.last_seen_at
       FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
  )
    .bind(tokenHash, now)
    .first<UserRow & { last_seen_at: number }>();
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
  return userFromRow(row);
}

/** The principal of a bearer access token, or null when it is malformed, expired or revoked. */
export async function tokenPrincipal(request: Request, env: Env): Promise<Principal | null> {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.get("authorization") ?? "");
  if (!match?.[1]) {
    return null;
  }
  const row = await env.ACCOUNTS.prepare(
    `SELECT ${userColumns}, oauth_access_tokens.scope, oauth_access_tokens.client_id,
            oauth_access_tokens.family_id
       FROM oauth_access_tokens
       JOIN users ON users.id = oauth_access_tokens.user_id
      WHERE oauth_access_tokens.token_hash = ?
        AND oauth_access_tokens.expires_at > ?
        AND oauth_access_tokens.revoked_at IS NULL`,
  )
    .bind(await sha256(match[1]), Date.now())
    .first<UserRow & { scope: string; client_id: string; family_id: string }>();
  if (!row) {
    return null;
  }
  const user = userFromRow(row);
  return {
    user,
    scopes: grantedScopes(row.scope, user.owner),
    clientId: row.client_id,
    credential: `grant:${row.family_id}`,
  };
}

/**
 * A request with an Authorization header is judged by its token alone, so a stale token never
 * falls back to a cookie; anything else needs a browser session.
 */
export async function requestPrincipal(request: Request, env: Env): Promise<Principal | null> {
  if (request.headers.has("authorization")) {
    return tokenPrincipal(request, env);
  }
  const user = await sessionUser(request, env);
  const session = user && (await currentSessionHash(request));
  return user && session
    ? {
        user,
        scopes: heldScopes({ owner: user.owner, browser: true }),
        clientId: null,
        credential: `session:${session}`,
      }
    : null;
}

export const authenticate = defineMiddleware<AppEnv>(async (context, next) => {
  const blocked = unauthenticatedBlocked(context.env, context.req.raw);
  if (blocked) {
    return blocked;
  }
  const principal = await requestPrincipal(context.req.raw, context.env);
  if (!principal) {
    return (
      (await recordUnauthenticatedFailure(context.env, context.req.raw)) ??
      jsonError("Authentication required", 401)
    );
  }
  const limited = limitDaily(context, principal) ?? (await limitPrincipal(context, principal));
  if (limited) {
    return limited;
  }
  context.set("principal", principal);
  await next();
  return undefined;
});

const scopeChecks = new WeakSet<object>();

/**
 * Refuses the request unless the principal holds the scope. Every authenticated route has one.
 * The refusal names the scope only when authorizing again could grant it.
 */
export function requireScope(scope: Scope) {
  const check = defineMiddleware<AppEnv>(async (context, next) => {
    const { principal } = context.var;
    if (!principal.scopes.has(scope)) {
      const policy = SCOPE_POLICIES[scope];
      if (policy.role === "owner" && !principal.user.owner) {
        return jsonError("Only the instance owner may do this", 403);
      }
      if (!policy.tokens) {
        return jsonError("Do this in a browser signed in to Streamist", 403);
      }
      const response = jsonError(`This route requires the ${scope} scope`, 403);
      response.headers.set(
        "www-authenticate",
        `Bearer error="insufficient_scope", scope="${scope}"`,
      );
      return response;
    }
    await next();
    return undefined;
  });
  scopeChecks.add(check);
  return check;
}

/** Lets any authenticated principal through: the route only tells it who it signs in as. */
export const requireIdentity = defineMiddleware<AppEnv>(async (_context, next) => {
  await next();
  return undefined;
});
scopeChecks.add(requireIdentity);

export function isScopeCheck(handler: unknown): boolean {
  return typeof handler === "function" && scopeChecks.has(handler);
}
