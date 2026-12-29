<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  let {
    value,
    max,
    min = 0,
    step = 1,
    label,
    valueText,
    oninput,
    onchange,
    oncancel,
    class: className,
    style: inline,
  }: StyleProps & {
    value: number;
    max: number;
    min?: number;
    step?: number;
    label: string;
    valueText?: string;
    oninput?: (value: number) => void;
    onchange: (value: number) => void;
    oncancel?: () => void;
  } = $props();

  let element = $state<HTMLDivElement>();
  let preview = $state<number>();
  const range = $derived(Math.max(0, max - min));
  const displayedValue = $derived(preview ?? value);
  const normalized = $derived(range ? Math.min(1, Math.max(0, (displayedValue - min) / range)) : 0);

  function normalize(raw: number) {
    const clamped = Math.min(max, Math.max(min, raw));
    const stepped = step > 0 ? Math.round((clamped - min) / step) * step + min : clamped;
    return Math.min(max, Math.max(min, stepped));
  }

  function inputPointer(event: PointerEvent): number | undefined {
    if (!element || max <= min) {
      return undefined;
    }
    const bounds = element.getBoundingClientRect();
    preview = normalize(min + ((event.clientX - bounds.left) / bounds.width) * range);
    oninput?.(preview);
    return preview;
  }

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) {
      return;
    }
    element?.setPointerCapture(event.pointerId);
    inputPointer(event);
  }

  function pointerUp(event: PointerEvent) {
    if (!element?.hasPointerCapture(event.pointerId)) {
      return;
    }
    const next = inputPointer(event);
    element.releasePointerCapture(event.pointerId);
    preview = undefined;
    if (next !== undefined) {
      onchange(next);
    }
  }

  function pointerCancel(event: PointerEvent) {
    if (element?.hasPointerCapture(event.pointerId)) {
      element.releasePointerCapture(event.pointerId);
    }
    preview = undefined;
    oncancel?.();
  }

  function keyDown(event: KeyboardEvent) {
    const largeStep = Math.max(step, range / 10);
    const next =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? value + step
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? value - step
          : event.key === "PageUp"
            ? value + largeStep
            : event.key === "PageDown"
              ? value - largeStep
              : event.key === "Home"
                ? min
                : event.key === "End"
                  ? max
                  : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    onchange(normalize(next));
  }

  const slider = style.ref("slider");
</script>

<div
  bind:this={element}
  {...style(
    slider,
    "relative flex h-5 min-w-12 items-center outline-none cursor-pointer touch-none before:absolute before:inset-x-0 before:-inset-y-px touch:before:-inset-y-2.5",
    { "--value": `${normalized * 100}%` },
    style.forward({ class: className, style: inline }),
  )}
  role="slider"
  tabindex="0"
  aria-label={label}
  aria-valuemin={min}
  aria-valuemax={max}
  aria-valuenow={Math.min(max, Math.max(min, displayedValue))}
  aria-valuetext={valueText}
  onpointerdown={pointerDown}
  onpointermove={(event) => element?.hasPointerCapture(event.pointerId) && inputPointer(event)}
  onpointerup={pointerUp}
  onpointercancel={pointerCancel}
  onkeydown={keyDown}
>
  <span
    {...style(
      "relative overflow-hidden h-1 w-full bg-ink/25 rounded-full slider-track",
      preview !== undefined && "[--slider-cutout:0.5rem]",
      { [slider("or(hover,focus-visible)")]: "[--slider-cutout:0.5rem]" },
    )}
  >
    <span {...style("absolute inset-y-0 left-0 w-(--value) bg-accent rounded-full")}></span>
  </span>
  <span
    {...style(
      "absolute left-(--value) size-3 bg-accent rounded-full -translate-x-1/2 scale-0 transition-transform motion-reduce:transition-none",
      preview !== undefined && "scale-100",
      {
        [slider("or(hover,focus-visible)")]: "scale-100",
        [slider("focus-visible")]: "outline-2 outline-accent-text outline-offset-2",
      },
    )}
  ></span>
</div>
