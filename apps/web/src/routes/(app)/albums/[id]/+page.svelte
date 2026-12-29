<script lang="ts">
  import { isArtistLineCredit } from "@streamist/core/library";
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { formatReleaseDay } from "#lib/dates.ts";
  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import { collectionFilesPath } from "#lib/library/collection-ref.ts";
  import CollectionActions from "#lib/library/CollectionActions.svelte";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import CollectionLoading from "#lib/library/CollectionLoading.svelte";
  import CreditList from "#lib/library/CreditList.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagChips from "#lib/tags/TagChips.svelte";

  const app = useApp();
  const client = app.client;
  const data = useCollectionPage(app, "album");

  const collection = $derived(data.collection);
  const attachmentCount = $derived(
    collection ? app.library.albumAttachments(collection.id).length : 0,
  );
  const otherCredits = $derived(
    (collection?.credits ?? []).filter((credit) => !isArtistLineCredit(credit)),
  );
  const discs = $derived.by(() => {
    const grouped = new Map<number, (typeof data.rows)[number][]>();
    // Place loading entries after loaded tracks.
    let discNumber = 1;
    for (const track of data.rows) {
      discNumber = track ? (track.discNumber ?? 1) : discNumber;
      grouped.set(discNumber, [...(grouped.get(discNumber) ?? []), track]);
    }
    return [...grouped.entries()].toSorted(([left], [right]) => left - right);
  });
  /** Playback context for continuing after a track, even while some tracks are still loading. */
  const queue = async () =>
    data.whole?.tracks ?? (collection ? await app.library.tracksToPlay(collection) : []);
  // Total album duration in minutes, computed once all tracks are loaded.
  const minutes = $derived(
    data.whole
      ? Math.max(
          1,
          Math.round(data.whole.tracks.reduce((sum, { duration }) => sum + duration, 0) / 60),
        )
      : null,
  );
  const details = $derived(
    [
      data.total === null ? null : $plural(data.total, { one: "# track", other: "# tracks" }),
      minutes === null ? null : $plural(minutes, { one: "# minute", other: "# minutes" }),
    ]
      .filter(Boolean)
      .join(" · "),
  );
</script>

<svelte:head>
  <title>{collection?.title ?? $t`Album`} · Streamist</title>
</svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero
      {collection}
      eyebrow={$t`Album`}
      subtitle={collection.artist}
      description={collection.description}
      released={
        collection.releaseDate
          ? formatReleaseDay(collection.releaseDate, app.user?.locale)
          : collection.year
      }
      {details}
      subtitleArtists
    >
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={data.total === 0}
          onclick={() => {
            const source = {
              kind: "album",
              id: collection.id,
            } as const;
            if (!data.whole) {
              void app.player.playListed(app.library.tracksToPlay(collection), source);
            } else if (data.whole.tracks[0]) {
              app.player.play(data.whole.tracks[0], data.whole.tracks, {
                source,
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
              {queue}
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
        tracks={data.rows}
        {queue}
        source={{
          kind: "album",
          id: collection.id,
        }}
        showAlbum={false}
      />
    {/if}
    <!-- Show an error notice if some tracks failed to load. -->
    <LoadState of={data} />
  </div>
{:else}
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionLoading kind="album" />
    {/snippet}
    <div {...style("page-container empty-state")}>
      <h1 {...style("not-found-title")}>
        {$t`Album not found`}
      </h1>
      <a href={client.href("/albums")}>
        {$t`Return to albums`}
      </a>
    </div>
  </LoadState>
{/if}
