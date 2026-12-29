<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    onretry,
  }: {
    /** Inline notice shown when cached data could not be refreshed. */
    onretry: () => void;
  } = $props();
</script>

<p {...style("px-3 py-2 text-sm text-muted")} role="status">
  {$t`This may be out of date.`}
  <button
    {...style("ms-2 underline link-muted")}
    type="button"
    onclick={(event) => {
      // Prevent clicks inside a menu from closing it so the user sees the retry result.
      event.stopPropagation();
      onretry();
    }}
  >
    {$t`Try again`}
  </button>
</p>
