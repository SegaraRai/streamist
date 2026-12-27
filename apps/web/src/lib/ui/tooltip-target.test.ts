import { describe, expect, it } from "vite-plus/test";

import { tooltipTarget } from "./tooltip-target.ts";

/** Creates a minimal mock Element matching the tooltip target selector. */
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
  it("uses aria-label for icon-only controls", () => {
    const button = element({ "aria-label": "Next" });
    expect(tooltipTarget(button)).toEqual({ element: button, text: "Next" });
  });

  it("returns null for labeled controls, elements with title, expanded menus, or empty data-tooltip", () => {
    expect(tooltipTarget(element({ "aria-label": "Play" }, "Play"))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "Next", title: "Next" }))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "More", "aria-expanded": "true" }))).toBeNull();
    expect(tooltipTarget(element({ "aria-label": "Resize", "data-tooltip": "" }))).toBeNull();
    expect(tooltipTarget(null)).toBeNull();
  });

  it("uses explicit data-tooltip text even when visible text is present", () => {
    expect(tooltipTarget(element({ "data-tooltip": "Saved offline" }, "1"))?.text).toBe(
      "Saved offline",
    );
  });

  it("suppresses tooltips on popover trigger buttons while their popover is open", () => {
    const menuButton = (open: boolean) =>
      element({ "aria-label": "Devices" }, "", { popoverTargetElement: { matches: () => open } });
    expect(tooltipTarget(menuButton(false))?.text).toBe("Devices");
    expect(tooltipTarget(menuButton(true))).toBeNull();
  });

  it("returns element text for data-tooltip-if-cut only when content overflows", () => {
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
