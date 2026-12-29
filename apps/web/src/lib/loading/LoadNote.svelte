<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    onretry,
  }: {
    /** Told along with something that could not be read again. */
    onretry: () => void;
  } = $props();
</script>

<p {...style("px-3 py-2 text-sm text-muted")} role="status">
  {$t`This may be out of date.`}
  <button
    {...style("ms-2 underline link-muted")}
    type="button"
    onclick={(event) => {
      // In a menu, choosing an item closes it, though this is to show what comes.
      event.stopPropagation();
      onretry();
    }}
  >
    {$t`Try again`}
  </button>
</p>
