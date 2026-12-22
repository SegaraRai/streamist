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

<button
  bind:this={element}
  {...style(
    "p-0 bg-transparent border-0 touch-none select-none",
    style.forward({ class: className, style: inline }),
  )}
  type="button"
  aria-label={`${label}: ${value}px`}
  data-open={open}
  onpointerdown={pointerDown}
  onpointermove={pointerMove}
  onpointerup={finish}
  onpointercancel={finish}
  onkeydown={keyDown}
></button>
