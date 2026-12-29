import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";

import { getGrants, getPasskeys, getPolicy, getSessions, getUsage } from "./settings.ts";

/** Debounce delay (ms) to coalesce bursts of library changes (e.g. during imports) into one refresh. */
const PAUSE_MS = 1000;

export const sessionsOf = perApp((app) => new OneAnswer(() => getSessions(app.client)));

export const grantsOf = perApp((app) => new OneAnswer(() => getGrants(app.client)));

export const passkeysOf = perApp((app) => new OneAnswer(() => getPasskeys(app.client)));

export const policyOf = perApp((app) => new OneAnswer(() => getPolicy(app.client)));

/** Cached library usage and storage statistics, invalidated when the library changes. */
export const usageOf = perApp((app) => {
  const usage = new OneAnswer(() => getUsage(app.client), {
    pause: PAUSE_MS,
  });
  app.library.follow(usage);
  return usage;
});
