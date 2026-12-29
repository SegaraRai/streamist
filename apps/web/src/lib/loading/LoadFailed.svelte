<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  /** Shown in place of what the server could not be asked for. */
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
      // What went wrong is told again if it still does.
      app.error = null;
      onretry();
    }}
  >
    {$t`Try again`}
  </button>
</section>
