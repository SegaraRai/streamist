<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { usePageFeedback } from "./feedback.svelte.ts";

  const feedback = usePageFeedback();

  // Auto-dismiss success banners after 5s; keep error banners visible until manually dismissed.
  $effect(() => {
    if (feedback.message && !feedback.message.failed) {
      const timer = setTimeout(() => {
        feedback.clear();
      }, 5000);
      return () => {
        clearTimeout(timer);
      };
    }
  });
</script>

{#if feedback.message}
  <div
    {...style(
      "sticky top-[calc(var(--app-header-height)+.5rem)] z-20 flex mb-4 px-4 py-3 items-center gap-3 bg-raised rounded-ui-sm border border-line shadow-2xl",
      "data-[failed=true]:text-danger",
    )}
    data-failed={feedback.message.failed}
    role="status"
  >
    <span
      {...style(
        feedback.message.failed
          ? "icon-lucide--circle-alert flex-none"
          : "icon-lucide--check flex-none text-success",
      )}
    ></span>
    <span {...style("min-w-0 flex-1 select-text")}>
      {$t(feedback.message.text)}
    </span>
    <button
      {...style("flex-none button-icon")}
      type="button"
      aria-label={$t`Close`}
      onclick={() => {
        feedback.clear();
      }}
    >
      <span {...style("icon-lucide--x")}></span>
    </button>
  </div>
{/if}
