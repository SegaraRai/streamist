<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import { closePopoverOnAction } from "#lib/ui/popover.ts";

  let {
    id,
    label,
    bordered = false,
    placement = "below",
    triggerStyle,
    trigger,
    children,
  }: {
    id: string;
    label: string;
    bordered?: boolean;
    /** Where the menu opens; a trigger at the bottom of the screen opens it above. */
    placement?: "below" | "above";
    triggerStyle?: StyleProps;
    trigger: Snippet;
    children: Snippet;
  } = $props();

  const menuButton = style.ref("menu-button");

  const menu = style.ref("menu");
</script>

<div data-action-menu {...style(menu, style.anchorScope([menuButton]), "relative flex-none")}>
  <button
    {...style(
      menuButton,
      menuButton.asAnchor(),
      "button-icon data-[bordered=true]:border data-[bordered=true]:border-line data-[bordered=true]:button-size-md",
      {
        [menu("has-[>[popover]:popover-open]")]:
          "text-ink bg-hover shadow-[inset_0_0_0_1px_var(--line)]",
      },
      style.forward(triggerStyle ?? {}),
    )}
    data-bordered={bordered}
    aria-label={label}
    popovertarget={id}
  >
    {@render trigger()}
  </button>
  <div
    use:closePopoverOnAction
    {...style(
      menuButton.positionAnchor(),
      "fixed inset-auto z-30 grid overflow-y-auto my-1.5 max-h-[calc(100dvh-1rem)] w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-52 p-1.5 text-ink bg-raised rounded-ui-md border border-line shadow-soft",
      "[position-try-fallbacks:flip-block,flip-inline] not-[:popover-open]:hidden backdrop:bg-transparent",
      placement === "above"
        ? "[position-area:block-start_span-inline-start]"
        : "[position-area:block-end_span-inline-end]",
    )}
    {id}
    data-action-popover
    popover="auto"
    aria-label={label}
  >
    {@render children()}
  </div>
</div>
