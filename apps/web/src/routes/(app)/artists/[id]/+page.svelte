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
  import LoadFailed from "#lib/library/LoadFailed.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import { MAX_COLUMNS } from "#lib/ui/virtual/first-draw.ts";

  const app = useApp();
  const client = app.client;
  const data = useCollectionPage(app, "artist");

  const collection = $derived(data.collection);
  const sections = $derived(
    collection && !data.pending ? artistPageSections(data.contents, collection.id) : null,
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
  const subtitle = $derived(
    $plural(collection?.creditedTrackCount ?? data.total, {
      one: "# track in your library",
      other: "# tracks in your library",
    }),
  );
</script>

<svelte:head><title>{collection?.title ?? $t`Artist`} · Streamist</title></svelte:head>

{#if collection}
  <div {...style("page-container")}>
    <CollectionHero {collection} eyebrow={$t`Artist`} {subtitle}>
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={!(data.complete ? playableTracks.length : data.total)}
          onclick={() => {
            const source = {
              kind: "artist",
              id: collection.id,
            } as const;
            if (!data.complete) {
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
              trackNotes={creditedTrackNotes}
            />
          {/if}
        </section>
      {/if}
    {:else if !data.failed && data.rows.length}
      <!-- Artists with tracks of their own nearly always have an album. -->
      <section {...style("mt-15")} aria-busy="true">
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Albums`}
          </h2>
        </header>
        <CollectionGrid
          collections={data.rows.slice(0, MAX_COLUMNS).map(() => undefined)}
          kind="album"
          rows={1}
        />
      </section>
      <section {...style("mt-15")} aria-busy="true">
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Tracks`}
          </h2>
        </header>
        <TrackList tracks={data.rows} />
      </section>
    {/if}
    {#if data.failed}
      <LoadFailed onretry={data.retry} />
    {/if}
  </div>
{:else if data.failed}
  <LoadFailed onretry={data.retry} />
{:else if data.pending}
  <CollectionLoading kind="artist" />
{:else}
  <div {...style("page-container empty-state")}>
    <h1 {...style("not-found-title")}>
      {$t`Artist not found`}
    </h1>
    <a href={client.href("/artists")}>
      {$t`Return to artists`}
    </a>
  </div>
{/if}
