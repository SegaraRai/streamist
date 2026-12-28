<script lang="ts">
  import type { Track } from "@streamist/client";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";
  import { tapToPlay } from "#lib/ui/row-tap.ts";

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
  {@attach tapToPlay(onplay)}
  {...style(
    trackRow,
    "press-row track-row-menu",
    "flex h-16 min-w-0 px-1 items-center gap-3 border-line border-b or(hover,has-[:focus-visible],has-[[data-link-menu]]):bg-row-hover or(has-[[data-action-popover]:popover-open],has-[dialog[open]]):bg-row-selected",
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
  <div {...style("grid min-w-0 flex-1")}>
    <button
      {...style(
        "line-clamp-2 max-w-full p-0 justify-self-start text-left text-sm leading-tight font-bold bg-transparent",
      )}
      type="button"
      tabindex="-1"
      onclick={onplay}
    >
      {track.title}
    </button>
    <small {...style("block truncate text-muted")}>
      <ArtistLine text={track.artist} credits={track.credits} artistId={track.primaryArtistId} />
    </small>
  </div>
  {@render actions()}
</div>
