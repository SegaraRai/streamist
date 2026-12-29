<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import BrowserLink from "#lib/ui/BrowserLink.svelte";

  let {
    section,
    text,
  }: {
    /** Fragment ID of the Settings section to open in the browser. */
    section: string;
    text: string;
  } = $props();
</script>

<!-- Hint below read-only native lists explaining what can be managed in the web UI. The line below it
     ends the section, as that of the list does where there is no hint. -->
<div
  {...style(
    "flex px-1 py-4 items-center justify-between gap-4 border-line border-b max-split:flex-col max-split:items-start",
  )}
>
  <p {...style("text-sm text-muted")}>
    {text}
  </p>
  <BrowserLink path={`/settings#${section}`}>
    {$t`Open in browser`}
  </BrowserLink>
</div>
