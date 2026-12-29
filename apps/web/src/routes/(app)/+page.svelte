<script lang="ts">
  import { playbackSummary } from "@streamist/core/playback";
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink, collectionPath } from "#lib/library/collection-ref.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import EmptyLibrary from "#lib/library/EmptyLibrary.svelte";
  import { homePageData } from "#lib/library/home.ts";
  import HomeFeatureLoading from "#lib/library/HomeFeatureLoading.svelte";
  import HomeLoading from "#lib/library/HomeLoading.svelte";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import { useTracks, useView } from "#lib/library/use-library.svelte.ts";
  import { appearance } from "#lib/loading/load.ts";
  import LoadState from "#lib/loading/LoadState.svelte";
  import { recentTracks } from "#lib/playback/recent-tracks.ts";
  import PageHeaderSource from "#lib/shell/PageHeaderSource.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";

  const app = useApp();
  const client = app.client;
  const view = useView(app.library, () => "home");

  const data = $derived(homePageData(view.contents));
  const looks = $derived(appearance(view.state));
  /** Track IDs from the live playback hub session, or from SSR data before the hub connects. */
  const playedIds = $derived.by(() => {
    const live = app.player.hub.session;
    if (live) {
      return playbackSummary(live).trackIds;
    }
    // SSR read the playback hub for the profile active during rendering, which another tab may
    // have since switched.
    const page = app.renderedPlayback;
    return page &&
      (app.activeProfileId === null || !page.profileId || page.profileId === app.activeProfileId)
      ? page.summary.trackIds
      : [];
  });
  const byId = $derived(new Map(data.tracks.map((track) => [track.id, track])));
  const trackOf = useTracks(app.library, () => playedIds.slice(0, 5));
  const trackById = {
    get: (id: string) => byId.get(id) ?? trackOf(id) ?? undefined,
  };
  /** Whether playback history is still loading, preventing fallback tracks from flashing in its place. */
  const waiting = $derived(
    !app.player.current &&
      playedIds[0] !== undefined &&
      trackOf(playedIds[0]) === undefined &&
      !byId.has(playedIds[0]),
  );
  /** Cached library entity counts available before the home page loads. */
  const known = $derived(app.library.counts);
  const recentlyPlayed = $derived.by(() => {
    const tracks = recentTracks(app.player.current, playedIds, trackById, 5);
    return tracks.length ? tracks : data.tracks.slice(0, 5);
  });
  const resumeTrack = $derived(recentlyPlayed[0]);
  const playing = $derived(app.player.playing && app.player.current?.id === resumeTrack?.id);
  const remainingTracks = $derived(recentlyPlayed.slice(1));

  const recentTrack = style.ref("item");
  const home = style.ref("home");
  // Breakpoint below which the featured item stacks vertically instead of side-by-side.
  const homeCompact = style.when(home.at("width < 36rem"));
</script>

<svelte:head>
  <title>{$t`Home`} · Streamist</title>
</svelte:head>

