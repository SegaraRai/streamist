<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { dateDisplay } from "#lib/settings/dates.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import TrashPage from "#lib/trash/TrashPage.svelte";

  const app = useApp();
  const client = app.client;

  const data = $derived(await getAppData());
  const dates = $derived(dateDisplay(app.user?.locale, data.timeZone));

  // A managed profile must not see, by way of what was deleted, what is hidden from it.
  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

<svelte:head><title>{$t`Trash`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-narrow")}>
  {#if app.canManageLibrary}
    <TrashPage {dates} />
  {/if}
</div>
