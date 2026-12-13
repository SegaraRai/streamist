<script lang="ts">
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import AppShell from "#lib/shell/AppShell.svelte";

  let {
    children,
  }: {
    children: import("svelte").Snippet;
  } = $props();

  const data = $derived(await getAppData());
</script>

<AppShell
  {children}
  session={data.session}
  fixtureProfile={data.fixtureProfile}
  librarySnapshot={data.librarySnapshot}
/>
