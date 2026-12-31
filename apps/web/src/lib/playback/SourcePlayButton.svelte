<script lang="ts">
  import type { PlaybackContext } from "@streamist/core/playback";
  import type { ListedTrack } from "@streamist/player";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  import PlaybackToggleIcon from "./PlaybackToggleIcon.svelte";

  let {
    source,
    queue,
    label = $t`Play`,
    disabled = false,
  }: {
    source: PlaybackContext;
    /** The tracks of `source`, or a function that is called when playback starts. */
    queue: readonly ListedTrack[] | (() => Promise<readonly ListedTrack[]>);
    /** What the button says while something else is in the queue. */
    label?: string;
    disabled?: boolean;
  } = $props();

  const app = useApp();

  const state = $derived(app.player.stateOf(source));
  const labels = $derived({
    other: label,
    playing: $t`Pause`,
    paused: $t`Resume`,
  });
</script>

<!-- Main play button of a page: plays, pauses or resumes what the page shows. -->
<button
  {...style("button-primary")}
  type="button"
  {disabled}
  onclick={() => {
    void app.player.toggleListed(source, queue);
  }}
>
  <!-- All labels take up space, so that the button keeps its width. -->
  <span {...style("grid")}>
    {#each Object.entries(labels) as [key, text] (key)}
      <span
        {...style(
          "flex items-center justify-center gap-2 [grid-area:1/1] data-[shown=false]:invisible",
        )}
        data-shown={key === state}
      >
        <PlaybackToggleIcon playing={key === "playing"} />
        {text}
      </span>
    {/each}
  </span>
</button>
