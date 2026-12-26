import { describe, expect, it } from "vite-plus/test";

import { tooltipTarget } from "./tooltip-target.ts";

/** An element that matches the target selector, with these attributes and this text. */
function element(attributes: Record<string, string>, text = "", properties: object = {}) {
  const node = {
    ...properties,
    closest: () => node,
    textContent: text,
    getAttribute: (name: string) => attributes[name] ?? null,
    hasAttribute: (name: string) => name in attributes,
  } as unknown as Element;
  return node;
}

describe("tooltipTarget", () => {
  it("names an icon by its label", () => {
    const button = element({ "aria-label": "Next" });
    expect(tooltipTarget(button)).toEqual({ element: button, text: "Next" });
  });

  it("leaves out controls whose name shows, or that have a title, an open menu or an empty text", () => {
    expect(tooltipTarget(element({ "aria-label": "Play" }, "Play"))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "Next", title: "Next" }))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "More", "aria-expanded": "true" }))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "Resize", "data-tooltip": "" }))).toBeNull();
    expect(tooltipTarget(null)).toBeNull();
  });

  it("takes an explicit text, also beside visible text", () => {
    expect(tooltipTarget(element({ "data-tooltip": "Saved offline" }, "1"))?.text).toBe(
      "Saved offline",
    );
  });

  it("shows none over the open menu of a popover's button", () => {
    const menuButton = (open: boolean) =>
      element({ "aria-label": "Devices" }, "", { popoverTargetElement: { matches: () => open } });
    expect(tooltipTarget(menuButton(false))?.text).toBe("Devices");
    expect(tooltipTarget(menuButton(true))).toBeNull();
  });

  it("repeats text only while part of it is cut off", () => {
    const label = (size: object) =>
      element({ "data-tooltip-if-cut": "" }, " A long title ", {
        scrollWidth: 100,
        clientWidth: 100,
        scrollHeight: 40,
        clientHeight: 40,
        ...size,
      });
    expect(tooltipTarget(label({}))).toBeNull();
    expect(tooltipTarget(label({ scrollWidth: 140 }))?.text).toBe("A long title");
    expect(tooltipTarget(label({ scrollHeight: 60 }))?.text).toBe("A long title");
  });
});
