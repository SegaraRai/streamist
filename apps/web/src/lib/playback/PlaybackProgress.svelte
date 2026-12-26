<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

  import { formatDuration } from "#lib/library/duration.ts";
  import { playbackTransition } from "#lib/shell/view-transitions.ts";
  import Slider from "#lib/ui/Slider.svelte";

  let {
    value,
    duration,
    onseek,
    transition = "none",
    showTimes = true,
    layout = "stacked",
    class: className,
    style: inline,
  }: StyleProps & {
    value: number;
    duration: number;
    onseek: (value: number) => void;
    transition?: "active" | "player" | "none";
    showTimes?: boolean;
    layout?: "inline" | "stacked";
  } = $props();
  let preview = $state<number>();
  const displayedValue = $derived(preview ?? value);

  function commit(position: number) {
    preview = undefined;
    onseek(position);
  }
</script>

<div
  data-progress-transition={transition}
  {...style(
    { "playback-progress-named:": playbackTransition.for("progress") },
    style.forward({ class: className, style: inline ?? null }),
  )}
>
  {#if showTimes && layout === "inline"}
    <div {...style("flex items-center gap-2 text-xs text-muted tabular-nums")}>
      <span
        {...style("text-right", {
          "playback-progress-named:": playbackTransition.for("progress-position"),
        })}
      >
        {formatDuration(displayedValue)}
      </span>
      <Slider
        {...style("min-w-0 flex-1", {
          "playback-progress-named:": playbackTransition.for("progress-bar"),
        })}
        label={$t`Playback position`}
        value={displayedValue}
        max={duration}
        valueText={`${formatDuration(displayedValue)} / ${formatDuration(duration)}`}
        oninput={(value) => (preview = value)}
        onchange={commit}
        oncancel={() => (preview = undefined)}
      />
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-duration") })}>
        {formatDuration(duration)}
      </span>
    </div>
  {:else}
    <Slider
      {...style({ "playback-progress-named:": playbackTransition.for("progress-bar") })}
      label={$t`Playback position`}
      value={displayedValue}
      max={duration}
      valueText={`${formatDuration(displayedValue)} / ${formatDuration(duration)}`}
      oninput={(value) => (preview = value)}
      onchange={commit}
      oncancel={() => (preview = undefined)}
    />
  {/if}
  {#if showTimes && layout === "stacked"}
    <div {...style("flex mt-1 justify-between text-xs text-muted tabular-nums")}>
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-position") })}>
        {formatDuration(displayedValue)}
      </span>
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-duration") })}>
        {formatDuration(duration)}
      </span>
    </div>
  {/if}
</div>
