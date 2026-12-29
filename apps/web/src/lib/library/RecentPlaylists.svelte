<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import MenuLoading from "#lib/loading/MenuLoading.svelte";
  import { useApp } from "#lib/state.svelte.ts";

  import { useRecentPlaylists } from "./use-library.svelte.ts";

  // Show the most recently modified playlists inline; others can be found in the dialog.
  const RECENT = 5;

  let {
    exclude,
    disabled = false,
    onselect,
    onother,
  }: {
    /** Playlist ID to exclude (for example, the current playlist). */
    exclude?: string | undefined;
    disabled?: boolean;
    onselect: (playlistId: string) => void;
    /** Opens the dialog to find other playlists or to create one. */
    onother: () => void;
  } = $props();

  const app = useApp();
  const recent = useRecentPlaylists(app.library);

  const all = $derived(recent.all.filter(({ id }) => id !== exclude));
  const playlists = $derived(all.slice(0, RECENT));
  const settled = $derived(recent.state.status === "ready");
  const hasOthers = $derived(all.length > playlists.length || !settled);
</script>

<MenuLoading of={recent} rows={Math.min(RECENT, app.library.counts?.playlist ?? RECENT)} />
{#each playlists as playlist (playlist.id)}
  <button
    {...style("action-menu-item")}
    type="button"
    {disabled}
    onclick={() => {
      onselect(playlist.id);
    }}
  >
    <span {...style("icon-lucide--list-plus")}></span>
    <span {...style("truncate min-w-0")}>
      {playlist.title}
    </span>
  </button>
{/each}
{#if playlists.length || !settled}
  <div {...style("action-menu-divider")} role="separator"></div>
{/if}
<button {...style("action-menu-item")} type="button" onclick={onother}>
  <span {...style(hasOthers ? "icon-lucide--list-filter" : "icon-lucide--plus")}></span>
  {hasOthers ? $t`Other playlists` : $t`New playlist`}
</button>
