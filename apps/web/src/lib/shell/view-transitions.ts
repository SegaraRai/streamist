import { style } from "stillwind/svelte";

// Shared element transitions. A name pairs the old and new snapshot only when both surfaces
// take it from the same definition with the same key, so every surface imports these.

/** Morphs the player bar, the sidebar panel and the full-screen player into each other. */
export const playbackTransition = style.viewTransition({
  label: "playback",
  group: "duration-420 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
  new: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
});

/** The artwork travels farther than the other playback elements, so it moves a little longer. */
export const playbackArtworkTransition = style.viewTransition({
  label: "playback-artwork",
  group: "duration-480 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
  new: "h-full overflow-clip mix-blend-normal [animation-duration:inherit]",
});

/** Keeps the player bar's extra controls in place while the rest of the bar morphs. */
export const playbackFooterTransition = style.viewTransition({
  label: "playback-footer",
});

/** Moves a collection's artwork and titles between its grid item and its page. */
export const collectionTransition = style.viewTransition({
  label: "collection",
  group: "duration-460 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:duration-0",
  old: "h-full overflow-clip [animation-duration:inherit] [animation-timing-function:inherit]",
  new: "h-full overflow-clip [animation-duration:inherit] [animation-timing-function:inherit]",
});