<div {...style(home, home.asContainer("inline-size"), "page-container")}>
  {#if looks === "failed" || (looks === "waiting" && known?.track !== 0)}
    <LoadState of={view}>
      {#snippet loading()}
        <HomeLoading albums={known?.album ?? null} tracks={known?.track ?? null} />
      {/snippet}
    </LoadState>
  {:else if data.trackCount}
    {#if waiting}
      <HomeFeatureLoading others={Math.min(3, data.trackCount - 1)} />
    {:else if resumeTrack}
      {const track = $derived(resumeTrack)}
      <PageHeaderSource {@attach actionMenuOnContextMenu} {...style("mb-4")} title={track.title}>
        <div {...style("home-feature", { [homeCompact]: "home-feature-compact" })}>
          <a
            {...style("home-cover", { [homeCompact]: "home-cover-compact" })}
            href={client.href(
              track.albumId ? collectionPath({ kind: "album", id: track.albumId }) : "/tracks",
            )}
            aria-label={track.album}
            data-action-menu-link
          >
            <Artwork
              id={track.albumId ?? track.id}
              title={track.album}
              artwork={track.artwork}
              size="feature"
            />
          </a>
          <div {...style("home-copy", { [homeCompact]: "home-copy-compact" })}>
            <h1
              {...style(
                "line-clamp-2 phrase-wrap home-title",
                !writesWithoutSpaces(track.title) && "text-balance",
                { [homeCompact]: "home-title-compact" },
              )}
              lang={track.lang}
            >
              {track.title}
            </h1>
            <p
              {...style("truncate mt-3 text-base text-white/85", {
                [home.at("width >= 32rem")]: "text-lg",
              })}
            >
              <!-- The hero is dark in both themes, so its links keep the color of the text. -->
              <ArtistLine
                {...style("text-inherit -outline-offset-2 actionable:afvh:text-inherit")}
                text={track.artist}
                credits={track.credits}
                artistId={track.primaryArtistId}
              />
              <span {...style("mx-2 text-white/55")}>/</span>
              <a
                {...style("-outline-offset-2 actionable:afvh:underline")}
                {...
                  track.albumId
                    ? collectionLink(client, { kind: "album", id: track.albumId })
                    : { href: client.href("/tracks") }
                }
              >
                {track.album}
              </a>
            </p>
            <button
              {...style("home-play", { [homeCompact]: "home-play-compact" })}
              type="button"
              onclick={() => {
                void app.player.toggleInAlbum(track);
              }}
            >
              <span {...style(playing ? "icon-ui--pause" : "icon-ui--play")}></span>
              {playing
                ? $t`Pause`
                : app.player.current?.id === track.id
                  ? $t`Resume listening`
                  : $t`Play`}
            </button>
          </div>
        </div>
        <TrackActions {track} context="home-feature" contextMenu />
      </PageHeaderSource>
    {/if}
    {#if !waiting && remainingTracks.length}
      <section
        {...style("grid pb-3 grid-cols-3 gap-6 border-line border-b", {
          [home.at("24rem <= width < 56.3125rem")]: "grid-cols-2",
          [home.at("width < 24rem")]: "grid-cols-1",
        })}
      >
        {#each remainingTracks.slice(0, 3) as track, index}
          <div
            {@attach actionMenuOnContextMenu}
            {...style(
              recentTrack,
              "relative flex min-w-0 press-card",
              index === 2 && { [home.at("width < 56.3125rem")]: "hidden" },
              index === 1 && { [home.at("width < 24rem")]: "hidden" },
            )}
          >
            <!-- The button covers the item and plays it; the artist links lie above it. -->
            <button
              {...style("absolute inset-0 rounded-ui-sm")}
              type="button"
              aria-label={
                app.player.playing && app.player.current?.id === track.id
                  ? $t`Pause ${track.title}`
                  : $t`Play ${track.title}`
              }
              onclick={() => {
                app.player.toggleInAlbum(track);
              }}
            ></button>
            <div
              {...style(
                "relative flex min-w-0 py-2 flex-1 items-center gap-3 text-left pointer-events-none",
                {
                  [recentTrack(
                    "or(has-[>button:hover],has-[>button:active],has-[[data-action-popover]:popover-open],has-[dialog[open]])",
                  )]: "text-accent-text",
                },
              )}
            >
              <Artwork
                id={track.albumId ?? track.id}
                title={track.album}
                artwork={track.artwork}
                size="row"
              />
              <span {...style("flex-copy")}>
                <strong {...style("line-clamp-2 leading-tight")}>
                  {track.title}
                </strong>
                <!-- The padding keeps truncation from clipping the focus ring of an artist link. -->
                <small {...style("truncate -m-0.5 p-0.5 text-muted")}>
                  <ArtistLine
                    {...style("pointer-events-auto")}
                    text={track.artist}
                    credits={track.credits}
                    artistId={track.primaryArtistId}
                  />
                </small>
              </span>
              <span
                {...style("icon-ui--play mr-2 flex-none text-muted", {
                  [recentTrack(
                    "or(hover,has-[:focus-visible],has-[[data-action-popover]:popover-open],has-[dialog[open]])",
                  )]: "text-accent-text",
                })}
              ></span>
            </div>
            <TrackActions {track} context="home-recent" contextMenu />
          </div>
        {/each}
      </section>
    {/if}
    {#if data.recentlyAdded.length}
      <section {...style("mt-8")}>
        <header {...style("section-heading-row")}>
          <h2>
            {$t`Recently added`}
          </h2>
          <a
            {...style("inline-flex items-center gap-1.5 text-xs link-muted")}
            href={client.href("/albums")}
          >
            {$t`View all`}
            <span {...style("icon-lucide--arrow-right")}></span>
          </a>
        </header>
        <CollectionGrid collections={data.recentlyAdded} rows={1} />
      </section>
    {/if}
    <section {...style("mt-8")}>
      <header {...style("section-heading-row")}>
        <h2>
          {$t`Your tracks`}
        </h2>
        <a
          {...style("inline-flex items-center gap-1.5 text-xs link-muted")}
          href={client.href("/tracks")}
        >
          {$t`View all`}
          <span {...style("icon-lucide--arrow-right")}></span>
        </a>
      </header>
      <!-- These are the first of all tracks, so the rest of the library follows them. -->
      <TrackList
        tracks={data.tracks.slice(0, 5)}
        source={{
          kind: "library",
          id: null,
        }}
      />
    </section>
  {:else}
    <EmptyLibrary hero />
  {/if}
</div>
