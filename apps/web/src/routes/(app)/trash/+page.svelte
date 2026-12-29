<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { dateDisplay } from "#lib/dates.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import TrashPage from "#lib/trash/TrashPage.svelte";

  const app = useApp();
  const client = app.client;

  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));

  // Redirect managed profiles away from Trash so they cannot view deleted items hidden from them.
  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

<svelte:head>
  <title>{$t`Trash`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-narrow")}>
  {#if app.canManageLibrary}
    <TrashPage {dates} />
  {/if}
</div>
