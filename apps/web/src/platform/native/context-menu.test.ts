import { expect, it } from "vite-plus/test";

import { keepsSystemContextMenu } from "./context-menu.ts";

const element = (textField: boolean) =>
  ({ closest: (selector: string) => (textField && selector ? {} : null) }) as unknown as Element;
const selected = (text: string) => ({ isCollapsed: text === "", toString: () => text });

it("keeps the system menu on text fields and over selected text only", () => {
  expect(keepsSystemContextMenu(element(true), selected(""))).toBe(true);
  expect(keepsSystemContextMenu(element(false), selected("Signal Bloom"))).toBe(true);
  expect(keepsSystemContextMenu(element(false), selected(""))).toBe(false);
  expect(keepsSystemContextMenu(element(false), selected("  "))).toBe(false);
  expect(keepsSystemContextMenu(null, null)).toBe(false);
});
