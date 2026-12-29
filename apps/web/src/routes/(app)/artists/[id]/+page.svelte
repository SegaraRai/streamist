<script lang="ts">
  import { plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { artistPageSections } from "#lib/library/artist-page.ts";
  import ArtistCreditSummary from "#lib/library/ArtistCreditSummary.svelte";
  import { useCollectionPage } from "#lib/library/collection-page.svelte.ts";
  import CollectionActions from "#lib/library/CollectionActions.svelte";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import CollectionLoading from "#lib/library/CollectionLoading.svelte";
  import { formatCreditRoles } from "#lib/library/credit-role-names.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  const app = useApp();
  const client = app.client;
  const data = useCollectionPage(app, "artist");

  const collection = $derived(data.collection);
  /** Full artist details, or null while only list summary metadata is loaded. */
  const sections = $derived(
    collection && data.contents.collections.some(({ id }) => id === collection.id)
      ? artistPageSections(data.contents, collection.id)
      : null,
  );
  const playableTracks = $derived(sections?.playableTracks ?? []);
  const creditedTrackNotes = $derived(
    new Map(
      (sections?.creditedTracks ?? []).map(({ track, credits }) => [
        track.id,
        formatCreditRoles(credits, (message) => $t(message)),
      ]),
    ),
  );
  // Matches the track count shown in the artists list.
  const count = $derived(collection?.creditedTrackCount ?? data.total);
  const subtitle = $derived(
    count === null
      ? $t`Loading…`
      : $plural(count, {
          one: "# track in your library",
          other: "# tracks in your library",
        }),
  );
</script>

<svelte:head>
  <title>{collection?.title ?? $t`Artist`} · Streamist</title>
</svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero {collection} eyebrow={$t`Artist`} {subtitle}>
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={(data.whole ? playableTracks.length : data.total) === 0}
          onclick={() => {
            const source = {
              kind: "artist",
              id: collection.id,
            } as const;
            if (!data.whole) {
              void app.player.playListed(app.library.tracksToPlay(collection), source);
            } else if (playableTracks[0]) {
              app.player.play(playableTracks[0], playableTracks, {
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
    {#if sections}
      <ArtistCreditSummary artist={collection} contents={data.contents} />
      {#if sections.albums.length}
        <section {...style("mt-15")}>
          <header {...style("section-heading-row")}>
            <h2>
              {$t`Albums`}
            </h2>
          </header>
          <CollectionGrid collections={sections.albums} context="artist-albums" />
        </section>
      {/if}
      {#if sections.appearsOn.length}
        <section {...style("mt-15")}>
          <header {...style("section-heading-row")}>
            <h2>
              {$t`Appears on`}
            </h2>
          </header>
          <CollectionGrid collections={sections.appearsOn} context="artist-appears-on" />
        </section>
      {/if}
      {#if sections.tracks.length}
        <section {...style("mt-15")}>
          <header {...style("section-heading-row")}>
            <h2>
              {$t`Tracks`}
            </h2>
          </header>
          <TrackList
            tracks={sections.tracks}
            source={{
              kind: "artist",
              id: collection.id,
            }}
          />
        </section>
      {/if}
      {#if sections.creditedAlbums.length || sections.creditedTracks.length}
        <section {...style("mt-15")}>
          <header {...style("section-heading-row")}>
            <h2>
              {$t`Credits`}
            </h2>
          </header>
          {#if sections.creditedAlbums.length}
            <CollectionGrid collections={sections.creditedAlbums} context="artist-credits" />
          {/if}
          {#if sections.creditedTracks.length}
            <TrackList
              tracks={sections.creditedTracks.map(({ track }) => track)}
              source={{
                kind: "tracks",
                id: null,
              }}
              trackNotes={creditedTrackNotes}
            />
          {/if}
        </section>
      {/if}
    {:else if data.rows.length}
      {#if collection.albumCount !== 0}
        <section {...style("mt-15")} aria-busy="true">
          <header {...style("section-heading-row")}>
            <h2>
              {$t`Albums`}
            </h2>
          </header>
          <!-- Default to one placeholder row when the count is unknown, since artists with tracks usually have at least one album. -->
          <CollectionGrid
            collections={Array.from(
              { length: collection.albumCount ?? MAX_COLUMNS },
              () => undefined,
            )}
            kind="album"
            {...collection.albumCount === undefined && { rows: 1 }}
          />
        </section>
      {/if}
      <section {...style("mt-15")} aria-busy="true">
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Tracks`}
          </h2>
        </header>
        <TrackList tracks={data.rows} />
      </section>
    {/if}
    <!-- Show an error notice if some tracks failed to load. -->
    <LoadState of={data} />
  </div>
{:else}
  <LoadState of={data}>
    {#snippet loading()}
      <CollectionLoading kind="artist" />
    {/snippet}
    <div {...style("page-container empty-state")}>
      <h1 {...style("not-found-title")}>
        {$t`Artist not found`}
      </h1>
      <a href={client.href("/artists")}>
        {$t`Return to artists`}
      </a>
    </div>
  </LoadState>
{/if}
