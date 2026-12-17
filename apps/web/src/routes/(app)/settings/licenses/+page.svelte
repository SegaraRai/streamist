<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { licensesUrl } from "#platform/client";

  let licenses = $state<string | null>(null);
  let failed = $state(false);

  onMount(async () => {
    try {
      const response = await fetch(licensesUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)}`);
      }
      licenses = await response.text();
    } catch {
      failed = true;
    }
  });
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
      {failed ? $t`Could not load this list.` : $t`Loading…`}
    </p>
  {/if}
</div>
