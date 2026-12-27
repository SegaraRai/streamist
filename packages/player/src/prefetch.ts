/** Subset of the Network Information API exposed by mobile browsers (absent on desktop/Safari). */
interface Connected {
  readonly connection?: {
    readonly type?: string;
  };
}

/**
 * Returns how many upcoming tracks to prefetch: 3 on unmetered connections (wifi/ethernet or
 * unknown API) to survive brief dropouts, and 1 on metered/unknown connections to avoid wasted data.
 */
export function prefetchCount(navigator: object): number {
  const type = (navigator as Connected).connection?.type;
  return type === undefined || type === "wifi" || type === "ethernet" ? 3 : 1;
}
