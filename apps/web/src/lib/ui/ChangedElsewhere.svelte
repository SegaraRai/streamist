<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import type { SyncedDraft } from "./synced-draft.svelte.ts";

  let {
    draft,
  }: {
    draft: Pick<SyncedDraft<unknown>, "outdated" | "reset">;
  } = $props();
</script>

<!-- Says that what is being edited was saved elsewhere meanwhile, and offers to give up the edit. The
     live region is always there, but takes no place in the form while it has nothing to say. -->
<div {...style("contents")} role="status">
  {#if draft.outdated}
    <div
      {...style(
        "flex p-4 items-center justify-between gap-4 text-sm bg-raised rounded-ui-sm border border-line max-split:flex-col max-split:items-start",
      )}
    >
      <p>
        {$t`This was changed on another device. Your changes are not saved yet.`}
      </p>
      <button
        {...style("flex-none button-secondary button-fit")}
        type="button"
        onclick={() => {
          draft.reset();
        }}
      >
        {$t`Discard mine and show the latest`}
      </button>
    </div>
  {/if}
</div>
