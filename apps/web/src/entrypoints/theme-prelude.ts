import { applyPanelSizesToRoot, readPanelSizes } from "#lib/shell/panel-size.ts";
import { accentVariables } from "#lib/theme/theme-colors.ts";
import {
  accentColorStorageKey,
  colorSchemeStorageKey,
  themeColors,
} from "#lib/theme/theme-constants.ts";

function bootstrapTheme(): void {
  const root = document.documentElement;
  try {
    applyPanelSizesToRoot(readPanelSizes(), root);
  } catch {
    // CSS defaults remain usable when localStorage is unavailable.
  }
  let scheme: "system" | "light" | "dark" = "system";
  let accent: string | null = null;
  try {
    const storedScheme = localStorage.getItem(colorSchemeStorageKey);
    if (storedScheme === "system" || storedScheme === "light" || storedScheme === "dark") {
      scheme = storedScheme;
    }
    accent = localStorage.getItem(accentColorStorageKey);
  } catch {
    // Storage can be unavailable. CSS defaults remain usable.
  }
  const resolvedScheme: "light" | "dark" =
    scheme === "system"
      ? matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark"
      : scheme;
  root.dataset.theme = resolvedScheme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", themeColors[resolvedScheme]);
  const colors = accentVariables(accent, resolvedScheme);
  if (!colors) {
    return;
  }
  root.style.setProperty("--accent", colors.accent);
  root.style.setProperty("--accent-ink", colors.ink);
  root.style.setProperty("--accent-text", colors.text);
}

bootstrapTheme();
