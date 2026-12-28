<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  import { useRecentPlaylists } from "./watch-library.svelte.ts";

  // The playlists that changed last; the others are found with the dialog.
  const RECENT = 5;

  const app = useApp();

  let {
    exclude,
    disabled = false,
    onselect,
    onother,
  }: {
    /** A playlist to leave out, such as the one whose tracks are added. */
    exclude?: string | undefined;
    disabled?: boolean;
    onselect: (playlistId: string) => void;
    /** Opens the dialog to find other playlists or to create one. */
    onother: () => void;
  } = $props();

  const recent = useRecentPlaylists(app.library);

  const all = $derived(recent.all.filter(({ id }) => id !== exclude));
  const playlists = $derived(all.slice(0, RECENT));
</script>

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
{#if playlists.length}
  <div {...style("action-menu-divider")} role="separator"></div>
{/if}
<button {...style("action-menu-item")} type="button" onclick={onother}>
  <span {...style(all.length > playlists.length ? "icon-lucide--list-filter" : "icon-lucide--plus")}
  ></span>
  {all.length > playlists.length ? $t`Other playlists` : $t`New playlist`}
</button>
