<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { pickArtworkSource } from "@streamist/core/library";
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import ImageViewer, { type ViewerImage } from "#lib/images/ImageViewer.svelte";
  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import {
    collectionFilesPath,
    collectionKey,
    collectionPath,
  } from "#lib/library/collection-ref.ts";
  import { sortImages } from "#lib/library/image-order.ts";
  import { showsHeaderArtwork } from "#lib/shell/page-header.svelte.ts";
  import PageHeaderSource from "#lib/shell/PageHeaderSource.svelte";
  import { collectionTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { placeholderArtworkAccent } from "#lib/theme/placeholder-artwork.ts";
  import { heroTitleStyle } from "#lib/theme/text-fit.ts";
  import { ambientPaletteStyle } from "#lib/theme/visual-palette.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";

  const app = useApp();

  let {
    collection,
    eyebrow,
    subtitle,
    subtitleArtists = false,
    released,
    details,
    description,
    actions,
  }: {
    collection: Collection;
    eyebrow: string;
    subtitle?: string | undefined;
    /** When true, renders the subtitle as clickable artist links using structured credits. */
    subtitleArtists?: boolean;
    /** Formatted album release date at its available precision. */
    released?: string | null | undefined;
    /** Secondary metadata displayed next to the subtitle (e.g. track count and duration). */
    details?: string;
    description?: string | undefined;
    /** Action buttons and context menu rendered in the hero. */
    actions: Snippet;
  } = $props();

  let viewerIndex = $state(-1);

  const showsArtwork = $derived(showsHeaderArtwork(collection));

  // Include all collection images in canonical sort order when opening the artwork in ImageViewer.
  const viewerImages = $derived.by((): ViewerImage[] => {
    const artwork = collection.artwork;
    if (!artwork) {
      return [];
    }
    const stored = sortImages(
      app.library.collectionImages({
        type: collection.kind,
        id: collection.id,
      }),
    );
    return stored.some((image) => image.id === artwork.id)
      ? stored
      : [
          {
            id: artwork.id,
            name: collection.title,
            preview: artwork,
            placeholder: artwork.placeholder,
          },
        ];
  });
  const resolvedAccent = $derived(
    collection.artwork ? collection.accent : placeholderArtworkAccent(collection.id),
  );
  const heroBackgroundSrc = $derived(
    collection.backgroundArtwork
      ? pickArtworkSource(collection.backgroundArtwork.sources, 1_600)?.src
      : undefined,
  );
  const heroStyle = $derived(
    [
      ambientPaletteStyle({
        accent: resolvedAccent,
        palette: collection.artwork?.palette,
        seed: collectionKey(collection),
      }),
      heroBackgroundSrc
        ? `--hero-background-image:url("${heroBackgroundSrc.replaceAll('"', "%22")}")`
        : "",
    ].join(";"),
  );
</script>

<PageHeaderSource
  {@attach actionMenuOnContextMenu}
  {...style(
    "flex mb-9 items-center gap-hero-gap ambient-hero max-split:grid",
    showsArtwork ? "max-split:justify-items-center" : "pt-6",
    style.forward({ style: heroStyle }),
  )}
  title={collection.title}
  artwork={{
    id: collection.id,
    title: collection.title,
    accent: resolvedAccent,
    artwork: collection.artwork,
    kind: collection.kind,
  }}
  data-collection-transition-target={
    app.collectionViewTransitionTarget === collectionKey(collection)
  }
  data-hero-background={collection.backgroundArtwork ? "true" : undefined}
>
  {#if showsArtwork}
    <div
      {...style("w-fit", {
        "collection-target:": collectionTransition.for("artwork"),
      })}
    >
      {#if collection.artwork}
        <button
          {...style("block cursor-zoom-in artwork-shape")}
          type="button"
          data-kind={collection.kind}
          aria-label={$t`View artwork`}
          data-tooltip=""
          onclick={() => {
            viewerIndex = viewerImages.findIndex((image) => image.id === collection.artwork?.id);
          }}
        >
          <Artwork
            id={collection.id}
            title={collection.title}
            artwork={collection.artwork}
            kind={collection.kind}
            size="hero"
          />
        </button>
      {:else}
        <Artwork
          id={collection.id}
          title={collection.title}
          artwork={collection.artwork}
          kind={collection.kind}
          size="hero"
        />
      {/if}
    </div>
  {/if}
  <div {...style("min-w-0", showsArtwork && "max-split:text-center")}>
    <span {...style("section-eyebrow")}>
      {eyebrow}
    </span>
    <h1
      {...style(
        "max-w-[18ch] text-[clamp(2.25rem,var(--hero-title-fluid),var(--hero-title-max))]/[1.08] font-semibold tracking-[-0.055em] select-text phrase-wrap max-split:text-[clamp(2.25rem,11vw,3.5rem)]",
        !writesWithoutSpaces(collection.title) && "text-balance",
        style.forward({ style: heroTitleStyle(collection.title) }),
      )}
    >
      <span
        {...style({ "collection-target:": collectionTransition.for("title") })}
        lang={collection.lang}
      >
        {collection.title}
      </span>
    </h1>
    {#if subtitle}
      <p
        {...style(
          "flex mt-4 flex-wrap items-baseline gap-x-5 gap-y-1 text-[1.05rem] select-text",
          showsArtwork && "max-split:justify-center",
          { "collection-target:": collectionTransition.for("subtitle") },
        )}
      >
        {#if subtitleArtists}
          <span {...style("text-muted")}>
            <ArtistLine
              text={subtitle}
              credits={collection.credits}
              artistId={collection.primaryArtistId}
            />
          </span>
        {:else}
          <span {...style("text-muted")}>
            {subtitle}
          </span>
        {/if}
        {#if released}
          <span {...style("text-muted tabular-nums")}>
            {released}
          </span>
        {/if}
        {#if details}
          <span {...style("text-muted tabular-nums")}>
            {details}
          </span>
        {/if}
      </p>
    {/if}
    {#if description}
      <small {...style("block mt-3 max-w-description text-muted leading-relaxed select-text")}>
        {description}
      </small>
    {/if}
    <div {...style("flex mt-6 flex-wrap gap-2.5", showsArtwork && "max-split:justify-center")}>
      {@render actions()}
    </div>
  </div>
</PageHeaderSource>

<ImageViewer
  images={viewerImages}
  manageHref={app.canManageLibrary ? app.client.href(collectionFilesPath(collection)) : undefined}
  bind:index={viewerIndex}
/>
