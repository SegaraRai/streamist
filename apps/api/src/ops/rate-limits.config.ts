/** Every rate limiting binding counts a 60-second window. */
export const RATE_LIMIT_PERIOD_SECONDS = 60;

/**
 * Requests a minute that each rate limiting namespace allows a key. The Worker config reads this;
 * a change takes effect on the next deploy.
 */
export const RATE_LIMITS = {
  /** Sign-in, registration and invitation checks, per address. */
  auth: 20,
  /** OAuth, playback connections and MCP without a token, per address. */
  public: 30,
  /** Failed attempts at the deployment endpoints, per address. */
  internal: 10,
  /** Signed-in browsers and apps, and upload or link signing apart, per credential. */
  api: 300,
  /** MCP and CLI tokens, per credential. */
  agent: 120,
  /** Media, which players read in many Range requests, per credential. */
  media: 3_000,
} as const;

/**
 * Requests one account may make in a UTC day, counted in its library. Past it, a runaway
 * client or leaked credential is refused until the next day, and with it the whole account, its
 * playback too. So it is far above a day of importing with several pages open, which takes tens of
 * thousands.
 */
export const DAILY_REQUESTS = 500_000;
