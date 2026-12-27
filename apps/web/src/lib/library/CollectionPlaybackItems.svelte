<script lang="ts">
  import type { Collection } from "@streamist/client";
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import OfflineMenuItems from "#lib/offline/OfflineMenuItems.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";

  // Show the 5 most recently modified playlists (excluding self); remaining playlists use the search dialog.
  const RECENT = 5;

  const app = useApp();

  let {
    collection,
    menuId,
    onotherplaylists,
  }: {
    collection: Collection;
    menuId: string;
    /** Callback to open the playlist picker dialog for playlists omitted from the submenu. */
    onotherplaylists: () => void;
  } = $props();

  const tracks = $derived(app.library.playableTracks(collection));
  const source = $derived({
    kind: collection.kind,
    id: collection.id,
  });
  const allPlaylists = $derived(
    app.library
      .recentPlaylists(Infinity)
      .filter((playlist) => !(collection.kind === "playlist" && playlist.id === collection.id)),
  );
  const playlists = $derived(allPlaylists.slice(0, RECENT));

  async function addToPlaylist(playlistId: string) {
    try {
      await app.library.addTracksToPlaylist(playlistId, collection.trackIds);
    } catch (cause) {
      app.error = errorMessage(cause, msg`Could not add the tracks to the playlist`);
    }
  }
</script>

<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="p"
  disabled={!tracks.length}
  onclick={() => {
    if (tracks[0]) {
      void app.player.play(tracks[0], tracks, {
        source,
      });
    }
  }}
>
  <span {...style("icon-lucide--play")}></span>
  {$t`Play`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="s"
  disabled={!tracks.length}
  onclick={() => {
    void app.player.playShuffled(tracks, source);
  }}
>
  <span {...style("icon-lucide--shuffle")}></span>
  {$t`Shuffle play`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="n"
  disabled={!tracks.length}
  onclick={() => {
    app.player.enqueue(tracks, true);
  }}
>
  <span {...style("icon-lucide--step-forward")}></span>
  {$t`Play next`}
</button>
<button
  {...style("action-menu-item")}
  type="button"
  aria-keyshortcuts="q"
  disabled={!tracks.length}
  onclick={() => {
    app.player.enqueue(tracks, false);
  }}
>
  <span {...style("icon-lucide--list-end")}></span>
  {$t`Add to queue`}
</button>
{#if app.canManageLibrary}
  <ActionSubmenu
    id={`${menuId}-playlist`}
    label={$t`Add to playlist`}
    shortcut="l"
    icon={style("icon-lucide--list-plus")}
    disabled={!tracks.length}
  >
    {#each playlists as playlist (playlist.id)}
      <button
        {...style("action-menu-item")}
        type="button"
        onclick={() => {
          void addToPlaylist(playlist.id);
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
    <button
      {...style("action-menu-item")}
      type="button"
      onclick={() => {
        onotherplaylists();
      }}
    >
      <span
        {...style(
          allPlaylists.length > playlists.length ? "icon-lucide--list-filter" : "icon-lucide--plus",
        )}
      ></span>
      {allPlaylists.length > playlists.length ? $t`Other playlists` : $t`New playlist`}
    </button>
  </ActionSubmenu>
{/if}
{#if app.offline.available}
  <div {...style("action-menu-divider")} role="separator"></div>
  <OfflineMenuItems {tracks} />
{/if}
