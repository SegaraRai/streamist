<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import type { Track } from "#lib/types.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";

  let {
    track,
    onplay,
    actions,
  }: {
    track: Track;
    onplay: () => void;
    actions: Snippet;
  } = $props();

  const trackRow = style.ref("track-row");
</script>

<div
  {@attach actionMenuOnContextMenu}
  {...style(
    trackRow,
    "flex h-16 min-w-0 px-1 items-center gap-3 border-line border-b or(hover,has-[:focus-visible]):bg-row-hover or(has-[[data-action-popover]:popover-open],has-[dialog[open]]):bg-row-selected",
  )}
>
  <button
    {...style(
      "relative grid overflow-hidden size-11 flex-none place-items-center bg-transparent rounded-artwork",
    )}
    type="button"
    aria-label={$t`Play ${track.title}`}
    onclick={onplay}
  >
    <Artwork
      id={track.albumId ?? track.id}
      title={track.album}
      artwork={track.artwork}
      size="row"
    />
    <span
      {...style(
        "absolute inset-0 grid place-items-center text-white bg-black/55 opacity-0 transition-opacity motion-reduce:transition-none",
        { [trackRow("or(focus-within,hover)")]: "opacity-100" },
      )}
      aria-hidden="true"
    >
      <span {...style("icon-ui--play text-base")}></span>
    </span>
  </button>
  <div {...style("min-w-0 flex-1")}>
    <strong {...style("line-clamp-2 text-sm leading-tight")}>
      {track.title}
    </strong>
    <small {...style("block truncate text-muted")}>
      {track.artist}
    </small>
  </div>
  {@render actions()}
</div>
