<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { dateDisplay } from "#lib/dates.ts";
  import HistoryPage from "#lib/playback/history/HistoryPage.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const dates = $derived(dateDisplay(app.user?.locale, app.timeZone));
</script>

<svelte:head>
  <title>{$t`Playback history`} · Streamist</title>
</svelte:head>

<div {...style("page-container page-container-narrow")}>
  <HistoryPage {dates} />
</div>
