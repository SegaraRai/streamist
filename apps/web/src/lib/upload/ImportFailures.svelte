<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const failures = $derived(useApp().uploads.failures);
</script>

{#if Object.keys(failures).length}
  <div {...style("border-line border-t")} aria-live="polite">
    {#each Object.entries(failures) as [filename, message]}
      <article {...style("upload-item-row")}>
        <span {...style("upload-kind-icon")}>
          <span {...style("icon-lucide--circle-alert text-xl")}></span>
        </span>
        <div {...style("upload-item-copy")}>
          <strong>
            {filename || $t`Import jobs`}
          </strong>
          <span {...style("upload-item-meta")}>
            {typeof message === "string" ? message : $t(message)}
          </span>
        </div>
      </article>
    {/each}
  </div>
{/if}
