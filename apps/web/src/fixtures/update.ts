import type { AvailableUpdate } from "#platform/client";

import { currentPreviewScenario } from "./playback.ts";

/** Returns the simulated update check result for the active scenario, or undefined when unavailable. */
export function fixtureUpdate(): AvailableUpdate | null | undefined {
  return currentPreviewScenario().appUpdate;
}
