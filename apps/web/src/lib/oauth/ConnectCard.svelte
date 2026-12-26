<!-- What the pages that connect an app have around them. -->
<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import Wordmark from "#lib/ui/Wordmark.svelte";

  let { children }: { children: Snippet } = $props();
</script>

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section
    {...style("w-full max-w-connect-card p-2 select-text", {
      "split:": "p-8 bg-surface rounded-xl border border-line shadow-2xl",
    })}
  >
    <div {...style("flex items-center justify-between gap-4")}>
      <p {...style("text-xs text-accent-text font-bold tracking-widest uppercase")}>
        {$t`Connect an app`}
      </p>
      <Wordmark />
    </div>
    {@render children()}
  </section>
</main>
