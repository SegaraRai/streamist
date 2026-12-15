import { msg } from "@lingui/core/macro";

import { LocalizedError, currentLocale } from "#lib/i18n.ts";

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
