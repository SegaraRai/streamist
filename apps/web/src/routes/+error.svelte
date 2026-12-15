<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();
  const client = app.client;
</script>

<svelte:head><title>{page.status} · Streamist</title></svelte:head>

<div {...style("page-container")}>
  <section {...style("empty-state")}>
    <span {...style("section-eyebrow")}>
      {$t`Error ${String(page.status)}`}
    </span>
    <h1 {...style("text-ink display-title")}>
      {page.status === 404 ? $t`Page not found` : $t`Something went wrong`}
    </h1>
    <p {...style("select-text")}>
      {page.error?.message ?? $t`The requested page could not be loaded.`}
    </p>
    <div {...style("flex mt-6 flex-wrap gap-2.5")}>
      <button {...style("button-secondary")} onclick={() => void invalidateAll()}
        >{$t`Try again`}</button
      >
      <a {...style("button-primary")} href={client.href("/")}>{$t`Return home`}</a>
    </div>
  </section>
</div>
