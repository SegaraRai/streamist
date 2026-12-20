import type { UploadIntent } from "#lib/offline/db.ts";

import { currentPreviewScenario } from "./playback.ts";
import { fixtureUploadIntents } from "./profiles.ts";

export function seedFixtureUploadIntents(apply: (intents: UploadIntent[]) => void): void {
  const mode = currentPreviewScenario().uploads;
  apply(mode === "empty" || mode === "embedded-cue" ? [] : fixtureUploadIntents);
}

export function fixtureCanConvertLocally(): boolean {
  return Boolean(currentPreviewScenario().localConversion);
}
