<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
</script>

<div
  {...style(
    "flex mx-auto min-h-[calc(100svh-11.5rem)] w-full max-w-page px-page-gutter py-14 items-center justify-center gap-4 text-muted max-split:px-4 max-split:py-10",
  )}
  aria-busy="true"
  aria-live="polite"
>
  <span {...style("icon-lucide--disc-3 text-3xl text-accent-text animate-spin")}></span>
  <div>
    <h1 {...style("text-2xl font-semibold tracking-tight")}>
      {$t`Loading your library`}
    </h1>
    <p>
      {$t`Getting everything ready…`}
    </p>
  </div>
</div>
