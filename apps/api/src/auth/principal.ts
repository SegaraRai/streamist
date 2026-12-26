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

/**
 * Validates a `param` for {@link defineAppHandler} so that a path which cannot name anything is not
 * found, as one whose ID does not exist, instead of being a bad request.
 */
export const orNotFound =
  <Schema extends z.ZodType>(schema: Schema) =>
  (value: unknown, context: Context) => {
    const result = schema.safeParse(value);
    return result.success ? result.data : context.notFound();
  };

/**
 * Lets a request leave its JSON body out, for a handler that validates `json` after it: an empty
 * body reads as `{}`. Any other is read as JSON whatever its content type says; the validation
 * would take a body of another type for an empty object, and drop what it asks for without a word.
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

export async function currentSessionHash(request: Request): Promise<string | null> {
  const token = readCookie(request, "streamist_session");
  return token ? sha256(token) : null;
}

/** The browser session a request's cookie names: its account, and the session's ID. */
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
  if (!row?.session_id) {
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

/** The principal of a bearer access token, or null when it is malformed, expired or revoked. */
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
  const session = await browserSession(request, env);
  return session
    ? {
        user: session.user,
        scopes: heldScopes({
          owner: session.user.owner,
          browser: true,
        }),
        clientId: null,
        credential: `session:${session.sessionId}`,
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
  // The tools of an agent send no more than the request to them had.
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
