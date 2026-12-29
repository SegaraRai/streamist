<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  let {
    id,
    children,
    actions,
  }: {
    /** Heading element ID referenced by the dialog's `aria-labelledby`. */
    id: string;
    /** The title. */
    children: Snippet;
    /** Optional controls rendered before the close button (e.g. a mode toggle). */
    actions?: Snippet;
  } = $props();
</script>

<!-- Standard dialog header bar with title, optional extra actions, and close button. -->
<header {...style("modal-header")}>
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
        event.currentTarget.closest("dialog")?.requestClose();
      }}
    >
      <span {...style("icon-lucide--x text-lg")} aria-hidden="true"></span>
    </button>
  </div>
</header>
