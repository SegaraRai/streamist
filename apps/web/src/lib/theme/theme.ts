import { accentVariables, parseAccentColor } from "./theme-colors";
import { accentColorStorageKey, colorSchemeStorageKey, themeColors } from "./theme-constants";

export { accentVariables, contrastRatio, parseAccentColor } from "./theme-colors";
export { accentColorStorageKey, colorSchemeStorageKey, themeColors } from "./theme-constants";

export type Theme = "system" | "light" | "dark";

export const defaultAccentColor = "#377df5";
export const defaultLightAccentColor = "#2c71e8";

type ReadableStorage = Pick<Storage, "getItem">;
type WritableStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type ThemeViewTransition = { finished: Promise<void> };
type ThemeTransitionDocument = Document & {
  startViewTransition?: (update: () => void | Promise<void>) => ThemeViewTransition;
};

function clearThemeTransition(root: HTMLElement): void {
  if (typeof root.removeAttribute === "function") {
    root.removeAttribute("data-theme-transitioning");
  } else {
    delete root.dataset.themeTransitioning;
  }
}

function releaseThemeTransitionAfterFrame(root: HTMLElement): void {
  const view = root.ownerDocument?.defaultView;
  if (!view) {
    clearThemeTransition(root);
    return;
  }
  view.requestAnimationFrame(() => clearThemeTransition(root));
}

function parseTheme(value: unknown): Theme | null {
  return value === "system" || value === "light" || value === "dark" ? value : null;
}

export function storedAccentColor(storage: ReadableStorage = localStorage): string | null {
  return parseAccentColor(storage.getItem(accentColorStorageKey));
}

export function applyAccentColor(
  accent: string | null,
  storage: WritableStorage = localStorage,
  root: HTMLElement = document.documentElement,
): void {
  const parsed = parseAccentColor(accent);
  if (!parsed) {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-ink");
    root.style.removeProperty("--accent-text");
  } else {
    const scheme = root.dataset?.theme === "light" ? "light" : "dark";
    const variables = accentVariables(parsed, scheme);
    if (!variables) {
      return;
    }
    root.style.setProperty("--accent", parsed);
    root.style.setProperty("--accent-ink", variables.ink);
    root.style.setProperty("--accent-text", variables.text);
  }

  if (parsed) {
    storage.setItem(accentColorStorageKey, parsed);
  } else {
    storage.removeItem(accentColorStorageKey);
  }
}

export function storedTheme(storage: ReadableStorage = localStorage): Theme {
  return parseTheme(storage.getItem(colorSchemeStorageKey)) ?? "system";
}

export function resolveTheme(
  theme: Theme,
  prefersLight = typeof matchMedia !== "undefined" &&
    matchMedia("(prefers-color-scheme: light)").matches,
): "light" | "dark" {
  return theme === "system" ? (prefersLight ? "light" : "dark") : theme;
}

export function applyTheme(
  theme: Theme,
  storage: WritableStorage = localStorage,
  root: HTMLElement = document.documentElement,
): void {
  const resolved = resolveTheme(theme);
  storage.setItem(colorSchemeStorageKey, theme);
  const update = () => {
    root.dataset.theme = resolved;
    root.ownerDocument
      ?.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
      ?.setAttribute("content", themeColors[resolved]);
    applyAccentColor(storedAccentColor(storage), storage, root);
  };

  if (root.dataset.theme === resolved) {
    update();
    return;
  }

  const ownerDocument = root.ownerDocument as ThemeTransitionDocument | undefined;
  const prefersReducedMotion = ownerDocument?.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (!ownerDocument?.startViewTransition || prefersReducedMotion) {
    root.dataset.themeTransitioning = "true";
    update();
    releaseThemeTransitionAfterFrame(root);
    return;
  }

  root.dataset.themeTransitioning = "true";
  let updateStarted = false;
  try {
    const transition = ownerDocument.startViewTransition(() => {
      updateStarted = true;
      update();
    });
    void transition.finished.then(
      () => clearThemeTransition(root),
      () => clearThemeTransition(root),
    );
  } catch {
    if (!updateStarted) {
      update();
    }
    releaseThemeTransitionAfterFrame(root);
  }
}
