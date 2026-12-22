import { expect, it } from "vite-plus/test";

import { contextMenuFor } from "./context-menu.ts";

const element = (textField: boolean) =>
  ({ closest: (selector: string) => (textField && selector ? {} : null) }) as unknown as Element;
const selected = (text: string) => ({ isCollapsed: text === "", toString: () => text });

it("keeps the system menu on text fields, whatever is selected", () => {
  expect(contextMenuFor(element(true), selected(""))).toEqual({ kind: "system" });
  expect(contextMenuFor(element(true), selected("Signal Bloom"))).toEqual({ kind: "system" });
});

it("offers to copy selected text and shows nothing elsewhere", () => {
  expect(contextMenuFor(element(false), selected("Signal Bloom"))).toEqual({
    kind: "copy",
    text: "Signal Bloom",
  });
  expect(contextMenuFor(element(false), selected(""))).toEqual({ kind: "none" });
  expect(contextMenuFor(element(false), selected("  "))).toEqual({ kind: "none" });
  expect(contextMenuFor(null, null)).toEqual({ kind: "none" });
});
