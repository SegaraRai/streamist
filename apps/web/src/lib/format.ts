/** A size as people read it, such as "1.2 GB". */
export function formatBytes(value: number, locale: string | undefined): string {
  const large = value >= 1_000_000_000;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: large ? "gigabyte" : "megabyte",
    maximumFractionDigits: 1,
  }).format(value / (large ? 1_000_000_000 : 1_000_000));
}
