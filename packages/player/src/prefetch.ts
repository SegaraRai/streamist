/** What phones tell of their connection; other devices and Safari do not. */
interface Connected {
  readonly connection?: {
    readonly type?: string;
  };
}

/**
 * How many tracks to fetch ahead: a few, so that music goes on through a longer loss of the
 * connection, but only the next one where data may be paid for, as a skipped track is wasted.
 */
export function prefetchCount(navigator: object): number {
  const type = (navigator as Connected).connection?.type;
  return type === undefined || type === "wifi" || type === "ethernet" ? 3 : 1;
}
