<script lang="ts">
  import { page } from "$app/state";
  import { Trans, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { artistPageSections } from "#lib/library/artist-page.ts";
  import CollectionActions from "#lib/library/CollectionActions.svelte";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import CollectionHero from "#lib/library/CollectionHero.svelte";
  import { formatCreditRoles } from "#lib/library/credits.ts";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { collectionDetailPageData, libraryOf } from "#lib/library/page-loads.ts";
  import { useCollectionRedirect } from "#lib/library/redirect.svelte.ts";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  const appData = $derived(await getAppData());
  const artistId = $derived(page.params.id ?? "");
  const data = $derived(collectionDetailPageData(appData, artistId));
  const collection = $derived(data.detail?.collection);
  const sections = $derived(
    collection ? artistPageSections(libraryOf(appData), collection.id) : null,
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
  const subtitle = $derived(
    data.total > 0 || !sections?.creditedTracks.length
      ? $plural(data.total, {
          one: "# track in your library",
          other: "# tracks in your library",
        })
      : $plural(sections.creditedTracks.length, {
          one: "# credited track in your library",
          other: "# credited tracks in your library",
        }),
  );

  const redirectState = useCollectionRedirect(app, {
    entityType: "artist",
    id: () => artistId,
    missing: () => !collection && !data.pending,
  });
</script>

<svelte:head><title>{collection?.title ?? $t`Artist`} · Streamist</title></svelte:head>

{#if collection && sections}
  <div {...style("page-container")}>
    <CollectionHero {collection} eyebrow={$t`Artist`} {subtitle}>
      {#snippet actions()}
        <button
          {...style("button-primary")}
          type="button"
          disabled={!playableTracks.length || !data.complete}
          onclick={() => {
            if (playableTracks[0]) {
              app.player.play(playableTracks[0], playableTracks, {
                source: {
                  kind: "artist",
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
    {#if collection.aliases?.length}
      <p {...style("mb-6 text-sm text-muted")}>
        <Trans>
          Also known as: <strong>{collection.aliases.join(", ")}</strong>
        </Trans>
      </p>
    {/if}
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
    {#if sections.creditedTracks.length}
      <section {...style("mt-15")}>
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Credits`}
          </h2>
        </header>
        <TrackList
          tracks={sections.creditedTracks.map(({ track }) => track)}
          trackNotes={creditedTrackNotes}
        />
      </section>
    {/if}
  </div>
{:else if data.pending || redirectState.checking}
  <LibraryLoading />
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
