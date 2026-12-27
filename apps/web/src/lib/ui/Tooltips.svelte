<!--
  Global tooltip host. Displays `aria-label` or `data-tooltip` text for icon buttons and truncated
  labels on mouse hover or keyboard focus-visible. Disabled for touch pointers.
-->
<script lang="ts">
  import { style } from "stillwind/svelte";
  import { onMount, tick } from "svelte";

  import { tooltipTarget } from "./tooltip-target.ts";

  const DELAY = 600;
  /** Grace period (ms) after hiding a tooltip during which the next tooltip opens immediately. */
  const WARM_FOR = 400;
  const MARGIN = 8;

  let tip = $state<HTMLElement>();
  let text = $state("");
  let target: Element | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hiddenAt = 0;

  const asElement = (node: EventTarget | null) => (node instanceof Element ? node : null);

  function show(element: Element, label: string, delay: number) {
    clearTimeout(timer);
    target = element;
    timer = setTimeout(
      async () => {
        if (!tip || !element.isConnected) {
          return;
        }
        text = label;
        // Wait for DOM update so tooltip dimensions reflect the new text before positioning.
        await tick();
        if (target !== element) {
          return;
        }
        tip.showPopover();
        place(element);
      },
      Date.now() - hiddenAt < WARM_FOR ? 0 : delay,
    );
  }

  function hide() {
    clearTimeout(timer);
    if (tip?.matches(":popover-open")) {
      tip.hidePopover();
      hiddenAt = Date.now();
    }
    target = null;
  }

  /** Positions the tooltip above `element`, flipping below if insufficient space at the top edge. */
  function place(element: Element) {
    if (!tip) {
      return;
    }
    const anchor = element.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const above = anchor.top - height - MARGIN;
    const top = above >= MARGIN ? above : anchor.bottom + MARGIN;
    const left = Math.min(
      Math.max(MARGIN, anchor.left + anchor.width / 2 - width / 2),
      innerWidth - width - MARGIN,
    );
    tip.style.translate = `${Math.round(left)}px ${Math.round(top)}px`;
  }

  onMount(() => {
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") {
        return;
      }
      const found = tooltipTarget(asElement(event.target));
      if (found?.element === target) {
        return;
      }
      hide();
      if (found) {
        show(found.element, found.text, DELAY);
      }
    };
    const focus = (event: FocusEvent) => {
      const found = tooltipTarget(asElement(event.target));
      if (found && (event.target as Element).matches(":focus-visible")) {
        show(found.element, found.text, DELAY / 2);
      } else {
        hide();
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
        hide();
      }
    };
    const options = { capture: true, passive: true };
    addEventListener("pointerover", over, options);
    addEventListener("pointerdown", hide, options);
    addEventListener("focusin", focus, options);
    addEventListener("focusout", hide, options);
    addEventListener("keydown", key, options);
    addEventListener("scroll", hide, options);
    addEventListener("blur", hide);
    return () => {
      hide();
      removeEventListener("pointerover", over, options);
      removeEventListener("pointerdown", hide, options);
      removeEventListener("focusin", focus, options);
      removeEventListener("focusout", hide, options);
      removeEventListener("keydown", key, options);
      removeEventListener("scroll", hide, options);
      removeEventListener("blur", hide);
    };
  });
</script>

<div
  bind:this={tip}
  {...style(
    "fixed top-0 right-auto bottom-auto left-0 m-0 max-w-64 px-2 py-1 text-xs text-ink bg-raised rounded-ui-sm border border-line shadow-soft pointer-events-none",
    "not-[:popover-open]:hidden",
  )}
  popover="manual"
  aria-hidden="true"
>
  {text}
</div>
