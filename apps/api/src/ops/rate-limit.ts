import { RATE_LIMITED } from "@streamist/core/limits";
import type { Context } from "hono";
import { defineMiddleware } from "hono/handler";

import type { AppEnv, Principal } from "../auth/principal.ts";
import type { Env } from "../env.ts";
import { structuredLog } from "./observability.ts";
import { DAILY_REQUESTS, RATE_LIMIT_PERIOD_SECONDS } from "./rate-limits.config.ts";

/*
 * Rate limits keep a leaked credential or a runaway client from exhausting the instance. Each
 * binding has its own window (see cloudflare.config.ts); a key names who is counted. Limits are
 * the same for every account: they protect the instance, they are not plans.
 */

export type RateLimitBinding =
  /** Sign-in, registration and invitation checks, per IP: 20 a minute. */
  | "RATE_LIMIT_AUTH"
  /** OAuth, playback connections and MCP without a token, per IP: 30 a minute. */
  | "RATE_LIMIT_PUBLIC"
  /** Failed attempts at the deployment endpoints, per IP: 10 a minute. */
  | "RATE_LIMIT_INTERNAL"
  /** Signed-in browsers and apps, and upload or link signing, per credential: 300 a minute. */
  | "RATE_LIMIT_API"
  /** MCP and CLI tokens, per credential: 120 a minute. */
  | "RATE_LIMIT_AGENT"
  /** Media, which players read in many Range requests, per credential: 3,000 a minute. */
  | "RATE_LIMIT_MEDIA";

/** Requests the MCP endpoint dispatches to the API for its tools: counted once, at `/mcp`. */
const internalRequests = new WeakSet<Request>();

export function markInternalRequest(request: Request): Request {
  internalRequests.add(request);
  return request;
}

/** Whether the MCP endpoint made the request, which checked the one it answers. */
export function isInternalRequest(request: Request): boolean {
  return internalRequests.has(request);
}

/**
 * Bits of an IPv6 address that name one subscriber. A line gets anything from a /64 to a /48, so
 * counting by a smaller prefix would let one client rotate addresses past its limit.
 */
const IPV6_PREFIX_BITS = 48;

/**
 * Who an unauthenticated request is counted as: an IPv4 address as is, since NAT already puts
 * many people behind one, and an IPv6 address by its subscriber prefix.
 */
