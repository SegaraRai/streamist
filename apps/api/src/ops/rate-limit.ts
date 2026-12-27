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

/** Tracks internal API requests dispatched by the MCP endpoint (already counted at `/mcp`). */
const internalRequests = new WeakSet<Request>();

export function markInternalRequest(request: Request): Request {
  internalRequests.add(request);
  return request;
}

/** Returns whether `request` was dispatched internally by the MCP endpoint. */
export function isInternalRequest(request: Request): boolean {
  return internalRequests.has(request);
}

/**
 * IPv6 prefix length used to identify a single subscriber. ISPs typically assign /64 to /48, so
 * a narrower prefix would allow rotating addresses to bypass rate limits.
 */
const IPV6_PREFIX_BITS = 48;

/**
 * Extracts the rate-limit key for an unauthenticated request: full IPv4 address (since NAT already
 * shares one address across users) or `/48` prefix for IPv6.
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

/** Parses an IPv6 address into eight 16-bit groups, or returns null if invalid. */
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

/** Increments the rate limit counter for `key` and returns true if within the limit. */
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

/** Middleware that rate-limits an unauthenticated route by client IP address. */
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

// Clients identified by a metadata document URL are also treated as MCP clients.
const isAgentClient = (clientId: string) =>
  clientId === "streamist-mcp-http" ||
  clientId === "streamist-cli" ||
  clientId.startsWith("https://");

/** Returns the per-credential rate-limit key (distinct per browser session or OAuth grant). */
export function credentialKey(principal: Principal): string {
  return principal.credential;
}

/**
 * Rate-limits an authenticated request by credential: media uses a separate high-limit bucket,
 * while MCP and CLI tokens use a tighter bucket than browsers and native apps. Internal MCP tool
 * dispatches are skipped because they were counted at `/mcp`.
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

/** Per-isolate cache of account IDs that have exceeded `DAILY_REQUESTS`, mapped to UTC date (`YYYY-MM-DD`). */
const overDailyCeiling = new Map<string, string>();

/**
 * Enforces the daily per-account request ceiling. Counting runs in `waitUntil` after the response
 * to avoid added latency; once an isolate observes the ceiling exceeded, it rejects further
 * requests from that account until the next UTC day.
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
 * Rate-limits upload and archive link signing separately from general API requests because large
 * imports sign many URLs.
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
