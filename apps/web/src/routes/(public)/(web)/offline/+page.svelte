<!--
  The service worker keeps this page and answers navigation with it while there is no connection.
  It hands the library saved on this device to the query the app starts from, and then opens the
  page that was asked for.
-->
<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { cachedAppData } from "#lib/api.ts";
  import { useClient } from "#lib/client-context.svelte.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import { offlineTarget } from "#lib/offline/offline-page.ts";

  const client = useClient();

  // Referenced until this page is gone, so that the query keeps the value it is given.
  let held: ReturnType<typeof getAppData> | undefined;

  let unavailable = $state(false);

  const target = () => offlineTarget(new URLSearchParams(location.search), location.origin);

  onMount(() => {
    void (async () => {
      const data = await cachedAppData(client).catch(() => null);
      if (!data) {
        unavailable = true;
        return;
      }
      held = getAppData();
      held.set(data);
      await goto(target(), {
        replace: true,
      });
    })();
  });
</script>

<svelte:head><title>Streamist</title></svelte:head>

<main
  {...style(
    "flex mx-auto min-h-svh w-full max-w-page px-page-gutter py-14 items-center justify-center",
  )}
>
  {#if unavailable}
    <section {...style("empty-state")}>
      <h1 {...style("text-ink display-title")}>
        {$t`You are offline`}
      </h1>
      <p>
        {$t`Open Streamist once with a connection to keep your library on this device.`}
      </p>
      <div {...style("flex mt-6 flex-wrap gap-2.5")}>
        <button
          {...style("button-primary")}
          type="button"
          onclick={() => {
            location.replace(target());
          }}
        >
          {$t`Try again`}
        </button>
      </div>
    </section>
  {:else}
    <span
      {...style("icon-lucide--disc-3 text-3xl text-accent-text animate-spin")}
      role="status"
      aria-label={$t`Loading your library`}
    ></span>
  {/if}
</main>
