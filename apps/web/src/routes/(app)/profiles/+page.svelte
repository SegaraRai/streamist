<script lang="ts">
  import { goto } from "$app/navigation";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ProfileManager from "#lib/profiles/ProfileManager.svelte";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
  });
</script>

<svelte:head><title>{$t`Profiles`} · Streamist</title></svelte:head>

<div {...style("page-container")}>
  <PageIntro
    title={$t`Profiles`}
    eyebrow={$t`Your account`}
    description={$t`Choose which albums, playlists, and tracks each profile can see.`}
  />

  {#if app.canManageLibrary && app.library.source !== "fixture"}
    <ProfileManager />
  {/if}
</div>
