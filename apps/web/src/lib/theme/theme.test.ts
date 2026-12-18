import { describe, expect, it } from "vite-plus/test";

import {
  applyAccentColor,
  applyTheme,
  accentVariables,
  accentColorStorageKey,
  colorSchemeStorageKey,
  contrastRatio,
  parseAccentColor,
  resolveTheme,
  storedAccentColor,
  storedTheme,
} from "./theme";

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

  it("stores the chosen accent and derives a readable foreground", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const styles = new Map<string, string>();
    const root = {
      style: {
        removeProperty: (name: string) => styles.delete(name),
        setProperty: (name: string, value: string) => styles.set(name, value),
      },
    } as unknown as HTMLElement;

    applyAccentColor("#7dd3fc", storage, root);

    expect(storedAccentColor(storage)).toBe("#7dd3fc");
    expect(styles.get("--accent")).toBe("#7dd3fc");
    expect(styles.get("--accent-ink")).toBe("#07111f");
    expect(styles.get("--accent-text")).toBeTruthy();
    expect(values.get(accentColorStorageKey)).toBe("#7dd3fc");

    applyAccentColor(null, storage, root);
    expect(storedAccentColor(storage)).toBeNull();
    expect(styles.has("--accent")).toBe(false);
    expect(styles.has("--accent-text")).toBe(false);
  });

  it("stores color scheme and accent independently", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const root = {
      dataset: {},
      style: { removeProperty() {}, setProperty() {} },
    } as unknown as HTMLElement;

    applyAccentColor("#7dd3fc", storage, root);
    applyTheme("light", storage, root);

    expect(storedTheme(storage)).toBe("light");
    expect(storedAccentColor(storage)).toBe("#7dd3fc");
    expect(values.get(colorSchemeStorageKey)).toBe("light");
    expect(values.get(accentColorStorageKey)).toBe("#7dd3fc");
    expect(root.dataset.theme).toBe("light");

    applyAccentColor(null, storage, root);
    expect(values.has(accentColorStorageKey)).toBe(false);
  });

  it("stores a changed color scheme before its view transition starts", () => {
    const values = new Map<string, string>([[colorSchemeStorageKey, "dark"]]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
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

    applyTheme("light", storage, root);

    expect(storedTheme(storage)).toBe("light");
    expect(root.dataset.theme).toBe("dark");

    transitionUpdate?.();
    expect(root.dataset.theme).toBe("light");
  });

  it("does not read removed legacy theme keys", () => {
    const storage = {
      getItem: (key: string) =>
        key === "streamist:theme" ? "light" : key === "streamist:theme-accent" ? "#7dd3fc" : null,
    };

    expect(storedTheme(storage)).toBe("system");
    expect(storedAccentColor(storage)).toBeNull();
  });

  it("resolves the system scheme before applying it", () => {
    expect(resolveTheme("system", true)).toBe("light");
    expect(resolveTheme("system", false)).toBe("dark");
    expect(resolveTheme("dark", true)).toBe("dark");
  });
});
