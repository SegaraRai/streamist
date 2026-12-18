<script lang="ts">
  import { msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { errorMessage } from "#lib/i18n.ts";
  import OfflineMenuItems from "#lib/offline/OfflineMenuItems.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import type { Collection } from "#lib/types.ts";
  import ActionSubmenu from "#lib/ui/ActionSubmenu.svelte";

  const app = useApp();

  let {
    collection,
    menuId,
  }: {
    collection: Collection;
    menuId: string;
  } = $props();

  const tracks = $derived(app.library.tracksFor(collection.trackIds));
  const source = $derived({
    kind: collection.kind,
    id: collection.id,
  });
  // Most recently changed first; a playlist is not offered to itself.
  const playlists = $derived(
    app.library
      .recentPlaylists(Infinity)
      .filter((playlist) => !(collection.kind === "playlist" && playlist.id === collection.id)),
  );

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
    disabled={!tracks.length || !playlists.length}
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
  </ActionSubmenu>
{/if}
{#if app.offline.available}
  <div {...style("action-menu-divider")} role="separator"></div>
  <OfflineMenuItems {tracks} />
{/if}
