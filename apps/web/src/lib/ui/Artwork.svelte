<script lang="ts">
  import type { ArtworkSource } from "@streamist/client";
  import { artworkSrcset, pickArtworkSource } from "@streamist/core/library";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import {
    placeholderArtworkDataUri,
    type PlaceholderArtworkKind,
  } from "#lib/theme/placeholder-artwork.ts";
  import { placeholderBackdrop } from "#lib/theme/placeholder-hash.ts";
  import { paletteBackdrop } from "#lib/theme/visual-palette.ts";

  type ArtworkSize =
    | "feature"
    | "card"
    | "row"
    | "player"
    | "panel"
    | "hero"
    | "sidebar"
    | "stage"
    | "showcase";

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
    artwork?: ArtworkSource | undefined;
    size?: ArtworkSize;
    kind?: Exclude<PlaceholderArtworkKind, "account">;
  } = $props();

  // The colors stand in only until the image is there: left behind it, they would show around its
  // edges as a border.
  let loadedId = $state<string | null>(null);
  // Offline, artwork that is not saved cannot load. Its colors stay in place of a broken image,
  // rather than the generated placeholder: they are the artwork's own, and nothing jumps when it
  // loads again.
  let failedId = $state<string | null>(null);

  $effect(() => {
    if (app.online) {
      failedId = null;
    }
  });

  const backdrop = $derived(
    artwork && loadedId !== artwork.id
      ? (placeholderBackdrop(artwork.placeholder) ?? paletteBackdrop(artwork.palette))
      : "none",
  );
  // The placeholder is the whole image squeezed into a square: stretched back to the image's shape,
  // it is cropped as the image is.
  const backdropSize = $derived.by(() => {
    if (!artwork?.placeholder) {
      return "cover";
    }
    const ratio = artwork.width / artwork.height;
    return `${String(Math.max(1, ratio) * 100)}% ${String(Math.max(1, 1 / ratio) * 100)}%`;
  });

  /** Also notices an image that finished loading before the page took over from the server. */
  function whenLoaded(artworkId: string) {
    return (node: HTMLImageElement) => {
      const check = () => {
        if (node.complete && node.naturalWidth > 0) {
          loadedId = artworkId;
        }
      };
      const fail = () => {
        failedId = artworkId;
      };

      node.addEventListener("load", check);
      node.addEventListener("error", fail);
      check();

      return () => {
        node.removeEventListener("load", check);
        node.removeEventListener("error", fail);
      };
    };
  }

  const placeholder = $derived(placeholderArtworkDataUri(kind, id));

  const fallbackSource = $derived(
    artwork
      ? pickArtworkSource(
          artwork.sources,
          app.online ? 640 : Math.min(640, app.offline.imageMaxWidth),
        )
      : undefined,
  );
  const effectiveSrcset = $derived(
    artwork
      ? artworkSrcset(artwork.sources, app.online ? undefined : app.offline.imageMaxWidth)
      : undefined,
  );

  const responsiveSizes = {
    feature: `${style.media("max-shell")} 100vw, 70vw`,
    row: "44px",
    player: "64px",
    panel: "96px",
    hero: `${style.media("max-split")} min(16rem, 64vw), min(18rem, 40vw)`,
    sidebar: `${style.media("max-shell")} calc(100vw - 2.5rem), 34rem`,
    stage: `${style.media("max-split")} min(78vw, 24rem, 42svh), min(26rem, 60vw, 42svh)`,
    showcase: "min(60rem, 44vw, 64svh)",
    // Beyond phones, the widths are about where the collection grid gains a column; no layout
    // changes there.
    card: `${style.media("max-split")} calc(50vw - 1.5rem), (max-width: 800px) 28vw, (max-width: 980px) 22vw, (max-width: 1160px) 18vw, (max-width: 1360px) 15vw, 12rem`,
  } as const satisfies Readonly<Record<ArtworkSize, string>>;

  // The player keeps the covers of the next and previous tracks ready beside the visible one.
  const eagerSizes = new Set<ArtworkSize>(["feature", "hero", "player", "stage", "showcase"]);

  // Containment keeps the artwork from growing with its placeholder text.
  const artworkBox = style.ref("artwork");
</script>

<div
  {...style(
    artworkBox,
    artworkBox.asContainer("inline-size"),
    "grid overflow-hidden aspect-square flex-none place-items-center bg-(image:--artwork-backdrop) bg-size-(bg-size:--artwork-backdrop-size) bg-center bg-no-repeat select-none artwork-shape",
    "data-[size=feature]:w-full data-[size=feature]:rounded-none data-[size=hero]:w-[min(18rem,40vw)] data-[size=panel]:w-24 data-[size=player]:w-[calc(var(--player-bar-height)-.8125rem)] data-[size=row]:w-11 data-[size=showcase]:w-[min(60rem,44vw,64svh)] data-[size=sidebar]:w-full data-[size=stage]:w-[min(26rem,60vw,42svh)]",
    "max-split:data-[size=hero]:w-[min(16rem,64vw)] max-split:data-[size=stage]:w-[min(78vw,24rem,42svh)]",
    {
      "--artwork-backdrop": backdrop,
      "--artwork-backdrop-size": backdropSize,
    },
  )}
  data-kind={kind}
  data-size={size}
  aria-label={$t`${title} artwork`}
>
  {#if artwork && fallbackSource}
    {#if failedId !== artwork.id}
      <img
        {@attach whenLoaded(artwork.id)}
        {...style("object-cover size-full")}
        src={fallbackSource.src}
        srcset={effectiveSrcset}
        sizes={responsiveSizes[size]}
        width={artwork.width}
        height={artwork.height}
        alt=""
        loading={eagerSizes.has(size) ? "eager" : "lazy"}
        decoding="async"
        draggable="false"
      />
    {/if}
  {:else}
    <img {...style("object-cover size-full")} src={placeholder} alt="" draggable="false" />
  {/if}
</div>
