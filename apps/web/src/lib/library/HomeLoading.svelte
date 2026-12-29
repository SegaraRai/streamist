<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  import CollectionGrid from "./CollectionGrid.svelte";
  import { DAILY_ROWS, dailyAlbumCount } from "./home.ts";
  import HomeFeatureLoading from "./HomeFeatureLoading.svelte";

  let {
    albums,
    tracks,
  }: {
    /** Known entity counts in the library, or null if not yet loaded. */
    albums: number | null;
    tracks: number | null;
  } = $props();

  const sections = $derived([
    {
      heading: $t`Recently added`,
      length: Math.min(albums ?? MAX_COLUMNS, MAX_COLUMNS),
      rows: 1,
    },
    {
      heading: $t`Albums for today`,
      length: dailyAlbumCount(albums ?? Infinity),
      rows: DAILY_ROWS,
    },
  ] as const);
</script>

<!-- Skeleton placeholder for the home page while loading. -->
<div aria-busy="true">
  <span {...style("sr-only")} role="status">
    {$t`Loading…`}
  </span>
  <HomeFeatureLoading others={tracks === null ? 3 : Math.min(3, tracks - 1)} />
  {#each sections.filter(({ length }) => length > 0) as { heading, length, rows }}
    <section {...style("mt-8")}>
      <header {...style("section-heading-row")}>
        <h2>
          {heading}
        </h2>
      </header>
      <CollectionGrid collections={Array.from({ length }, () => undefined)} kind="album" {rows} />
    </section>
  {/each}
</div>
