import type { UploadIntent } from "#lib/offline/db.ts";

import { fixtureUploadIntents } from "./profiles.ts";

export function seedFixtureUploadIntents(apply: (intents: UploadIntent[]) => void): void {
  apply(fixtureUploadIntents);
}
