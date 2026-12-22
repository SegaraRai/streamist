import { describe, expect, it } from "vite-plus/test";

import { ClientContext } from "../client-context.svelte";
import { addHistoryItem, rememberSearch, searchHistory } from "./history.ts";

const client = new ClientContext({ account: null, profile: undefined, prefix: "" });

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
}

describe("local activity history", () => {
  it("deduplicates and moves an existing item to the front", () => {
    expect(addHistoryItem(["album", "artist", "track"], "artist")).toEqual([
      "artist",
      "album",
      "track",
    ]);
  });

  it("trims input and enforces the requested limit", () => {
    expect(addHistoryItem(["b", "c"], "  a ", 2)).toEqual(["a", "b"]);
  });

  it("round-trips search history through storage", () => {
    const storage = memoryStorage();
    rememberSearch(client, "Ambient", "user-a", storage);
    rememberSearch(client, "Jazz", "user-a", storage);
    expect(searchHistory(client, "user-a", storage)).toEqual(["Jazz", "Ambient"]);
    expect(searchHistory(client, "user-b", storage)).toEqual([]);
  });

  it("recovers from invalid persisted JSON", () => {
    expect(searchHistory(client, "user-a", { getItem: () => "broken" })).toEqual([]);
  });
});
