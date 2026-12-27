import { style } from "stillwind/svelte";

// Shared view-transition definitions. Old and new snapshots only pair when both surfaces reference
// the same definition and key, so all surfaces import from here.

/** Shared transition morphing between the player bar, sidebar panel, and full-screen player. */
export const playbackTransition = style.viewTransition({
  label: "playback",
  group: "duration-420 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
  new: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
});

/** Slightly longer transition for playback artwork, which travels farther across layouts. */
export const playbackArtworkTransition = style.viewTransition({
  label: "playback-artwork",
  group: "duration-480 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
  new: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
});

/** Keeps the player bar's secondary controls anchored while the rest of the bar transitions. */
export const playbackFooterTransition = style.viewTransition({
  label: "playback-footer",
});

/** Shared transition for collection artwork and titles between grid cards and detail pages. */
export const collectionTransition = style.viewTransition({
  label: "collection",
  group: "duration-460 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip [animation-duration:inherit] [animation-timing-function:inherit]",
  new: "h-full overflow-clip [animation-duration:inherit] [animation-timing-function:inherit]",
});
