import { msg } from "@lingui/core/macro";

import { formatBytes } from "#lib/format.ts";
import { LocalizedError, currentLocale } from "#lib/i18n.ts";

/** Error messages reported when a queued offline download fails to complete. */
export const deviceFull = msg`This device is out of storage, so the remaining tracks were not saved offline`;
export const filesMissing = msg`Some tracks could not be saved offline because their files are not available`;

export function notEnoughStorage(needed: number, free: number): LocalizedError {
  const locale = currentLocale();
  const neededSize = formatBytes(needed, locale);
  const freeSize = formatBytes(free, locale);
  return new LocalizedError(
    msg`Not enough space to save offline: ${neededSize} needed, ${freeSize} available`,
  );
}

export function folderUnavailable(): LocalizedError {
  return new LocalizedError(
    msg`The folder for saved music cannot be reached. Connect its drive, or choose another folder in Settings.`,
  );
}
