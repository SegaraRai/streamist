import type { UploadIntent } from "#lib/offline/db.ts";
import type { FileOwner, FileUpload } from "#lib/upload/file-uploads.svelte.ts";

import { currentPreviewScenario } from "./playback.ts";
import { fixtureLibrary, fixtureUploadIntents } from "./profiles.ts";

export function seedFixtureUploadIntents(apply: (intents: UploadIntent[]) => void): void {
  const mode = currentPreviewScenario().uploads;
  apply(mode === "empty" || mode === "embedded-cue" ? [] : fixtureUploadIntents);
}

/** Seeds static fixture file uploads covering every upload status without performing real transfers. */
export function seedFixtureFileUploads(
  owner: FileOwner,
  apply: (uploads: FileUpload[]) => void,
): void {
  if (!currentPreviewScenario().addsFiles) {
    return;
  }
  const previews = fixtureLibrary.collections.flatMap(
    ({ artwork }) => artwork?.sources[0]?.src ?? [],
  );
  const upload = (
    kind: FileUpload["kind"],
    name: string,
    status: FileUpload["status"],
    more: Partial<FileUpload> = {},
  ): FileUpload => ({
    id: `fixture-${name}`,
    owner,
    kind,
    file: new File([], name),
    name,
    role: null,
    preview: null,
    status,
    progress: 0,
    error: null,
    retryable: false,
    checkpoint: null,
    sourceId: null,
    sourceFileId: null,
    jobId: null,
    attachmentId: null,
    ...more,
  });
  const images = [
    upload("image", "Back cover", "uploading", { progress: 0.42, preview: previews[1]! }),
    upload("image", "Obi", "processing", { preview: previews[2]! }),
    // Simulates an image format the browser cannot decode for preview.
    upload("image", "Disc label (HEIC)", "processing", { preview: "data:image/heic;base64,AA==" }),
    upload("image", "Tray card", "failed", {
      error: "Failed to fetch",
      retryable: true,
      preview: previews[3]!,
    }),
    upload("image", "Booklet page 1 (copy)", "failed", { error: "The same image is already here" }),
    upload("image", "Sticker", "queued", { preview: previews[0]! }),
  ];
  apply(
    owner.type === "album"
      ? [
          ...images,
          upload("attachment", "Booklet (600 dpi).pdf", "uploading", { progress: 0.7 }),
          upload("attachment", "rip.log", "queued"),
          upload("attachment", "Signal Bloom.flac", "failed", {
            error: "This is music. Import it instead.",
          }),
        ]
      : images,
  );
}

export function fixtureCanConvertLocally(): boolean {
  return Boolean(currentPreviewScenario().localConversion);
}
