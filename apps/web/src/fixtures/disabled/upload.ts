import type { UploadIntent } from "#lib/offline/db.ts";

export function seedFixtureUploadIntents(_apply: (intents: UploadIntent[]) => void): void {
  // Product builds never seed fixture upload intents.
}
