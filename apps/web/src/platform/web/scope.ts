import type { ClientScope } from "@streamist/client/api-transport";

/** A browser page belongs to the account of its origin's session; its URL names no scope. */
const ORIGIN_SCOPE: ClientScope = { account: null, profile: undefined, prefix: "" };

export function scopeFromPath(_pathname: string): ClientScope | null {
  return ORIGIN_SCOPE;
}

/** Browser URLs are application paths already. */
export function unscopedPath(_pathname: string): string | undefined {
  return undefined;
}
