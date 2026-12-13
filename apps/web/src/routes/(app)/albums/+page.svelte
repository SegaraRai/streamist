<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useClient } from "#lib/client-context.svelte.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import { collectionListPageData } from "#lib/library/page-loads.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";

  const client = useClient();

  const data = $derived(collectionListPageData(await getAppData(), "album"));
  const albums = $derived(data.collections);
</script>

<svelte:head><title>{$t`Albums`} · Streamist</title></svelte:head>

<div {...style("page-container")}>
  <PageIntro
    title={$t`Albums`}
    eyebrow={$t`Your library`}
    description={$plural(data.total, {
      one: "# album, ordered by most recently added.",
      other: "# albums, ordered by most recently added.",
    })}
  />
  {#if albums.length}
    <CollectionGrid collections={albums} />
  {:else}
    <section {...style("empty-state")}>
      <h2>
        {$t`Your library is ready for its first track.`}
      </h2>
      <p>
        {$t`Import audio files or a CUE sheet to get started.`}
      </p>
      <a {...style("button-primary")} href={client.href("/upload")}>
        {$t`Import music`}
      </a>
    </section>
  {/if}
</div>
