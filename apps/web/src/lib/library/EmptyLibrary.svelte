<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  /** Renders the full-height home hero layout when true, or the standard list empty state otherwise. */
  let { hero = false }: { hero?: boolean } = $props();

  const app = useApp();
</script>

<!-- Managed profiles cannot import music, so display a waiting message instead of an import CTA. -->
<section
  {...style(
    hero
      ? "grid min-h-[55svh] place-content-center justify-items-center gap-3 text-center text-muted"
      : "empty-state",
  )}
>
  {#if hero}
    <span {...style("icon-hero icon-lucide--disc-3 mb-3 text-accent-text")}></span>
  {/if}
  {#if app.canManageLibrary}
    <h2>
      {$t`Your library is ready for its first track.`}
    </h2>
    <p>
      {$t`Import audio files or a CUE sheet to get started.`}
    </p>
    <a
      {...style(hero ? "mt-3 button-primary" : "button-primary")}
      href={app.client.href("/upload")}
    >
      {$t`Import music`}
    </a>
  {:else}
    <h2>
      {$t`Nothing to play here yet.`}
    </h2>
    <p>
      {$t`Music appears here once the library's owner shares it with this profile.`}
    </p>
  {/if}
</section>
