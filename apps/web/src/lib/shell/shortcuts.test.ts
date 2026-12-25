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
  it("reads letters whatever Caps Lock does, but not with Shift", () => {
    expect(press("n")).toBe("next");
    expect(press("N")).toBe("next");
    expect(press("N", { shiftKey: true })).toBeUndefined();
  });

  it("leaves plain arrow keys to the page and its lists", () => {
    expect(press("ArrowRight")).toBeUndefined();
    expect(press("ArrowRight", { shiftKey: true })).toBe("seek-forward");
  });

  it("finds / and ? on layouts with and without Shift", () => {
    expect(press("?", { shiftKey: true })).toBe("help");
    expect(press("/")).toBe("search");
    expect(press("/", { shiftKey: true })).toBe("search");
    expect(press(".")).toBe("menu");
    expect(press("f")).toBe("full-player");
    expect(press("l")).toBe("lyrics");
  });

  it("leaves the browser's own shortcuts alone", () => {
    expect(press("r", { ctrlKey: true })).toBeUndefined();
    expect(press("r", { metaKey: true })).toBeUndefined();
    expect(press("ArrowLeft", { altKey: true, shiftKey: true })).toBeUndefined();
  });

  it("repeats only what is adjusted while a key is held", () => {
    expect(press(" ", { repeat: true })).toBeUndefined();
    expect(press("ArrowUp", { shiftKey: true, repeat: true })).toBe("volume-up");
  });
});
