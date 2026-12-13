<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style, type StyleProps } from "stillwind/svelte";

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

  function time(seconds: number): string {
    const safe = Math.max(0, Math.floor(seconds));
    return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
  }
</script>

<div
  data-progress-transition={transition}
  {...style(
    { "playback-progress-named:": playbackTransition.for("progress") },
    style.forward({ class: className, style: inline }),
  )}
>
  {#if showTimes && layout === "inline"}
    <div {...style("flex items-center gap-2 text-muted text-xs tabular-nums")}>
      <span
        {...style("text-right", {
          "playback-progress-named:": playbackTransition.for("progress-position"),
        })}>{time(displayedValue)}</span
      >
      <Slider
        {...style("min-w-0 flex-1", {
          "playback-progress-named:": playbackTransition.for("progress-bar"),
        })}
        label={$t`Playback position`}
        value={displayedValue}
        max={duration}
        oninput={(value) => (preview = value)}
        onchange={commit}
        oncancel={() => (preview = undefined)}
      />
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-duration") })}
        >{time(duration)}</span
      >
    </div>
  {:else}
    <Slider
      {...style({ "playback-progress-named:": playbackTransition.for("progress-bar") })}
      label={$t`Playback position`}
      value={displayedValue}
      max={duration}
      oninput={(value) => (preview = value)}
      onchange={commit}
      oncancel={() => (preview = undefined)}
    />
  {/if}
  {#if showTimes && layout === "stacked"}
    <div {...style("flex mt-1 justify-between text-muted text-xs tabular-nums")}>
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-position") })}
        >{time(displayedValue)}</span
      >
      <span {...style({ "playback-progress-named:": playbackTransition.for("progress-duration") })}
        >{time(duration)}</span
      >
    </div>
  {/if}
</div>
