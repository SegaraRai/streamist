import type { ClientContext } from "#lib/client-context.svelte.ts";

const searchKey = (client: ClientContext, userId: string) =>
  `streamist:search-history:${client.profileKey(userId)}`;
const recentKey = (client: ClientContext, userId: string) =>
  `streamist:recent-tracks:${client.profileKey(userId)}`;

function read(key: string, storage: Pick<Storage, "getItem">): string[] {
  try {
    const parsed = JSON.parse(storage.getItem(key) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

export function addHistoryItem(items: readonly string[], value: string, limit = 12): string[] {
  const normalized = value.trim();
  if (!normalized) {
    return [...items];
  }
  return [normalized, ...items.filter((item) => item !== normalized)].slice(0, limit);
}

export function searchHistory(
  client: ClientContext,
  userId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): string[] {
  return read(searchKey(client, userId), storage);
}

export function rememberSearch(
  client: ClientContext,
  query: string,
  userId: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): string[] {
  const next = addHistoryItem(read(searchKey(client, userId), storage), query);
  storage.setItem(searchKey(client, userId), JSON.stringify(next));
  return next;
}

export function removeSearch(
  client: ClientContext,
  query: string,
  userId: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): string[] {
  const next = read(searchKey(client, userId), storage).filter((item) => item !== query);
  storage.setItem(searchKey(client, userId), JSON.stringify(next));
  return next;
}

export function clearSearches(
  client: ClientContext,
  userId: string,
  storage: Pick<Storage, "setItem"> = localStorage,
): void {
  storage.setItem(searchKey(client, userId), "[]");
}

export function recentTrackIds(
  client: ClientContext,
  userId: string,
  storage: Pick<Storage, "getItem"> = localStorage,
): string[] {
  return read(recentKey(client, userId), storage);
}

export function rememberTrack(
  client: ClientContext,
  trackId: string,
  userId: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): string[] {
  const next = addHistoryItem(read(recentKey(client, userId), storage), trackId, 50);
  storage.setItem(recentKey(client, userId), JSON.stringify(next));
  return next;
}
