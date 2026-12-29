import type { ClientContext } from "#lib/client-context.svelte.ts";
import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";

import { getGrants, getPasskeys, getPolicy, getSessions, getUsage } from "./settings.ts";

/** Debounce delay (ms) to coalesce bursts of library changes (e.g. during imports) into one refresh. */
const PAUSE_MS = 1000;

/** Cached answer about the account, invalidated when the account changes on any device. */
const accountAnswer = <T>(ask: (client: ClientContext) => Promise<T>) =>
  perApp((app) => {
    const answer = new OneAnswer(() => ask(app.client));
    app.account.follow(answer);
    return answer;
  });

export const sessionsOf = accountAnswer(getSessions);

export const grantsOf = accountAnswer(getGrants);

export const passkeysOf = accountAnswer(getPasskeys);

export const policyOf = accountAnswer(getPolicy);

/** Cached library usage and storage statistics, invalidated when the library or its trash changes. */
export const usageOf = perApp((app) => {
  const usage = new OneAnswer(() => getUsage(app.client), {
    pause: PAUSE_MS,
  });
  app.library.follow(usage);
  app.account.follow(usage);
  return usage;
});
