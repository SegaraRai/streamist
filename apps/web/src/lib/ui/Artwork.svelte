<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { cappedArtworkSrcset } from "#lib/offline/offline-tracks.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import {
    placeholderArtworkDataUri,
    type PlaceholderArtworkKind,
  } from "#lib/theme/placeholder-artwork.ts";
  import { paletteBackdrop, type PaletteLike } from "#lib/theme/visual-palette.ts";

  const app = useApp();

  let {
    title,
    id,
    artwork,
    size = "card",
    kind = "album",
  }: {
    title: string;
    id: string;
    artwork?: {
      src: string;
      srcset?: string;
      width?: number;
      height?: number;
      palette?: Pick<PaletteLike, "dominant"> & Partial<PaletteLike>;
    };
    size?: "feature" | "card" | "row" | "player" | "panel" | "hero" | "sidebar" | "stage";
    kind?: Exclude<PlaceholderArtworkKind, "account">;
  } = $props();

  // The colors stand in only until the image is there: left behind it, they would show around its
  // edges as a border.
  let loadedSrc = $state<string | null>(null);
  // Offline, artwork that is not saved cannot load; the placeholder is better than a broken image.
  let failedSrc = $state<string | null>(null);
  $effect(() => {
    if (app.online) {
      failedSrc = null;
    }
  });
  const backdrop = $derived(
    artwork?.palette && loadedSrc !== artwork.src ? paletteBackdrop(artwork.palette) : "none",
  );

  /** Also notices an image that finished loading before the page took over from the server. */
  function whenLoaded(node: HTMLImageElement, src: string) {
    let current = src;
    const check = () => {
      if (node.complete && node.naturalWidth > 0) {
        loadedSrc = current;
      }
    };
    const fail = () => {
      failedSrc = current;
    };
    node.addEventListener("load", check);
    node.addEventListener("error", fail);
    check();
    return {
      update(next: string) {
        current = next;
      },
      destroy() {
        node.removeEventListener("load", check);
        node.removeEventListener("error", fail);
      },
    };
  }

  const placeholder = $derived(placeholderArtworkDataUri(kind, id));

  const effectiveSrcset = $derived(
    artwork?.srcset
      ? app.online
        ? artwork.srcset
        : cappedArtworkSrcset(artwork.srcset, app.offline.imageMaxWidth)
      : undefined,
  );

  const responsiveSizes = {
    feature: "(max-width: 900px) 100vw, 70vw",
    row: "44px",
    player: "64px",
    panel: "96px",
    hero: "(max-width: 640px) min(16rem, 64vw), min(18rem, 40vw)",
    sidebar: "(max-width: 900px) calc(100vw - 2.5rem), 34rem",
    stage: "(max-width: 640px) min(78vw, 24rem, 42svh), min(26rem, 60vw, 42svh)",
    card: "(max-width: 640px) calc(50vw - 1.5rem), (max-width: 800px) 28vw, (max-width: 980px) 22vw, (max-width: 1160px) 18vw, (max-width: 1360px) 15vw, 12rem",
  } as const;

  // The player keeps the covers of the next and previous tracks ready beside the visible one.
  const eagerSizes = new Set(["feature", "hero", "player", "stage"]);

  // Containment keeps the artwork from growing with its placeholder text.
  const artworkBox = style.ref("artwork");
</script>

<div
  {...style(
    artworkBox,
    artworkBox.asContainer("inline-size"),
    "grid overflow-hidden aspect-square flex-none place-items-center bg-(image:--artwork-backdrop) rounded-artwork select-none",
    "data-[kind=album]:rounded-album data-[kind=artist]:rounded-artist data-[kind=playlist]:rounded-playlist",
    "data-[size=feature]:w-full data-[size=feature]:rounded-none data-[size=hero]:w-[min(18rem,40vw)] data-[size=panel]:w-24 data-[size=player]:w-[calc(var(--player-bar-height)-.8125rem)] data-[size=row]:w-11 data-[size=sidebar]:w-full data-[size=stage]:w-[min(26rem,60vw,42svh)]",
    "max-sm:data-[size=hero]:w-[min(16rem,64vw)] max-sm:data-[size=stage]:w-[min(78vw,24rem,42svh)]",
    { "--artwork-backdrop": backdrop },
  )}
  data-kind={kind}
  data-size={size}
  aria-label={$t`${title} artwork`}
>
  {#if artwork && failedSrc !== artwork.src}
    <img
      use:whenLoaded={artwork.src}
      {...style("object-cover size-full")}
      src={artwork.src}
      srcset={effectiveSrcset}
      sizes={responsiveSizes[size]}
      width={artwork.width}
      height={artwork.height}
      alt=""
      loading={eagerSizes.has(size) ? "eager" : "lazy"}
      decoding="async"
      ondragstart={(event) => {
        event.preventDefault();
      }}
    />
  {:else}
    <img
      {...style("object-cover size-full")}
      src={placeholder}
      alt=""
      ondragstart={(event) => {
        event.preventDefault();
      }}
    />
  {/if}
</div>
