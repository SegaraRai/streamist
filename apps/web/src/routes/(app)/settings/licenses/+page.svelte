<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { loadLicenses } from "#platform/client";

  // Null when this page was opened without a connection and its text is not on this device.
  const licenses = $derived(await loadLicenses().catch(() => null));
</script>

<svelte:head><title>{$t`Licenses`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-narrow")}>
  <PageIntro
    title={$t`Licenses`}
    eyebrow={$t`Settings`}
    description={$t`Streamist is open source, and so are the libraries it is built with.`}
  />
  {#if licenses !== null}
    <pre
      lang="en"
      {...style(
        "text-xs text-muted wrap-anywhere whitespace-pre-wrap select-text",
      )}>{licenses}</pre>
  {:else}
    <p {...style("text-muted")} role="status">
      {$t`Could not load this list.`}
    </p>
  {/if}
</div>
