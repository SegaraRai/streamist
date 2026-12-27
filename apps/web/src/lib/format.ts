/** Formats a byte count in human-readable units (e.g. "1.2 GB"), clamping small non-zero sizes to 1 kB. */
export function formatBytes(value: number, locale: string | undefined): string {
  const [unit, size, maximumFractionDigits] =
    value >= 1_000_000_000
      ? (["gigabyte", 1_000_000_000, 1] as const)
      : value >= 1_000_000 || value === 0
        ? (["megabyte", 1_000_000, 1] as const)
        : (["kilobyte", 1_000, 0] as const);
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    maximumFractionDigits,
  }).format(value > 0 && value < size ? 1 : value / size);
}
