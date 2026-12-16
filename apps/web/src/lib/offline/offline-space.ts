import { msg } from "@lingui/core/macro";

import { LocalizedError, currentLocale } from "#lib/i18n.ts";

/** Reported when a download that was accepted could not finish. */
export const deviceFull = msg`This device is out of storage, so the remaining tracks were not saved offline`;
export const filesMissing = msg`Some tracks could not be saved offline because their files are not available`;

/** A size as people read it, such as "1.2 GB". */
export function formatBytes(value: number, locale: string | undefined): string {
  const large = value >= 1_000_000_000;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: large ? "gigabyte" : "megabyte",
    maximumFractionDigits: 1,
  }).format(value / (large ? 1_000_000_000 : 1_000_000));
}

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
