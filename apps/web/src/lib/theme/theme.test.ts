import { describe, expect, it } from "vite-plus/test";

import {
  applyAccentColor,
  applyTheme,
  accentVariables,
  contrastRatio,
  parseAccentColor,
  resolveTheme,
} from "./theme.ts";

describe("theme accent", () => {
  it("accepts normalized six-digit colors only", () => {
    expect(parseAccentColor("#2B78FA")).toBe("#2b78fa");
    expect(parseAccentColor("#fff")).toBeNull();
    expect(parseAccentColor("blue")).toBeNull();
  });

  it("derives text colors that remain readable on both themes", () => {
    const light = accentVariables("#a7f3d0", "light");
    const dark = accentVariables("#2b78fa", "dark");

    expect(light).not.toBeNull();
    expect(dark).not.toBeNull();
    expect(contrastRatio(light!.text, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light!.text, "#eceff3")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark!.text, "#101010")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark!.text, "#222221")).toBeGreaterThanOrEqual(4.5);
  });

  it("applies an accent with a readable foreground, and the default without one", () => {
    const styles = new Map<string, string>();
    const root = {
      style: {
        removeProperty: (name: string) => styles.delete(name),
        setProperty: (name: string, value: string) => styles.set(name, value),
      },
    } as unknown as HTMLElement;

    applyAccentColor("#7dd3fc", root);
    expect(styles.get("--accent")).toBe("#7dd3fc");
    expect(styles.get("--accent-ink")).toBe("#07111f");
    expect(styles.get("--accent-text")).toBeTruthy();

    applyAccentColor(null, root);
    expect(styles.has("--accent")).toBe(false);
    expect(styles.has("--accent-text")).toBe(false);
  });

  it("changes the scheme within a view transition", () => {
    let transitionUpdate: (() => void) | undefined;
    const ownerDocument = {
      defaultView: {
        matchMedia: () => ({ matches: false }),
      },
      querySelector: () => null,
      startViewTransition: (update: () => void) => {
        transitionUpdate = update;
        return { finished: new Promise<void>(() => {}) };
      },
    };
    const root = {
      dataset: { theme: "dark" },
      ownerDocument,
      style: { removeProperty() {}, setProperty() {} },
    } as unknown as HTMLElement;

    applyTheme("light", null, root);
    expect(root.dataset.theme).toBe("dark");

    transitionUpdate?.();
    expect(root.dataset.theme).toBe("light");
  });

  it("resolves the system scheme before applying it", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
});
