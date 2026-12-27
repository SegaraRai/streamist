<script lang="ts">
  import { page } from "$app/state";
  import { isPerformingCredit } from "@streamist/core/library";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatReleaseDay } from "#lib/dates.ts";
  import { collectionFilesPath } from "#lib/library/collection-ref.ts";
  import CollectionActions from "#lib/library/CollectionActions.svelte";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import CreditList from "#lib/library/CreditList.svelte";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionDetailPageData } from "#lib/library/page-loads.ts";
  import { useCollectionRedirect } from "#lib/library/redirect.svelte.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagChips from "#lib/tags/TagChips.svelte";

  const app = useApp();
  const client = app.client;

  const albumId = $derived(page.params.id ?? "");
  const data = $derived(collectionDetailPageData(app.library.contents, albumId));
  const collection = $derived(data.detail?.collection);
  const tracks = $derived(data.detail?.tracks ?? []);
  const attachmentCount = $derived(
    collection ? app.library.albumAttachments(collection.id).length : 0,
  );
  const otherCredits = $derived(
    (collection?.credits ?? []).filter((credit) => !isPerformingCredit(credit)),
  );
  const discs = $derived.by(() => {
    const grouped = new Map<number, typeof tracks>();
    for (const track of tracks) {
      const discNumber = track.discNumber ?? 1;
      grouped.set(discNumber, [...(grouped.get(discNumber) ?? []), track]);
    }
    return [...grouped.entries()].toSorted(([left], [right]) => left - right);
  });
  // Total album duration in minutes, computed once all tracks are loaded.
  const minutes = $derived(
    data.complete
      ? Math.max(1, Math.round(tracks.reduce((sum, { duration }) => sum + duration, 0) / 60))
      : null,
  );
  const details = $derived(
    [
      $plural(data.total, { one: "# track", other: "# tracks" }),
      minutes === null ? null : $plural(minutes, { one: "# minute", other: "# minutes" }),
    ]
      .filter(Boolean)
      .join(" · "),
  );

  const redirectState = useCollectionRedirect(app, {
    entityType: "album",
    id: () => albumId,
    missing: () => !collection && !data.pending,
  });
</script>

<svelte:head><title>{collection?.title ?? $t`Album`} · Streamist</title></svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Album`}
      subtitle={collection.artist}
      description={collection.description}
      released={collection.releaseDate
        ? formatReleaseDay(collection.releaseDate, app.user?.locale)
        : collection.year}
      {details}
      subtitleArtists
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={!tracks.length || !data.complete}
          onclick={() => {
            if (tracks[0]) {
              app.player.play(tracks[0], tracks, {
                source: {
                  kind: "album",
                  id: collection.id,
                },
              });
            }
          }}
        >
          <span {...style("icon-ui--play")}></span>
          {$t`Play`}
        </button>
        <CollectionActions {collection} />
      {/snippet}
    </CollectionHero>
    {#if otherCredits.length}
      <div {...style("mb-6")}>
        <CreditList credits={otherCredits} compact />
      </div>
    {/if}
    {#if collection.tags?.length}
      <div {...style("mb-7")}>
        <TagChips tags={collection.tags} />
      </div>
    {/if}
    {#if attachmentCount}
      <a
        {...style("inline-flex mb-7 items-center gap-1.5 text-sm link-muted")}
        href={client.href(`${collectionFilesPath(collection)}#attachments`)}
      >
        <span {...style("icon-lucide--paperclip")}></span>
        {$plural(attachmentCount, { one: "# attachment", other: "# attachments" })}
      </a>
    {/if}
    {#if discs.length > 1}
      <div {...style("grid gap-9")} data-list-group>
        {#each discs as [discNumber, discTracks]}
          <section aria-labelledby={`disc-${discNumber}`}>
            <h2 {...style("mb-3 text-lg font-semibold tracking-tight")} id={`disc-${discNumber}`}>
              {$t`Disc ${String(discNumber)}`}
            </h2>
            <TrackList
              tracks={discTracks}
              queue={tracks}
              source={{
                kind: "album",
                id: collection.id,
              }}
              showAlbum={false}
            />
          </section>
        {/each}
      </div>
    {:else}
      <TrackList
        {tracks}
        source={{
          kind: "album",
          id: collection.id,
        }}
        showAlbum={false}
      />
    {/if}
  </div>
{:else if data.pending || redirectState.checking}
  <LibraryLoading />
{:else}
  <div {...style("page-container empty-state")}>
    <h1 {...style("not-found-title")}>
      {$t`Album not found`}
    </h1>
    <a href={client.href("/albums")}>
      {$t`Return to albums`}
    </a>
  </div>
{/if}
