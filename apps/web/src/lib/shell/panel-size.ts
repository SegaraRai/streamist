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

export type PanelSizes = {
  version: 1;
  sidebarWidth: number;
  playbackSidebarWidth: number;
};

export function clampPanelSize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export type PanelSizeKey = "sidebarWidth" | "playbackSidebarWidth";

/** Parses and clamps stored panel widths, falling back to defaults for missing or invalid values. */
export function parsePanelSizes(value: string | null): PanelSizes {
  let candidate: Partial<PanelSizes> = {};
  try {
    const parsed = JSON.parse(value ?? "null") as Partial<PanelSizes> | null;
    if (
      parsed?.version === 1 &&
      Number.isFinite(parsed.sidebarWidth) &&
      Number.isFinite(parsed.playbackSidebarWidth)
    ) {
      candidate = parsed;
    }
  } catch {
    // The defaults apply.
  }
  return {
    version: 1,
    sidebarWidth: clampPanelSize(
      candidate.sidebarWidth ?? defaultSidebarWidth,
      minimumSidebarWidth,
      maximumSidebarWidth,
    ),
    playbackSidebarWidth: clampPanelSize(
      candidate.playbackSidebarWidth ?? defaultPlaybackSidebarWidth,
      minimumPlaybackSidebarWidth,
      maximumPlaybackSidebarWidth,
    ),
  };
}

export function readPanelSizes(storage: Pick<Storage, "getItem"> = localStorage): PanelSizes {
  return parsePanelSizes(storage.getItem(panelSizesKey));
}

function rootElement(root?: Pick<HTMLElement, "style">): Pick<HTMLElement, "style"> | undefined {
  return root ?? (typeof document === "undefined" ? undefined : document.documentElement);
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
