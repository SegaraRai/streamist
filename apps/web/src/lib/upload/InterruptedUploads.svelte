<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const uploads = useApp().uploads;
</script>

{#if uploads.elsewhere.length}
  <section {...style("mt-15 select-text")}>
    <header {...style("section-heading-row")}>
      <h2>
        {$t`Interrupted uploads`}
      </h2>
    </header>
    <p {...style("text-muted")}>
      {$t`Select the original files again to continue, or discard these items.`}
    </p>
    <div {...style("border-line border-t")}>
      {#each uploads.elsewhere as pending}
        <article {...style("upload-item-row")}>
          <span {...style("upload-kind-icon")}>
            <span {...style("icon-lucide--file-audio text-lg")}></span>
          </span>
          <div {...style("upload-item-copy")}>
            <strong>
              {pending.filename}
            </strong>
            <span {...style("upload-item-meta")}>
              {$t`Original file required to continue`}
            </span>
          </div>
          <button
            {...style("button-icon")}
            type="button"
            aria-label={$t`Discard ${pending.filename}`}
            onclick={() => {
              void uploads.discardElsewhere(pending.sourceFileId);
            }}
          >
            <span {...style("icon-lucide--trash-2 text-lg")}></span>
          </button>
        </article>
      {/each}
    </div>
  </section>
{/if}
