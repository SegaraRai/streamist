<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  /** Error fallback shown when a page or view fails to load. */
  let {
    onretry,
  }: {
    onretry: () => void;
  } = $props();
</script>

<section {...style("justify-items-center empty-state")} role="alert">
  <h2>
    {$t`Unable to load library`}
  </h2>
  <p>
    {$t`The requested page could not be loaded.`}
  </p>
  <button
    {...style("button-secondary")}
    type="button"
    onclick={() => {
      // Errors will be reported again if the retry also fails.
      app.error = null;
      onretry();
    }}
  >
    {$t`Try again`}
  </button>
</section>
