<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  import { clampPanelSize } from "./panel-size.ts";

  let {
    value,
    min,
    max,
    step = 8,
    direction: resizeDirection = 1,
    label,
    onvalue,
    open,
    class: className,
    style: inline,
  }: StyleProps & {
    value: number;
    min: number;
    max: number;
    step?: number;
    direction?: 1 | -1;
    label: string;
    onvalue: (value: number, commit: boolean) => void;
    /** Whether the panel it resizes is open, for a handle that moves with its panel. */
    open?: boolean;
  } = $props();

  let element = $state<HTMLButtonElement>();
  let startX = 0;
  let startValue = 0;
  let currentValue = 0;

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) {
      return;
    }
    startX = event.clientX;
    startValue = value;
    currentValue = value;
    element?.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function pointerMove(event: PointerEvent) {
    if (!element?.hasPointerCapture(event.pointerId)) {
      return;
    }
    currentValue = clampPanelSize(
      startValue + (event.clientX - startX) * resizeDirection,
      min,
      max,
    );
    onvalue(currentValue, false);
  }

  function finish(event: PointerEvent) {
    if (!element?.hasPointerCapture(event.pointerId)) {
      return;
    }
    element.releasePointerCapture(event.pointerId);
    onvalue(currentValue, true);
  }

  function keyDown(event: KeyboardEvent) {
    const keyDirection = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const next =
      event.key === "Home"
        ? min
        : event.key === "End"
          ? max
          : keyDirection
            ? clampPanelSize(value + keyDirection * step * resizeDirection, min, max)
            : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    onvalue(next, true);
  }
</script>

<!-- Centered on the edge of its panel, whose border is the line at rest. In use, a line of its own
     covers that border exactly, and is twice as wide while the keyboard has it, which has no pointer
     to show the place. It goes from the top to the bottom of the window, which leaves no place for a
     tooltip. -->
<button
  bind:this={element}
  {...style(
    "w-2 p-0 bg-transparent border-0 outline-none cursor-col-resize touch-none select-none",
    "before:absolute before:inset-y-0 before:w-px before:transition-colors",
    "focus-visible:before:w-0.5",
    "actionable:afvh:before:bg-accent",
    resizeDirection === 1 ? "before:left-[calc(50%-1px)]" : "before:right-[calc(50%-1px)]",
    style.forward({ class: className, style: inline ?? null }),
  )}
  type="button"
  aria-label={`${label}: ${value}px`}
  data-tooltip=""
  data-open={open}
  onpointerdown={pointerDown}
  onpointermove={pointerMove}
  onpointerup={finish}
  onpointercancel={finish}
  onkeydown={keyDown}
></button>
