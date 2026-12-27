import { expect, it } from "vite-plus/test";

import { historyStep } from "./history-keys.ts";

const press = (key: string, held: Partial<Record<"altKey" | "ctrlKey" | "shiftKey", boolean>>) =>
  historyStep({
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...held,
  });

it("navigates back and forward on Alt+Arrow and BrowserBack/BrowserForward keys", () => {
  expect(press("ArrowLeft", { altKey: true })).toBe(-1);
  expect(press("ArrowRight", { altKey: true })).toBe(1);
  expect(press("BrowserBack", {})).toBe(-1);
  expect(press("BrowserForward", {})).toBe(1);
});

it("ignores arrow keys without Alt or with extra modifiers", () => {
  expect(press("ArrowLeft", {})).toBeNull();
  expect(press("ArrowLeft", { shiftKey: true })).toBeNull();
  expect(press("ArrowRight", { altKey: true, ctrlKey: true })).toBeNull();
  expect(press("ArrowUp", { altKey: true })).toBeNull();
});
