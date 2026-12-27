// Renders `latest.json` of a GitHub Release, which the installed apps read to update themselves
// (apps/native/src-tauri/src/update.rs): src/bin/updater-manifest.ts writes it.

import { releaseTag } from "./draft.ts";

/** Values for the manifest. */
export interface UpdaterManifestInput {
  /** Repository as `owner/name`. */
  repository: string;
  /** Version of the release without a leading `v`. */
  version: string;
  /** When the release was built. */
  date: Date;
  /** File name of the Windows installer in the release. */
  installer: string;
  /** Contents of the installer's `.sig` file. */
  signature: string;
  /** File name of the Android package in the release. */
  apk: string;
}

/**
 * Renders the manifest in the format of Tauri's updater, with the Android package added.
 *
 * @param input Release values.
 * @returns The JSON text.
 */
export function renderUpdaterManifest(input: UpdaterManifestInput): string {
  const { repository, version, date, installer, apk } = input;
  const url = (file: string) =>
    `https://github.com/${repository}/releases/download/${releaseTag(version)}/${encodeURIComponent(file)}`;
  const signature = input.signature.trim();
  if (!signature) {
    throw new Error("The signature of the Windows installer is empty");
  }
  const manifest = {
    version,
    pub_date: date.toISOString(),
    platforms: {
      "windows-x86_64": {
        signature,
        url: url(installer),
      },
    },
    // Listed outside `platforms` because Tauri's updater rejects unsigned platform entries;
    // Android verifies APK signatures itself.
    android: {
      url: url(apk),
    },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
