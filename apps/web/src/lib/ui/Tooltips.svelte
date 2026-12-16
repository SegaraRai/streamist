<!--
  The tooltips of the whole page. Icon buttons and icons name themselves with `aria-label` for
  assistive technology; this shows that name to a mouse or keyboard user who rests on them, so that
  no control has to ask for a tooltip. Touch shows none.
-->
<script lang="ts">
  import { style } from "stillwind/svelte";
  import { onMount, tick } from "svelte";

  import { tooltipTarget } from "./tooltip-target.ts";

  const DELAY = 600;
  /** Moving on from one tooltip to the next shows it at once, as a menu bar does. */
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
        // Measured with its new text.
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

  /** Above the element, or below it where the top of the screen is too near. */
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
