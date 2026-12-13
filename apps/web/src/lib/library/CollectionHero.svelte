<script lang="ts">
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import PageHeaderSource from "#lib/shell/PageHeaderSource.svelte";
  import { collectionTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import { placeholderArtworkAccent } from "#lib/theme/placeholder-artwork.ts";
  import { heroTitleStyle } from "#lib/theme/text-fit.ts";
  import { ambientPaletteStyle } from "#lib/theme/visual-palette.ts";
  import type { Collection } from "#lib/types.ts";
  import Artwork from "#lib/ui/Artwork.svelte";

  import { collectionSubtitleParts } from "./collection-subtitle";

  const app = useApp();
  const client = app.client;

  let {
    collection,
    eyebrow,
    subtitle,
    subtitleHref,
    description,
    actions,
  }: {
    collection: Collection;
    eyebrow: string;
    subtitle?: string;
    subtitleHref?: string;
    description?: string;
    actions: Snippet;
  } = $props();

  const linkedSubtitle = $derived(collectionSubtitleParts(subtitle ?? ""));
  const resolvedAccent = $derived(
    collection.artwork ? collection.accent : placeholderArtworkAccent(collection.id),
  );
  const heroStyle = $derived(
    [
      ambientPaletteStyle({
        accent: resolvedAccent,
        palette: collection.artwork?.palette,
        seed: `${collection.kind}:${collection.id}`,
      }),
      collection.backgroundArtwork
        ? `--hero-background-image:url("${collection.backgroundArtwork.src.replaceAll('"', "%22")}")`
        : "",
    ].join(";"),
  );
</script>

<PageHeaderSource
  {...style(
    "flex mb-9 items-center gap-hero-gap ambient-hero max-sm:grid max-sm:justify-items-center",
    style.forward({ style: heroStyle }),
  )}
  title={collection.title}
  {eyebrow}
  artwork={{
    id: collection.id,
    title: collection.title,
    accent: resolvedAccent,
    artwork: collection.artwork,
    kind: collection.kind,
  }}
  data-collection-transition-target={app.collectionViewTransitionTarget ===
    `${collection.kind}:${collection.id}`}
  data-hero-background={collection.backgroundArtwork ? "true" : undefined}
>
  <div
    {...style("w-fit", {
      "collection-target:": collectionTransition.for("artwork"),
    })}
  >
    <Artwork
      id={collection.id}
      title={collection.title}
      accent={resolvedAccent}
      artwork={collection.artwork}
      kind={collection.kind}
      size="hero"
    />
  </div>
  <div {...style("min-w-0 max-sm:text-center")}>
    <span {...style("section-eyebrow")}>{eyebrow}</span>
    <h1
      {...style(
        "max-w-[18ch] text-[length:clamp(2.25rem,var(--hero-title-fluid),var(--hero-title-max))] leading-[1.08] font-semibold tracking-[-0.055em] text-balance select-text max-sm:text-[clamp(2.25rem,11vw,3.5rem)]",
        style.forward({ style: heroTitleStyle(collection.title) }),
      )}
    >
      <span {...style({ "collection-target:": collectionTransition.for("title") })}>
        {collection.title}
      </span>
    </h1>
    {#if subtitleHref && subtitle}
      <p
        {...style("mt-4 text-[1.05rem]", {
          "collection-target:": collectionTransition.for("subtitle"),
        })}
      >
        <a {...style("select-text link-muted")} href={client.href(subtitleHref)}
          >{linkedSubtitle.label}</a
        >
        {#if linkedSubtitle.metadata}
          <span {...style("text-muted")}>{linkedSubtitle.metadata}</span>
        {/if}
      </p>
    {:else if subtitle}
      <p
        {...style("mt-4 text-[1.05rem] text-muted", {
          "collection-target:": collectionTransition.for("subtitle"),
        })}
      >
        {subtitle}
      </p>
    {/if}
    {#if description}
      <small {...style("block mt-3 max-w-xl text-muted leading-relaxed")}>{description}</small>
    {/if}
    <div {...style("flex mt-6 flex-wrap gap-2.5 max-sm:justify-center")}>
      {@render actions()}
    </div>
  </div>
</PageHeaderSource>
