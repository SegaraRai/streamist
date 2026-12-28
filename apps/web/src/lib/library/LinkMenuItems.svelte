<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import { useApp } from "#lib/state.svelte.ts";

  let { href }: { href: string } = $props();

  const app = useApp();

  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(href, location.href).href);
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not copy the link`);
    }
  }
</script>

<!-- Stand in for the browser's own link menu, which the action menu replaces. -->
<a {...style("action-menu-item")} {href} target="_blank" aria-keyshortcuts="w">
  <span {...style("icon-lucide--external-link")}></span>
  {$t`Open in new tab`}
</a>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="c"
  onclick={() => {
    void copy();
  }}
>
  <span {...style("icon-lucide--link")}></span>
  {$t`Copy link`}
</button>
<div {...style("action-menu-divider")} role="separator"></div>
