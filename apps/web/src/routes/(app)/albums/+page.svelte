<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import { pageOrder } from "#lib/library/list-order.ts";
  import ListOrderSelect from "#lib/library/ListOrderSelect.svelte";
  import { useCollectionList } from "#lib/library/use-library.svelte.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const data = useCollectionList(app.library, "album", () => pageOrder("album", app.device.values));

  const orders = $derived([
    { value: "added", label: $t`Date added (newest first)` },
    { value: "-added", label: $t`Date added (oldest first)` },
    { value: "title", label: $t`Title (ascending)` },
    { value: "-title", label: $t`Title (descending)` },
    { value: "artist", label: $t`Artist (ascending)` },
    { value: "-artist", label: $t`Artist (descending)` },
    { value: "released", label: $t`Release date (newest first)` },
    { value: "-released", label: $t`Release date (oldest first)` },
  ] as const);
</script>

<svelte:head>
  <title>{$t`Albums`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-wide")}>
  <PageIntro
    title={$t`Albums`}
    description={
      data.total === null
        ? $t`Loading…`
        : $plural(data.total, {
            one: "# album",
            other: "# albums",
          })
    }
  >
    {#snippet actions()}
      <ListOrderSelect
        value={app.device.values.albumOrder}
        options={orders}
        onselect={(order) => {
          app.device.set("albumOrder", order);
        }}
      />
    {/snippet}
  </PageIntro>
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionGrid collections={data.placeholders} kind="album" />
    {/snippet}
    {#snippet children(items)}
      {#if items.length}
        <CollectionGrid collections={items} kind="album" ondraw={data.draw} />
      {:else}
        <EmptyLibrary />
      {/if}
    {/snippet}
  </LoadState>
</div>
