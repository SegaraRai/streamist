import { ACCOUNT_CHANGED, USER_HEADER } from "@streamist/core/primitives";
import { heldScopes, SCOPE_POLICIES, type Scope } from "@streamist/core/scopes";
import type { Context } from "hono";
import { createFactory } from "hono/factory";
import { defineMiddleware } from "hono/handler";
import type { z } from "zod";

import findSessionUser from "../accounts-db/auth/find-session-user.sql";
import findTokenPrincipal from "../accounts-db/auth/find-token-principal.sql";
import touchSession from "../accounts-db/auth/touch-session.sql";
import type { Env, SessionUser } from "../env.ts";
import { refuseLargeBody } from "../ops/body-limit.ts";
import type { OperationContext } from "../ops/observability.ts";
import {
  isInternalRequest,
  limitDaily,
  limitPrincipal,
  recordUnauthenticatedFailure,
  unauthenticatedBlocked,
} from "../ops/rate-limit.ts";
import { jsonError, sha256 } from "../utils.ts";
import { grantedScopes } from "./scopes.ts";
import { grantCredential, sessionCredential } from "./signin-order.ts";

const SESSION_TOUCH_MILLIS = 15 * 60 * 1_000;

/** Authenticated caller identity and authorized scopes for a request. */
export interface Principal {
  user: SessionUser;
  scopes: ReadonlySet<Scope>;
  /** OAuth client ID for bearer tokens, or null for browser sessions. */
  clientId: string | null;
  /** Rate-limit key identifying the credential (browser session or OAuth grant). */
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

/**
 * Validates a route `param` for {@link defineAppHandler} and returns 404 (rather than 400) when
 * the ID format is invalid, matching the response for a nonexistent resource.
 */
export const orNotFound =
  <Schema extends z.ZodType>(schema: Schema) =>
  (value: unknown, context: Context) => {
    const result = schema.safeParse(value);
    return result.success ? result.data : context.notFound();
  };

/**
 * Middleware allowing an omitted or empty JSON body before a `json`-validated handler: an empty
 * body is normalized to `{}`. Non-empty bodies are always parsed as JSON regardless of
 * Content-Type, preventing validation from silently treating non-JSON payloads as empty objects.
 */
export const optionalJsonBody = defineMiddleware<AppEnv>(async ({ req }, next) => {
  const text = await req.text();
  const headers = new Headers(req.raw.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  req.raw = new Request(req.raw.url, {
    method: req.raw.method,
    headers,
    body: text.trim() || "{}",
  });
  req.bodyCache = {};
  await next();
  return undefined;
});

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

/** Resolves the browser session from the request's session cookie, returning its user and session ID. */
async function browserSession(
  request: Request,
  env: Env,
): Promise<{
  user: SessionUser;
  sessionId: string;
} | null> {
  const token = readCookie(request, "streamist_session");
  if (!token) {
    return null;
  }
  const tokenHash = await sha256(token);
  const now = Date.now();
  const row = await findSessionUser.run(env.ACCOUNTS, {
    tokenHash,
    now,
  });
  if (!row) {
    return null;
  }
  if (row.last_seen_at < now - SESSION_TOUCH_MILLIS) {
    await touchSession.run(env.ACCOUNTS, {
      now,
      tokenHash,
      cutoff: now - SESSION_TOUCH_MILLIS,
    });
  }
  // A bound session's cookie changes every few minutes; its ID does not.
  return {
    user: userFromRow(row),
    sessionId: row.session_id,
  };
}

export async function sessionUser(request: Request, env: Env): Promise<SessionUser | null> {
  return (await browserSession(request, env))?.user ?? null;
}

/** Resolves the principal for a bearer access token, or returns null if malformed, expired, or revoked. */
export async function tokenPrincipal(request: Request, env: Env): Promise<Principal | null> {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.get("authorization") ?? "");
  if (!match?.[1]) {
    return null;
  }
  const row = await findTokenPrincipal.run(env.ACCOUNTS, {
    tokenHash: await sha256(match[1]),
    now: Date.now(),
  });
  if (!row) {
    return null;
  }
  const user = userFromRow(row);
  return {
    user,
    scopes: grantedScopes(row.scope, user.owner),
    clientId: row.client_id,
    credential: grantCredential(row.grant_id),
  };
}

/**
 * Resolves the request principal. Requests with an Authorization header are authenticated solely
 * by bearer token (never falling back to a cookie); all other requests require a browser session.
 */
export async function requestPrincipal(request: Request, env: Env): Promise<Principal | null> {
  if (request.headers.has("authorization")) {
    return tokenPrincipal(request, env);
  }
  const session = await browserSession(request, env);
  return session
    ? {
        user: session.user,
        scopes: heldScopes({
          owner: session.user.owner,
          browser: true,
        }),
        clientId: null,
        credential: sessionCredential(session.sessionId),
      }
    : null;
}

/**
 * Refuses a request of a page that was opened as another user than `user`, so that what it still
 * holds, such as unsent plays and uploads, cannot end up in the account that is signed in now.
 */
export function refuseOtherUser(request: Request, user: SessionUser): Response | null {
  const expected = request.headers.get(USER_HEADER);
  if (expected !== null && expected !== user.id) {
    return jsonError("This browser is signed in to another account now", 409, ACCOUNT_CHANGED);
  }
  return null;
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
  const otherUser = refuseOtherUser(context.req.raw, principal.user);
  if (otherUser) {
    return otherUser;
  }
  const limited = limitDaily(context, principal) ?? (await limitPrincipal(context, principal));
  if (limited) {
    return limited;
  }
  // Internal MCP tool dispatches already passed the body limit on the outer `/mcp` request.
  const refused = isInternalRequest(context.req.raw) ? null : await refuseLargeBody(context);
  if (refused) {
    return refused;
  }
  context.set("principal", principal);
  await next();
  return undefined;
});

const scopeChecks = new WeakSet<object>();

/**
 * Middleware requiring `scope` on every authenticated route. Includes `WWW-Authenticate` with the
 * missing scope only when re-authorization could grant it.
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

/** Allows any authenticated principal; used for identity-only routes that return the current user. */
export const requireIdentity = defineMiddleware<AppEnv>(async (_context, next) => {
  await next();
  return undefined;
});
scopeChecks.add(requireIdentity);

export function isScopeCheck(handler: unknown): boolean {
  return typeof handler === "function" && scopeChecks.has(handler);
}
