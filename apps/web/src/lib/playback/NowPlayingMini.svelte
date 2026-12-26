<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";

  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";
  import { TrackSwipe } from "./track-swipe.svelte.ts";
  import TrackSwiper from "./TrackSwiper.svelte";

  let { class: className, style: inline }: StyleProps = $props();

  const app = useApp();
  const playback = app.player.presentation;

  // The same gesture as the cover on the first page: the track slides away to the next one.
  const swipe = new TrackSwipe(app.player);
</script>

{#if playback.current}
  <div
    {...style(
      "flex overflow-hidden min-w-0 items-center gap-3 text-left",
      style.forward({ class: className, style: inline ?? null }),
    )}
  >
    <div {@attach swipe.gesture} {...style("min-w-0 flex-1 touch-pan-y")}>
      <TrackSwiper {swipe} track={playback.current}>
        {#snippet pane(track)}
          <div {...style("flex min-w-0 items-center gap-3")}>
            <Artwork
              id={track.albumId ?? track.id}
              title={track.album}
              artwork={track.artwork}
              size="row"
            />
            <div {...style("min-w-0 flex-1")}>
              <p {...style("truncate font-semibold")}>
                {track.title}
              </p>
              <p {...style("truncate text-sm text-muted")}>
                {track.artist}
              </p>
            </div>
          </div>
        {/snippet}
      </TrackSwiper>
    </div>
    <button
      {...style("flex-none button-playback button-size-lg")}
      type="button"
      aria-label={playback.playing ? $t`Pause` : $t`Play`}
      onclick={() => {
        playback.toggle();
      }}
    >
      <PlaybackToggleIcon {...style("size-5")} playing={playback.playing} />
    </button>
  </div>
{/if}
