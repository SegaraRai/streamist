import { describe, expect, it } from "vite-plus/test";

import { accentVariables, contrastRatio, parseAccentColor } from "./theme-colors.ts";

describe("accent colors", () => {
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
});
