<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import CollectionGrid from "#lib/library/CollectionGrid.svelte";
  import { recentTrackIds } from "#lib/library/history.ts";
  import LibraryLoading from "#lib/library/LibraryLoading.svelte";
  import { homePageData } from "#lib/library/page-loads.ts";
  import TrackActions from "#lib/library/TrackActions.svelte";
  import TrackList from "#lib/library/TrackList.svelte";
  import PageHeaderSource from "#lib/shell/PageHeaderSource.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import type { Track } from "#lib/types.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import { actionMenuOnContextMenu } from "#lib/ui/context-menu.ts";

  const app = useApp();
  const client = app.client;

  const data = $derived(homePageData(await getAppData()));

  let mounted = $state(false);
  let recentlyPlayed = $state<Track[] | null>(null);

  onMount(() => {
    mounted = true;
  });

  $effect(() => {
    if (!mounted || app.library.status === "idle" || app.library.status === "loading") {
      return;
    }
    if (app.library.status !== "ready" || !app.user) {
      recentlyPlayed = data.tracks;
      return;
    }
    const tracksById = new Map(app.library.tracks.map((track) => [track.id, track]));
    const recent = recentTrackIds(client, app.user.id)
      .flatMap((id) => {
        const track = tracksById.get(id);
        return track ? [track] : [];
      })
      .slice(0, 5);
    recentlyPlayed = recent.length ? recent : data.tracks;
  });

  const resumeTrack = $derived(app.player.current ?? recentlyPlayed?.[0] ?? data.tracks[0]);
  const remainingTracks = $derived(recentlyPlayed?.filter((track) => track.id !== resumeTrack?.id));

  const recentTrack = style.ref("item");
  const home = style.ref("home");
  // Narrower than the feature's side-by-side layout.
  const homeCompact = style.when(home.at("width < 36rem"));
</script>

<svelte:head><title>{$t`Home`} · Streamist</title></svelte:head>

<div {...style(home, home.asContainer("inline-size"), "page-container")}>
  {#if data.pending}
    <LibraryLoading />
  {:else if data.counts.tracks}
    {#if resumeTrack}
      {@const track = resumeTrack}
      <PageHeaderSource title={track.title} eyebrow={track.artist} {...style("mb-4")}>
        <div {...style("home-feature", { [homeCompact]: "home-feature-compact" })}>
          <a
            {...style("home-cover", { [homeCompact]: "home-cover-compact" })}
            href={client.href(
              track.albumId ? `/albums/${encodeURIComponent(track.albumId)}` : "/tracks",
            )}
            aria-label={track.album}
          >
            <Artwork
              id={track.albumId ?? track.id}
              title={track.album}
              artwork={track.artwork}
              size="feature"
            />
          </a>
          <div {...style("home-copy", { [homeCompact]: "home-copy-compact" })}>
            <h1 {...style("line-clamp-2 home-title", { [homeCompact]: "home-title-compact" })}>
              {track.title}
            </h1>
            <p
              {...style("truncate mt-3 text-base text-white/85", {
                [home.at("width >= 32rem")]: "text-lg",
              })}
            >
              {track.artist}
              <span {...style("mx-2 text-white/55")}>/</span>
              <a
                {...style("-outline-offset-2 hover:underline")}
                href={client.href(
                  track.albumId ? `/albums/${encodeURIComponent(track.albumId)}` : "/tracks",
                )}
              >
                {track.album}
              </a>
            </p>
            <button
              {...style("home-play", { [homeCompact]: "home-play-compact" })}
              type="button"
              onclick={() => {
                app.player.toggleTrack(track, recentlyPlayed ?? data.tracks);
              }}
            >
              <span {...style(app.player.playing ? "icon-pause-solid" : "icon-play-solid")}></span>
              {app.player.playing
                ? $t`Pause`
                : app.player.current
                  ? $t`Resume listening`
                  : $t`Play`}
            </button>
          </div>
        </div>
      </PageHeaderSource>
    {/if}
    {#if remainingTracks?.length}
      <section
        {...style("grid pb-3 grid-cols-3 gap-6 border-line border-b", {
          [home.at("24rem <= width < 56.3125rem")]: "grid-cols-2",
          [home.at("width < 24rem")]: "grid-cols-1",
        })}
      >
        {#each remainingTracks.slice(0, 3) as track, index}
          <div
            use:actionMenuOnContextMenu
            {...style(
              recentTrack,
              "flex min-w-0",
              index === 2 && { [home.at("width < 56.3125rem")]: "hidden" },
              index === 1 && { [home.at("width < 24rem")]: "hidden" },
            )}
          >
            <button
              {...style(
                "flex overflow-hidden min-w-0 py-2 flex-1 items-center gap-3 text-left actionable:ah:text-accent-text",
                { [recentTrack("has-[[data-action-popover]:popover-open]")]: "text-accent-text" },
              )}
              type="button"
              onclick={() => {
                app.player.toggleTrack(track, recentlyPlayed ?? data.tracks);
              }}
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
                <small {...style("truncate text-muted")}>
                  {track.artist}
                </small>
              </span>
              <span
                {...style("mr-2 flex-none text-muted icon-play-solid", {
                  [recentTrack(
                    "or(hover,has-[:focus-visible],has-[[data-action-popover]:popover-open])",
                  )]: "text-accent-text",
                })}
              ></span>
            </button>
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
        <CollectionGrid collections={data.recentlyAdded} />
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
      <TrackList tracks={data.tracks} compact />
    </section>
  {:else}
    <section
      {...style(
        "grid min-h-[55svh] place-content-center justify-items-center gap-3 text-center text-muted",
      )}
    >
      <span {...style("icon-hero icon-lucide--disc-3 mb-3 text-accent-text")}></span>
      <h2>
        {$t`Your library is ready for its first track.`}
      </h2>
      <p>
        {$t`Import audio files or a CUE sheet to get started.`}
      </p>
      {#if app.canManageLibrary}
        <a {...style("mt-3 button-primary")} href={client.href("/upload")}>
          {$t`Import music`}
        </a>
      {/if}
    </section>
  {/if}
</div>
