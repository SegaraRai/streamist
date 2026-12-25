<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import BrowserLink from "#lib/ui/BrowserLink.svelte";

  let {
    section,
    text,
  }: {
    /** The id of the section of Settings to open there. */
    section: string;
    text: string;
  } = $props();
</script>

<!-- Below a list that an app can only show: what a browser can change of it, and the way there. -->
<div
  {...style(
    "flex mt-4 items-center justify-between gap-4 max-split:flex-col max-split:items-start",
  )}
>
  <p {...style("text-sm text-muted")}>
    {text}
  </p>
  <BrowserLink path={`/settings#${section}`}>
    {$t`Open in browser`}
  </BrowserLink>
</div>
