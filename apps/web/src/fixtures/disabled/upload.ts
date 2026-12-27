import type { UploadIntent } from "#lib/offline/db.ts";
import type { FileOwner, FileUpload } from "#lib/upload/file-uploads.svelte.ts";

export function seedFixtureUploadIntents(_apply: (intents: UploadIntent[]) => void): void {
  // Product builds never seed fixture upload intents.
}

export function seedFixtureFileUploads(
  _owner: FileOwner,
  _apply: (uploads: FileUpload[]) => void,
): void {
  // Product builds never seed fixture uploads.
}

export function fixtureCanConvertLocally(): boolean {
  return false;
}
