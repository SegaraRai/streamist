import type { AvailableUpdate } from "#platform/client";

import { currentPreviewScenario } from "./playback.ts";

/** Returns the simulated update check result for the active scenario, or undefined when unavailable. */
export function fixtureUpdate(): AvailableUpdate | null | undefined {
  return currentPreviewScenario().appUpdate;
}

/** Returns whether the active scenario simulates a page from an earlier release than the server's. */
export function fixturePageOutdated(): boolean {
  return currentPreviewScenario().pageOutdated ?? false;
}
