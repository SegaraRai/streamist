/** Every rate limiting binding counts a 60-second window. */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * Per-minute request limits for each rate-limiting namespace. Read by `cloudflare.config.ts`;
 * changes take effect on the next deploy.
 */
export const RATE_LIMITS = {
  /** Sign-in, registration and invitation checks, per IP address. */
  auth: 20,
  /** OAuth, playback connections and unauthenticated MCP requests, per IP address. */
  public: 30,
  /** Failed attempts at deployment endpoints, per IP address. */
  internal: 10,
  /** Authenticated browsers/apps and (separately) upload/link signing, per credential. */
  api: 300,
  /** MCP and CLI tokens, per credential. */
  agent: 120,
  /** Media Range requests from players, per credential. */
  media: 3_000,
} as const;

/**
 * Maximum requests per account per UTC day, tracked in the account's library Durable Object.
 * Exceeding this blocks the entire account (including playback) until the next UTC day to contain
 * runaway clients or leaked credentials, so it is set well above heavy daily import usage.
 */
export const DAILY_REQUESTS = 500_000;