export function clientAddress(request: Request): string {
  const address = request.headers.get("cf-connecting-ip")?.trim().toLowerCase();
  if (!address) {
    return "unknown";
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(address);
  if (mapped) {
    return mapped[1]!;
  }
  if (!address.includes(":")) {
    return address;
  }
  const groups = ipv6Groups(address);
  if (!groups) {
    return address;
  }
  const kept = Math.floor(IPV6_PREFIX_BITS / 16);
  const partial = IPV6_PREFIX_BITS % 16;
  const prefix = groups.slice(0, kept);
  if (partial) {
    prefix.push(groups[kept]! & (0xffff << (16 - partial)) & 0xffff);
  }
  return `${prefix.map((group) => group.toString(16)).join(":")}::/${String(IPV6_PREFIX_BITS)}`;
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(address: string): number[] | null {
  const [head = "", tail, extra] = address.split("::");
  if (extra !== undefined) {
    return null;
  }
  const parse = (part: string) => (part ? part.split(":") : []);
  const left = parse(head);
  const right = parse(tail ?? "");
  const missing = 8 - left.length - right.length;
  if (tail === undefined ? missing !== 0 : missing < 1) {
    return null;
  }
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...right];
  if (!groups.every((group) => /^[0-9a-f]{1,4}$/u.test(group))) {
    return null;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}

/** Counts one request under the key; true while the key is within its limit. */
export async function withinRateLimit(
  env: Env,
  binding: RateLimitBinding,
  key: string,
): Promise<boolean> {
  // Local development and tests run without rate limiting namespaces.
  const limiter = env[binding];
  if (!limiter) {
    return true;
  }
  const { success } = await limiter.limit({ key });
  return success;
}

export function rateLimitedResponse(retryAfterSeconds = RATE_LIMIT_PERIOD_SECONDS): Response {
  return Response.json(
    {
      error: {
        message: "Too many requests. Try again shortly.",
        status: 429,
        code: RATE_LIMITED,
      },
    },
    {
      status: 429,
      headers: {
        "retry-after": String(retryAfterSeconds),
        "cache-control": "no-store",
      },
    },
  );
}

function logRefusal(request: Request, binding: RateLimitBinding): void {
  console.warn(
    structuredLog("warn", "request.rate_limited", {
      operation: `${request.method} ${new URL(request.url).pathname}`,
      errorCode: binding,
    }),
  );
}

/** Limits a route that needs no sign-in by the caller's address. */
export function limitByAddress<E extends { Bindings: Env } = { Bindings: Env }>(
  binding: RateLimitBinding,
  group: string,
) {
  return defineMiddleware<E>(async (context, next) => {
    if (
      !(await withinRateLimit(context.env, binding, `${group}:${clientAddress(context.req.raw)}`))
    ) {
      logRefusal(context.req.raw, binding);
      return rateLimitedResponse();
    }
    await next();
    return undefined;
  });
}

/** Addresses temporarily blocked in this isolate after repeated failed auth attempts. */
const blockedUnauthenticated = new Map<string, number>();
const MAX_BLOCKED_ADDRESSES = 1_000;

/**
 * Refuses an address that already exceeded the failed-authentication limit before any credential
 * lookup touches D1.
 */
export function unauthenticatedBlocked(env: Env, request: Request): Response | null {
  if (!env.RATE_LIMIT_PUBLIC) {
    return null;
  }
  const address = clientAddress(request);
  const until = blockedUnauthenticated.get(address);
  if (until === undefined) {
    return null;
  }
  const remaining = until - Date.now();
  if (remaining <= 0) {
    blockedUnauthenticated.delete(address);
    return null;
  }
  return rateLimitedResponse(Math.ceil(remaining / 1_000));
}

/**
 * Counts a failed authentication attempt against the caller's address; past the limit, blocks the
 * address in this isolate for one window so floods cannot keep hitting D1.
 */
export async function recordUnauthenticatedFailure(
  env: Env,
  request: Request,
): Promise<Response | null> {
  if (!env.RATE_LIMIT_PUBLIC) {
    return null;
  }
  const address = clientAddress(request);
  if (await withinRateLimit(env, "RATE_LIMIT_PUBLIC", `unauth:${address}`)) {
    return null;
  }
  const now = Date.now();
  if (blockedUnauthenticated.size >= MAX_BLOCKED_ADDRESSES) {
    for (const [key, expiresAt] of blockedUnauthenticated) {
      if (expiresAt <= now) {
        blockedUnauthenticated.delete(key);
      }
    }
    if (blockedUnauthenticated.size >= MAX_BLOCKED_ADDRESSES) {
      const oldest = blockedUnauthenticated.keys().next().value;
      if (oldest !== undefined) {
        blockedUnauthenticated.delete(oldest);
      }
    }
  }
  blockedUnauthenticated.set(address, now + RATE_LIMIT_PERIOD_SECONDS * 1_000);
  logRefusal(request, "RATE_LIMIT_PUBLIC");
  return rateLimitedResponse();
}

// Clients that name themselves by a metadata document URL are MCP clients too.
const isAgentClient = (clientId: string) =>
  clientId === "streamist-mcp-http" ||
  clientId === "streamist-cli" ||
  clientId.startsWith("https://");

/** Who a signed-in request is counted as: each browser session and each app or token apart. */
export function credentialKey(principal: Principal): string {
  return principal.credential;
}

/**
 * Counts a signed-in request against its credential: media apart from the rest, and MCP and CLI
 * tokens more tightly than browsers and apps. Requests the MCP endpoint dispatches for its tools
 * were counted at `/mcp`.
 */
export async function limitPrincipal(
  context: Context<AppEnv>,
  principal: Principal,
): Promise<Response | null> {
  if (isInternalRequest(context.req.raw)) {
    return null;
  }
  const media = context.req.path.startsWith("/media/");
  const binding: RateLimitBinding = media
    ? "RATE_LIMIT_MEDIA"
    : principal.clientId && isAgentClient(principal.clientId)
      ? "RATE_LIMIT_AGENT"
      : "RATE_LIMIT_API";
  if (!(await withinRateLimit(context.env, binding, credentialKey(principal)))) {
    logRefusal(context.req.raw, binding);
    return rateLimitedResponse();
  }
  return null;
}

/** Accounts that passed the daily ceiling, as this isolate learned it, with the day. */
const overDailyCeiling = new Map<string, string>();

/**
 * Applies the daily ceiling. The count runs after the response, so it adds no latency: an isolate
 * learns an account is over from its own count and refuses it for the rest of the day.
 */
export function limitDaily(context: Context<AppEnv>, principal: Principal): Response | null {
  if (isInternalRequest(context.req.raw)) {
    return null;
  }
  const day = new Date().toISOString().slice(0, 10);
  const userId = principal.user.id;
  if (overDailyCeiling.get(userId) === day) {
    return rateLimitedResponse(secondsUntilTomorrow());
  }
  let waitUntil: ExecutionContext["waitUntil"];
  try {
    waitUntil = context.executionCtx.waitUntil.bind(context.executionCtx);
  } catch {
    // Requests made in-process, such as in tests, have no execution context to count in.
    return null;
  }
  const library = context.env.LIBRARIES.getByName(principal.user.durableObjectName);
  waitUntil(
    library.countRequest(day).then(
      (count) => {
        if (count > DAILY_REQUESTS) {
          overDailyCeiling.set(userId, day);
          if (count === DAILY_REQUESTS + 1) {
            console.warn(
              structuredLog("warn", "request.daily_ceiling", {
                userId,
                errorCode: RATE_LIMITED,
              }),
            );
          }
        }
      },
      () => {},
    ),
  );
  return null;
}

function secondsUntilTomorrow(): number {
  const now = new Date();
  const tomorrow = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.ceil((tomorrow - now.getTime()) / 1_000);
}

/**
 * Limits signing uploads and download links apart from the credential's other requests, since a
 * large import signs many of them.
 */
export const limitSigning = defineMiddleware<AppEnv>(async (context, next) => {
  const principal = context.get("principal");
  if (
    !isInternalRequest(context.req.raw) &&
    !(await withinRateLimit(context.env, "RATE_LIMIT_API", `sign:${principal.credential}`))
  ) {
    logRefusal(context.req.raw, "RATE_LIMIT_API");
    return rateLimitedResponse();
  }
  await next();
  return undefined;
});
