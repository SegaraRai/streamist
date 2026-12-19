<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  let {
    id,
    children,
    actions,
  }: {
    /** The title's id, which the dialog names itself by. */
    id: string;
    /** The title. */
    children: Snippet;
    /** Controls before the close button, such as a mode switch. */
    actions?: Snippet;
  } = $props();
</script>

<!-- A band at the top of every dialog: the title, and a button that closes it however it opened. -->
<header {...style("items-center modal-header")}>
  <h2 {...style("min-w-0 modal-title")} {id}>
    {@render children()}
  </h2>
  <div {...style("flex -my-1.5 -me-1.5 flex-none items-center gap-1")}>
    {@render actions?.()}
    <button
      {...style("button-icon")}
      type="button"
      aria-label={$t`Close`}
      onclick={(event) => {
        event.currentTarget.closest("dialog")?.close();
      }}
    >
      <span {...style("icon-lucide--x text-lg")} aria-hidden="true"></span>
    </button>
  </div>
</header>
