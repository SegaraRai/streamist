import { describe, expect, it } from "vite-plus/test";

import { shortcutFor } from "./shortcuts.ts";

const press = (key: string, modifiers: Partial<Parameters<typeof shortcutFor>[0]> = {}) =>
  shortcutFor({
    key,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    ...modifiers,
  });

describe("shortcutFor", () => {
  it("matches letter shortcuts regardless of Caps Lock, but ignores Shift+letter", () => {
    expect(press("n")).toBe("next");
    expect(press("N")).toBe("next");
    expect(press("N", { shiftKey: true })).toBeUndefined();
  });

  it("ignores unmodified arrow keys so lists and scrolling work normally", () => {
    expect(press("ArrowRight")).toBeUndefined();
    expect(press("ArrowRight", { shiftKey: true })).toBe("seek-forward");
  });

  it("matches /, ., and ? with or without Shift across keyboard layouts", () => {
    expect(press("?", { shiftKey: true })).toBe("help");
    expect(press("/")).toBe("search");
    expect(press("/", { shiftKey: true })).toBe("search");
    expect(press(".")).toBe("menu");
    expect(press("f")).toBe("full-player");
    expect(press("l")).toBe("lyrics");
  });

  it("ignores browser shortcuts with Ctrl, Meta, or Alt modifiers", () => {
    expect(press("r", { ctrlKey: true })).toBeUndefined();
    expect(press("r", { metaKey: true })).toBeUndefined();
    expect(press("ArrowLeft", { altKey: true, shiftKey: true })).toBeUndefined();
  });

  it("allows key repeat only for continuous seek and volume shortcuts", () => {
    expect(press(" ", { repeat: true })).toBeUndefined();
    expect(press("ArrowUp", { shiftKey: true, repeat: true })).toBe("volume-up");
  });
});
