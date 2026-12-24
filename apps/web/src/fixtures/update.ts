import type { AvailableUpdate } from "#platform/client";

import { currentPreviewScenario } from "./playback.ts";

/** What the scenario's app finds when it looks for updates; undefined where it cannot look. */
export function fixtureUpdate(): AvailableUpdate | null | undefined {
  return currentPreviewScenario().appUpdate;
}
