export const panelSizesKey = "streamist:panel-sizes";

export const defaultSidebarWidth = 232;
export const minimumSidebarWidth = 192;
export const maximumSidebarWidth = 384;
export const defaultPlaybackSidebarWidth = 400;
export const minimumPlaybackSidebarWidth = 320;
export const maximumPlaybackSidebarWidth = 480;

const panelSizeCssVariables = {
  sidebarWidth: "--sidebar-desktop-width",
  playbackSidebarWidth: "--playback-sidebar-desktop-width",
} as const;

type PanelSizes = {
  version: 1;
  sidebarWidth: number;
  playbackSidebarWidth: number;
};

export function clampPanelSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export type PanelSizeKey = "sidebarWidth" | "playbackSidebarWidth";

function parsePanelSizes(value: string | null): PanelSizes | null {
  if (!value) {
    return null;
  }
  try {
    const candidate = JSON.parse(value) as Partial<PanelSizes>;
    if (
      candidate.version !== 1 ||
      typeof candidate.sidebarWidth !== "number" ||
      !Number.isFinite(candidate.sidebarWidth) ||
      typeof candidate.playbackSidebarWidth !== "number" ||
      !Number.isFinite(candidate.playbackSidebarWidth)
    ) {
      return null;
    }
    return {
      version: 1,
      sidebarWidth: candidate.sidebarWidth,
      playbackSidebarWidth: candidate.playbackSidebarWidth,
    };
  } catch {
    return null;
  }
}

export function defaultPanelSizes(): PanelSizes {
  return {
    version: 1,
    sidebarWidth: defaultSidebarWidth,
    playbackSidebarWidth: defaultPlaybackSidebarWidth,
  };
}

export function readPanelSizes(storage: Pick<Storage, "getItem"> = localStorage): PanelSizes {
  const state = parsePanelSizes(storage.getItem(panelSizesKey)) ?? defaultPanelSizes();
  return {
    version: 1,
    sidebarWidth: clampPanelSize(state.sidebarWidth, minimumSidebarWidth, maximumSidebarWidth),
    playbackSidebarWidth: clampPanelSize(
      state.playbackSidebarWidth,
      minimumPlaybackSidebarWidth,
      maximumPlaybackSidebarWidth,
    ),
  };
}

function rootElement(root?: Pick<HTMLElement, "style">): Pick<HTMLElement, "style"> | undefined {
  return root ?? (typeof document === "undefined" ? undefined : document.documentElement);
}

export function hasPanelSizeCssVariable(
  key: PanelSizeKey,
  root?: Pick<HTMLElement, "style">,
): boolean {
  return Boolean(rootElement(root)?.style.getPropertyValue(panelSizeCssVariables[key]).trim());
}

export function readPanelSizeCssVariable(
  key: PanelSizeKey,
  fallback: number,
  min: number,
  max: number,
  root?: Pick<HTMLElement, "style">,
): number {
  const value = Number.parseFloat(
    rootElement(root)?.style.getPropertyValue(panelSizeCssVariables[key]) ?? "",
  );
  return Number.isFinite(value) ? clampPanelSize(value, min, max) : fallback;
}

export function setPanelSizeCssVariable(
  key: PanelSizeKey,
  value: number,
  root?: Pick<HTMLElement, "style">,
): void {
  rootElement(root)?.style.setProperty(panelSizeCssVariables[key], `${value}px`);
}

export function applyPanelSizesToRoot(sizes: PanelSizes, root?: Pick<HTMLElement, "style">): void {
  setPanelSizeCssVariable("sidebarWidth", sizes.sidebarWidth, root);
  setPanelSizeCssVariable("playbackSidebarWidth", sizes.playbackSidebarWidth, root);
}

export function readPanelSize(
  key: PanelSizeKey,
  fallback: number,
  min: number,
  max: number,
  storage: Pick<Storage, "getItem"> = localStorage,
): number {
  const state = parsePanelSizes(storage.getItem(panelSizesKey));
  const value = state?.[key];
  return typeof value === "number" && Number.isFinite(value)
    ? clampPanelSize(value, min, max)
    : fallback;
}

export function writePanelSize(
  key: PanelSizeKey,
  value: number,
  min: number,
  max: number,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): number {
  const resolved = clampPanelSize(value, min, max);
  const state = parsePanelSizes(storage.getItem(panelSizesKey)) ?? defaultPanelSizes();
  state[key] = resolved;
  storage.setItem(panelSizesKey, JSON.stringify(state));
  setPanelSizeCssVariable(key, resolved);
  return resolved;
}
