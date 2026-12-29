<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  import CollectionGrid from "./CollectionGrid.svelte";
  import HomeFeatureLoading from "./HomeFeatureLoading.svelte";
  import TrackList from "./TrackList.svelte";

  let {
    albums,
    tracks,
  }: {
    /** Known entity counts in the library, or null if not yet loaded. */
    albums: number | null;
    tracks: number | null;
  } = $props();

  const placeholders = (known: number | null, most: number) =>
    Array.from({ length: Math.min(known ?? most, most) }, () => undefined);
</script>

<!-- Skeleton placeholder for the home page while loading. -->
<div aria-busy="true">
  <span {...style("sr-only")} role="status">
    {$t`Loading…`}
  </span>
  <HomeFeatureLoading others={tracks === null ? 3 : Math.min(3, tracks - 1)} />
  {#if albums !== 0}
    <section {...style("mt-8")}>
      <header {...style("section-heading-row")}>
        <h2>
          {$t`Recently added`}
        </h2>
      </header>
      <CollectionGrid collections={placeholders(albums, MAX_COLUMNS)} kind="album" rows={1} />
    </section>
  {/if}
  <section {...style("mt-8")}>
    <header {...style("section-heading-row")}>
      <h2>
        {$t`Your tracks`}
      </h2>
    </header>
    <TrackList tracks={placeholders(tracks, 5)} />
  </section>
</div>
