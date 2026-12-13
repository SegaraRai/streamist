<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { closePopoverOnAction } from "#lib/ui/popover.ts";

  let {
    id,
    label,
    icon,
    children,
  }: {
    id: string;
    label: string;
    icon: StyleProps;
    children: Snippet;
  } = $props();

  const trigger = style.ref("trigger");
</script>

<div {...style(style.anchorScope([trigger]), "relative")}>
  <button {...style(trigger, trigger.asAnchor(), "w-full action-menu-item")} popovertarget={id}>
    <span {...style(style.forward(icon))}></span>
    <span {...style("truncate min-w-0 flex-1")}>{label}</span>
    <span {...style("icon-lucide--chevron-right text-muted text-sm")}></span>
  </button>
  <div
    {...style(
      trigger.positionAnchor(),
      "fixed inset-auto z-40 grid overflow-y-auto mx-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "[position-area:span-block-start_inline-end] [position-try-fallbacks:flip-inline,flip-block] not-[:popover-open]:hidden backdrop:bg-transparent",
    )}
    {id}
    popover="auto"
    aria-label={label}
    use:closePopoverOnAction
  >
    {@render children()}
  </div>
</div>
