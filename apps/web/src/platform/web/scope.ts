import type { ClientScope } from "@streamist/client/api-transport";

/** Browser pages use the origin's session account and do not encode an account scope in the URL. */
const ORIGIN_SCOPE: ClientScope = { account: null, profile: undefined, prefix: "" };

export function scopeFromPath(_pathname: string): ClientScope | null {
  return ORIGIN_SCOPE;
}

/** Browser URLs are already unscoped application paths. */
export function unscopedPath(_pathname: string): string | undefined {
  return undefined;
}
