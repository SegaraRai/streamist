import { expect, test } from "vite-plus/test";

import { isServerOlder } from "./app-update.svelte.ts";

test.each([
  ["0.5.0", "0.6.0", true],
  ["0.9.0", "0.10.0", true],
  ["0.6.0", "0.6.0", false],
  ["1.0.0", "0.6.0", false],
  ["0.6.0-beta.1", "0.6.0", true],
  ["0.7.0-beta.1", "0.6.0", false],
])("a server of %s is older than %s: %s", (server, release, older) => {
  expect(isServerOlder(server, release)).toBe(older);
});
