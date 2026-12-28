<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  const app = useApp();

  let {
    ids,
  }: {
    /** The track, or all tracks of a collection; null while they are on their way. */
    ids: readonly string[] | null;
  } = $props();

  const tracks = $derived(
    (ids ?? []).map((id) => ({
      id,
    })),
  );
  const waiting = $derived(tracks.filter(({ id }) => app.offline.isWaiting(id)));
  const saved = $derived(tracks.filter(({ id }) => app.offline.isSaved(id)));
  const complete = $derived(
    tracks.length > 0 &&
      tracks.every(({ id }) => app.offline.isSaved(id) || app.offline.isWaiting(id)),
  );
</script>

{#if !complete}
  <button
    {...style("action-menu-item")}
    type="button"
    aria-keyshortcuts="o"
    disabled={!app.offline.available || !app.canSaveOffline || !tracks.length}
    onclick={() => {
      void app.offline.save(tracks);
    }}
  >
    <span {...style("icon-lucide--download")}></span>
    {$t`Save offline`}
  </button>
{/if}
{#if waiting.length > 0}
  <button
    {...style("action-menu-item")}
    type="button"
    aria-keyshortcuts="o"
    onclick={() => {
      void app.offline.remove(waiting);
    }}
  >
    <span {...style("icon-lucide--circle-x")}></span>
    {$t`Stop saving offline`}
  </button>
{:else if saved.length > 0}
  <button
    {...style("action-menu-item")}
    type="button"
    aria-keyshortcuts="o"
    onclick={() => {
      void app.offline.remove(saved);
    }}
  >
    <span {...style("icon-lucide--trash-2")}></span>
    {$t`Remove offline copy`}
  </button>
{/if}
