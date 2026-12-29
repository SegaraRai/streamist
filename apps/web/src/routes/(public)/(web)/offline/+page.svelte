<!--
  Cached by the service worker and served for navigation requests while offline. Seeds the app's
  initial data query with the locally cached library, then navigates to the requested route.
-->
<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { onMount } from "svelte";

  import { cachedAppData } from "#lib/api.ts";
  import { useClient } from "#lib/client-context.svelte.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import type { LayoutRouteData } from "#lib/library/route-data.ts";
  import { offlineTarget } from "#lib/offline/offline-page.ts";
  import { savedProfiles } from "#lib/settings/settings.ts";

  const client = useClient();

  // Hold a reference until this page unmounts so the seeded query retains its cached value.
  let held: ReturnType<typeof getAppData> | undefined;

  let unavailable = $state(false);

  const target = () => offlineTarget(new URLSearchParams(location.search), location.origin);

  onMount(() => {
    void (async () => {
      let data: LayoutRouteData | null = null;
      try {
        data = await cachedAppData(client, savedProfiles(client));
      } catch (error) {
        console.error("The saved library could not be read", error);
      }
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

<svelte:head>
  <title>Streamist</title>
</svelte:head>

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
        {$t`Open Streamist once with a connection, and save music to listen to it offline.`}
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
