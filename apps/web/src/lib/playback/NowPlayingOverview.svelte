<script lang="ts">
  import { goto } from "$app/navigation";
  import type { Track } from "@streamist/client";
  import { writesWithoutSpaces } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import ArtistLine from "#lib/library/ArtistLine.svelte";
  import { collectionLink } from "#lib/library/collection-ref.ts";
  import { creditRoleNames } from "#lib/library/credit-role-names.ts";
  import { playbackArtworkTransition, playbackTransition } from "#lib/shell/view-transitions.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";

  import { currentLyricsLine } from "./lyrics-line.svelte.ts";
  import { runPlaybackViewTransition } from "./playback-view-transition.ts";

  const LYRICS_LINES = 6;

  let {
    track,
  }: {
    track: Track;
  } = $props();

  const app = useApp();
  const client = app.client;
  const playback = app.player.presentation;
  const lyricsLine = currentLyricsLine(playback);

  // Start one line before the active line so the currently sung line stays visible with context.
  const firstLine = $derived(
    Math.max(
      0,
      Math.min(lyricsLine.index - 1, (playback.lyrics?.lines?.length ?? 0) - LYRICS_LINES),
    ),
  );

  async function openFullPlayer(event: MouseEvent) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    app.player.ui.returnUrl = `${location.pathname}${location.search}${location.hash}`;
    app.player.ui.viewTransitionTarget = "sidebar";
    await tick();
    await runPlaybackViewTransition(() => goto(client.href("/now-playing")));
  }
</script>

<div {...style("text-center select-text now-playing-panel-bottom now-playing-panel-inset")}>
  <a
    {...style(
      "grid mx-auto w-full place-items-center rounded-xl transition-transform select-none motion-reduce:transition-none actionable:ah:scale-[1.01]",
      { "playback-sidebar:": playbackArtworkTransition.for("artwork") },
    )}
    href={client.href("/now-playing")}
    aria-label={$t`Open Now Playing`}
    onclick={(event) => {
      void openFullPlayer(event);
    }}
  >
    <Artwork
      id={track.albumId ?? track.id}
      title={track.album}
      artwork={playback.artwork ?? undefined}
      size="sidebar"
    />
  </a>
  <a
    {...style(
      "line-clamp-2 mx-auto mt-5 max-w-[24ch] text-xl leading-snug font-bold phrase-wrap link",
      !writesWithoutSpaces(track.title) && "text-balance",
    )}
    href={client.href("/now-playing")}
    onclick={(event) => {
      void openFullPlayer(event);
    }}
  >
    <span
      {...style({ "playback-sidebar:": playbackTransition.for("text-title") })}
      lang={track.lang}
    >
      {track.title}
    </span>
  </a>
  <span {...style("block truncate mt-2 text-muted")}>
    <span {...style({ "playback-sidebar:": playbackTransition.for("text-artist") })}>
      <ArtistLine text={track.artist} credits={track.credits} artistId={track.primaryArtistId} />
    </span>
  </span>
  {#if track.albumId}
    <a
      {...style("block truncate mt-1 text-sm link-muted")}
      {...collectionLink(client, { kind: "album", id: track.albumId })}
    >
      <span {...style({ "playback-sidebar:": playbackTransition.for("text-album") })}>
        {track.album}
      </span>
    </a>
  {:else}
    <span {...style("block truncate mt-1 text-sm text-muted")}>
      <span {...style({ "playback-sidebar:": playbackTransition.for("text-album") })}>
        {track.album}
      </span>
    </span>
  {/if}

  {#if playback.lyrics}
    <section {...style("mt-6 pt-5 text-left border-line border-t")}>
      <h2 {...style("font-semibold")}>
        {$t`Lyrics`}
      </h2>
      {#if playback.lyrics.lines}
        <div {...style("overflow-hidden mt-3 h-36 leading-6 whitespace-pre-wrap")}>
          {#each
            playback.lyrics.lines.slice(firstLine, firstLine + LYRICS_LINES) as {
              text,
            }, offset (firstLine + offset)
          }
            <p
              {...style("text-muted transition-colors duration-300 aria-current:text-ink")}
              aria-current={firstLine + offset === lyricsLine.index ? "true" : undefined}
            >
              {text || "\u00a0"}
            </p>
          {/each}
        </div>
      {:else}
        <p {...style("line-clamp-6 mt-3 text-muted leading-6 whitespace-pre-wrap")}>
          {playback.lyrics.text}
        </p>
      {/if}
    </section>
  {/if}

  {#if playback.credits.length}
    <section {...style("mt-5 pt-5 text-left border-line border-t")}>
      <h2 {...style("font-semibold")}>
        {$t`Credits`}
      </h2>
      <div {...style("grid mt-3 gap-2 text-sm")}>
        {#each playback.credits.slice(0, 3) as credit}
          <p {...style("grid grid-cols-[minmax(0,1fr)_auto] gap-3")}>
            <a
              {...style("truncate link")}
              {...collectionLink(client, { kind: "artist", id: credit.artistId })}
            >
              {credit.creditedAs ?? credit.artistName}
            </a>
            <span {...style("text-muted")}>
              {credit.roleLabel ?? $t(creditRoleNames[credit.role])}
            </span>
          </p>
        {/each}
      </div>
    </section>
  {/if}

  <a
    {...style(
      "inline-flex mx-auto mt-6 min-h-11 px-4 items-center justify-center gap-2 text-sm font-semibold rounded-full select-none link-muted",
    )}
    href={client.href("/now-playing")}
    onclick={(event) => {
      void openFullPlayer(event);
    }}
  >
    <span {...style("icon-lucide--maximize-2")}></span>
    {$t`Open full player`}
  </a>
</div>
