<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { tick } from "svelte";

  import ActionMenu from "#lib/ui/ActionMenu.svelte";
  import { isPointerContextMenu, openActionMenuAt } from "#lib/ui/context-menu.ts";

  import { contextMenuFor } from "./context-menu.ts";

  let copying = $state.raw<{
    text: string;
    host: Element;
  }>();
  let menu = $state<HTMLElement>();

  // Listen on `window` so component-level context menus run first and can call `preventDefault()`.
  async function oncontextmenu(event: MouseEvent) {
    if (event.defaultPrevented) {
      return;
    }
    const shown = contextMenuFor(event.target, getSelection());
    // On touch devices, let the OS selection toolbar handle copying.
    if (shown.kind === "system" || (shown.kind === "copy" && !isPointerContextMenu(event))) {
      return;
    }
    event.preventDefault();
    if (
      shown.kind === "none" ||
      !(event.target instanceof Element) ||
      event.target.closest("[popover]")
    ) {
      return;
    }
    // An open modal dialog makes elements outside it inert, so mount the menu inside the dialog.
    const host = event.target.closest("dialog, [role=dialog]") ?? document.body;
    copying = { text: shown.text, host };
    await tick();
    const actions = menu?.querySelector("[data-action-menu]");
    if (actions) {
      openActionMenuAt(actions, event);
    }
  }
</script>

<svelte:window {oncontextmenu} />

{#if copying}
  {const { text, host } = $derived(copying)}
  <div
    bind:this={menu}
    {@attach (node) => {
      host.append(node);
    }}
    {...style("font-sans text-sm")}
  >
    <ActionMenu id="selection-menu" label={$t`Selected text`}>
      <button
        {...style("action-menu-item")}
        type="button"
        aria-keyshortcuts="c"
        onclick={() => {
          void navigator.clipboard.writeText(text);
        }}
      >
        <span {...style("icon-lucide--copy")}></span>
        {$t`Copy`}
      </button>
    </ActionMenu>
  </div>
{/if}
